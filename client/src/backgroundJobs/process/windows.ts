// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs on Windows (COM, IOM and SSH to Windows profiles): a
// PowerShell runner (itcJob.ps1) holds a SAS Integration Technologies
// session while SAS runs the job, in the job folder under %USERPROFILE%
// on the machine PowerShell runs on: this one, or the SSH server.
//
// Windows Management (Win32_Process.Create) starts the runner, so it isn't
// a child of Positron or of the SSH session and outlives both. Commands
// pass data as base64, which no code page can change.
import {
  type JobRunnerFiles,
  getJobRunnerFiles,
} from "../../connection/itc/script";
import {
  EXIT_ENDED,
  EXIT_NO_JOB,
  JobHost,
  check,
  expectOutput,
} from "./ProcessJobs";
import { HostJob, JobRecord, RESULT_FILES, ResultFile, isJobId } from "./model";
import type { Shell, ShellResult } from "./shell";

/** The jobs folder, from %USERPROFILE%. */
const JOBS_ROOT = `(Join-Path $env:USERPROFILE '.positron-sas\\jobs')`;

/** cmd.exe takes command lines up to 8191 characters. */
export const MAX_COMMAND_LENGTH = 8000;

/** PowerShell's -EncodedCommand form of a script. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Runs PowerShell scripts with a shell that runs command lines. */
export class PowerShellShell implements Shell {
  constructor(
    private readonly inner: Shell,
    /** The inner shell runs PowerShell itself, with the encoded script. */
    private readonly direct = false,
  ) {}

  run(script: string, input?: string): Promise<ShellResult> {
    const encoded = encodePowerShell(script);
    return this.inner.run(
      this.direct
        ? encoded
        : `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
      input,
    );
  }

  dispose(): void {
    this.inner.dispose();
  }
}

function jobDir(id: string): string {
  if (!isJobId(id)) {
    throw new Error(`Invalid job id: ${id}`);
  }
  return `(Join-Path ${JOBS_ROOT} '${id}')`;
}

const PRELUDE =
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'";

/** Writes `$text` to standard output as base64 of its UTF-8. */
const PRINT_BASE64 =
  "[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))";

/**
 * Whether the runner of the job in `$d` is running: its process exists, is
 * PowerShell, and started when the job did (not a reused pid).
 */
const ALIVE_FUNCTION = `function Alive($d) {
  $p = Join-Path $d 'pid'; $s = Join-Path $d 'started'
  if ((Test-Path (Join-Path $d 'exitcode')) -or -not (Test-Path $p)) { return $false }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$([int](Get-Content $p -Raw))"
  if (-not $proc -or $proc.Name -ne 'powershell.exe') { return $false }
  if (-not (Test-Path $s)) { return $true }
  $t = [DateTimeOffset]::FromUnixTimeSeconds([long](Get-Content $s -Raw)).UtcDateTime
  return [Math]::Abs(($proc.CreationDate.ToUniversalTime() - $t).TotalSeconds) -lt 120
}`;

/**
 * Creates the job folder with the files on standard input: base64 of a
 * JSON object of names and base64 contents. Prints "created".
 */
export function createCommand(id: string): string {
  return `${PRELUDE}
$d = ${jobDir(id)}
New-Item -ItemType Directory -Force -Path $d | Out-Null
$files = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json
foreach ($f in $files.PSObject.Properties) { [IO.File]::WriteAllBytes((Join-Path $d $f.Name), [Convert]::FromBase64String($f.Value)) }
'created'`;
}

/** What createCommand reads: the job's files, as text. */
export function createInput(files: Record<string, string>): string {
  const bom = "﻿";
  const encoded: Record<string, string> = {};
  for (const [name, text] of Object.entries(files)) {
    // Windows PowerShell reads a script without a BOM in the ANSI code page.
    const content = name.endsWith(".ps1") ? bom + text : text;
    encoded[name] = Buffer.from(content, "utf8").toString("base64");
  }
  return Buffer.from(JSON.stringify(encoded), "utf8").toString("base64");
}

/** Starts the job's runner through Windows Management. Prints "started". */
export function startCommand(id: string): string {
  return `${PRELUDE}
$d = ${jobDir(id)}
if (-not (Test-Path (Join-Path $d 'run.ps1'))) { exit ${EXIT_NO_JOB} }
$boot = "\`$global:jobDir = '$($d -replace "'", "''")'; . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path \`$global:jobDir 'run.ps1'))))"
$cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($boot))
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $d }
if ($r.ReturnValue -ne 0) { [Console]::Error.WriteLine("Windows could not start the job (Win32_Process.Create returned $($r.ReturnValue))."); exit 1 }
'started'`;
}

/** Prints base64 of a JSON array of the jobs (all, or the one with `id`). */
export function listCommand(id?: string): string {
  const files = RESULT_FILES.map((f) => `'${f}'`).join(",");
  return `${PRELUDE}
${ALIVE_FUNCTION}
$root = ${JOBS_ROOT}
$out = @()
if (Test-Path $root) {
  foreach ($dir in (Get-ChildItem -LiteralPath $root -Directory${id ? ` -Filter '${id}'` : ""})) {
    $d = $dir.FullName
    if (-not (Test-Path (Join-Path $d 'job.json'))) { continue }
    $j = @{ id = $dir.Name; stop = (Test-Path (Join-Path $d 'stop-requested')); alive = (Alive $d); files = @() }
    foreach ($n in 'job.json','exitcode','started','ended','error.txt') {
      $p = Join-Path $d $n
      if (Test-Path $p) { $j[$n] = [IO.File]::ReadAllText($p) }
    }
    foreach ($f in ${files}) {
      $p = Join-Path $d $f
      if ((Test-Path $p) -and (Get-Item $p).Length -gt 0) { $j.files += $f }
    }
    $out += $j
  }
}
$text = ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
${PRINT_BASE64}`;
}

interface ListedJob {
  id: string;
  stop?: boolean;
  alive?: boolean;
  files?: string[];
  "job.json"?: string;
  exitcode?: string;
  started?: string;
  ended?: string;
  "error.txt"?: string;
}

/** The jobs listCommand prints. */
export function parseJobs(stdout: string): HostJob[] {
  const text = Buffer.from(stdout.trim(), "base64").toString("utf8");
  if (!text) {
    return [];
  }
  const parsed: unknown = JSON.parse(text);
  // ConvertTo-Json writes one object for an array of one, in some versions.
  const listed: ListedJob[] = Array.isArray(parsed) ? parsed : [parsed];
  return listed
    .filter((job) => isJobId(job.id))
    .map((job) => {
      const seconds = (value?: string) => {
        const n = Number(value?.trim());
        return value?.trim() && Number.isFinite(n) ? n * 1000 : undefined;
      };
      const exit = job.exitcode?.trim();
      let record: JobRecord | undefined;
      try {
        record = job["job.json"] ? JSON.parse(job["job.json"]) : undefined;
      } catch {
        record = undefined;
      }
      return {
        id: job.id,
        record,
        exitCode: exit && /^\d+$/.test(exit) ? Number(exit) : undefined,
        stopRequested: !!job.stop,
        alive: !!job.alive,
        startedAt: seconds(job.started),
        endedAt: seconds(job.ended),
        files: RESULT_FILES.filter((f) => job.files?.includes(f)),
        error: job["error.txt"]?.trim() || undefined,
      };
    });
}

/** Prints a file of the job as base64. */
export function readCommand(id: string, file: ResultFile): string {
  return `${PRELUDE}
$p = Join-Path ${jobDir(id)} '${file}'
if (-not (Test-Path $p)) { exit ${EXIT_NO_JOB} }
[Console]::Out.Write([Convert]::ToBase64String([IO.File]::ReadAllBytes($p)))`;
}

/** Asks the runner to cancel the run: it watches for stop-requested. */
export function cancelCommand(id: string): string {
  return `${PRELUDE}
$d = ${jobDir(id)}
if (-not (Test-Path $d)) { exit ${EXIT_NO_JOB} }
if (Test-Path (Join-Path $d 'exitcode')) { exit ${EXIT_ENDED} }
[IO.File]::WriteAllText((Join-Path $d 'stop-requested'), '')`;
}

/**
 * Removes the job's folder. A running job is asked to stop first, so the
 * runner can end its SAS session, and is stopped when it doesn't.
 */
export function deleteCommand(id: string, graceSeconds = 15): string {
  return `${PRELUDE}
${ALIVE_FUNCTION}
$d = ${jobDir(id)}
if (-not (Test-Path $d)) { exit 0 }
if (Alive $d) {
  [IO.File]::WriteAllText((Join-Path $d 'stop-requested'), '')
  $until = (Get-Date).AddSeconds(${graceSeconds})
  while ((Alive $d) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
  if (Alive $d) { Stop-Process -Id ([int](Get-Content (Join-Path $d 'pid') -Raw)) -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
}
Remove-Item -LiteralPath $d -Recurse -Force`;
}

/** Removes jobs that ended more than `days` days ago. */
export function pruneCommand(days: number): string {
  const n = Math.max(1, Math.floor(days));
  return `${PRELUDE}
$root = ${JOBS_ROOT}
if (-not (Test-Path $root)) { exit 0 }
foreach ($dir in (Get-ChildItem -LiteralPath $root -Directory)) {
  $e = Join-Path $dir.FullName 'exitcode'
  if ((Test-Path $e) -and (Get-Item $e).LastWriteTime -lt (Get-Date).AddDays(-${n})) {
    Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
  }
}`;
}

/** How the runner reaches SAS: what itcJob.ps1 reads from job-config.json. */
export interface RunnerConfig {
  host: string;
  port: number;
  /** ITCProtocol: 0 COM, 2 IOM Bridge. */
  protocol: number;
  username: string;
  serverName: string;
  displayLang: string;
  sasOptions: string[];
  interopLibraryFolderPath?: string;
}

/** Jobs on this Windows machine, or on a Windows SSH server. */
export class WindowsHost implements JobHost {
  /** The runner fetches results.html from WORK, on the SAS server. */
  readonly htmlFolder = "%sysfunc(pathname(work))";
  readonly autoExecLines: string[] = [];

  constructor(
    private readonly shell: Shell,
    private readonly config: RunnerConfig,
    /** The IOM password; empty for COM. */
    private readonly password: () => Promise<string>,
    private readonly runnerFiles: (
      interopLibraryFolderPath: string,
    ) => JobRunnerFiles = (path) =>
      getJobRunnerFiles({ interopLibraryFolderPath: path }),
  ) {}

  async create(record: JobRecord, program: string): Promise<void> {
    const { interopLibraryFolderPath = "", ...config } = this.config;
    const password = await this.password();
    const files: Record<string, string> = {
      ...this.runnerFiles(interopLibraryFolderPath.replace(/"/g, "")),
      "job.json": JSON.stringify(record),
      "job-config.json": JSON.stringify(config),
      "program.sas": program,
    };
    if (password) {
      files.secret = password;
    }
    const result = check(
      await this.shell.run(createCommand(record.id), createInput(files)),
    );
    expectOutput(result, "created", "Could not create the job.");
  }

  async start(id: string): Promise<void> {
    const result = check(await this.shell.run(startCommand(id)), id);
    expectOutput(result, "started", "Could not start the job.");
  }

  async list(id?: string): Promise<HostJob[]> {
    return parseJobs(check(await this.shell.run(listCommand(id))).stdout);
  }

  async read(id: string, file: ResultFile): Promise<string> {
    const result = check(await this.shell.run(readCommand(id, file)), id);
    return Buffer.from(result.stdout.trim(), "base64").toString("utf8");
  }

  async cancel(id: string): Promise<void> {
    check(await this.shell.run(cancelCommand(id)), id);
  }

  async remove(id: string): Promise<void> {
    check(await this.shell.run(deleteCommand(id)), id);
  }

  async prune(days: number): Promise<void> {
    check(await this.shell.run(pruneCommand(days)));
  }

  dispose(): void {
    this.shell.dispose();
  }
}
