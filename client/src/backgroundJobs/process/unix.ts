// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs on UNIX and Linux (stdio and SSH profiles): SAS in batch
// mode, started detached by a wrapper that records its pid and exit code
// (see model.ts for the job folder). Plain POSIX sh, run locally or over SSH.
import {
  EXIT_ENDED,
  EXIT_NO_JOB,
  JobHost,
  check,
  expectOutput,
} from "./ProcessJobs";
import {
  HostJob,
  JOBS_FOLDER,
  JobRecord,
  RESULT_FILES,
  ResultFile,
  isJobId,
} from "./model";
import type { Shell } from "./shell";

/** Single-quotes a string for sh. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function jobDir(id: string): string {
  if (!isJobId(id)) {
    throw new Error(`Invalid job id: ${id}`);
  }
  return `"$HOME/${JOBS_FOLDER}/${id}"`;
}

/**
 * How a job starts SAS, as sh words: the program and the profile's options.
 * Over SSH they are used as written in the profile, as the SSH session does;
 * a local program and its options are quoted, as the stdio session passes
 * them as separate arguments.
 */
export interface SasCommand {
  program: string;
  options: string;
}

export function sasCommandOf(
  saspath: string,
  sasOptions: string[] = [],
  quote = false,
): SasCommand {
  const word = (v: string) => (quote ? shellQuote(v) : v);
  return { program: word(saspath), options: sasOptions.map(word).join(" ") };
}

/**
 * The wrapper: runs SAS in batch mode in the job folder, and records the
 * pids, start and end times and SAS's exit code. SIGTERM stops SAS.
 * The profile's options come after the wrapper's, and win.
 */
export function wrapperScript(sas: SasCommand): string {
  const command = [
    sas.program,
    "-sysin program.sas -log job.log -print job.lst -noterminal",
    sas.options,
  ]
    .filter(Boolean)
    .join(" ");
  return `#!/bin/sh
# A background job of the SAS Extension for Positron.
cd "$(dirname "$0")" || exit 1
POSITRON_SAS_JOB_DIR=$(pwd)
_JAVA_OPTIONS=-Djava.awt.headless=true
export POSITRON_SAS_JOB_DIR _JAVA_OPTIONS
date +%s > started
${command} </dev/null >/dev/null 2>&1 &
sas=$!
echo "$$ $sas" > pid
trap 'kill -TERM "$sas" 2>/dev/null' TERM INT HUP
wait "$sas"
rc=$?
while kill -0 "$sas" 2>/dev/null; do
  wait "$sas"
  rc=$?
done
echo "$rc" > exitcode
date +%s > ended
`;
}

/**
 * Creates the job folder and writes job.json and run.sh; the program comes
 * on standard input. Prints "created".
 */
export function createCommand(record: JobRecord, wrapper: string): string {
  const dir = jobDir(record.id);
  return [
    "umask 077",
    `mkdir -p ${dir} && cd ${dir} || exit 1`,
    `printf '%s' ${shellQuote(JSON.stringify(record))} > job.json`,
    `printf '%s' ${shellQuote(wrapper)} > run.sh`,
    "cat > program.sas",
    "echo created",
  ].join("\n");
}

/**
 * Starts the wrapper detached: in its own session (setsid) where the system
 * has it, with hangups ignored everywhere, so it outlives the connection and
 * the window. Prints "started".
 */
export function startCommand(id: string): string {
  const dir = jobDir(id);
  const run = `sh ${dir}/run.sh </dev/null >/dev/null 2>&1 &`;
  return [
    `cd ${dir} || exit ${EXIT_NO_JOB}`,
    `if command -v setsid >/dev/null 2>&1; then setsid nohup ${run} else nohup ${run} fi`,
    "echo started",
  ].join("\n");
}

/** Prints one block per job (all, or the one with `id`): see parseJobs. */
export function listCommand(id?: string): string {
  const files = RESULT_FILES.join(" ");
  return [
    `cd "$HOME/${JOBS_FOLDER}" 2>/dev/null || exit 0`,
    `for d in ${id ? jobDir(id) && id : "*"}; do`,
    '  [ -f "$d/job.json" ] || continue',
    "  printf '@@job %s\\n' \"$d\"",
    "  printf '@@record '; tr -d '\\n' < \"$d/job.json\"; echo",
    '  printf \'@@exit %s\\n\' "$(cat "$d/exitcode" 2>/dev/null)"',
    '  printf \'@@started %s\\n\' "$(cat "$d/started" 2>/dev/null)"',
    '  printf \'@@ended %s\\n\' "$(cat "$d/ended" 2>/dev/null)"',
    "  [ -e \"$d/stop-requested\" ] && echo '@@stop'",
    '  if [ ! -e "$d/exitcode" ] && [ -f "$d/pid" ]; then',
    '    set -- $(cat "$d/pid")',
    '    if kill -0 "$1" 2>/dev/null && ps -o args= -p "$1" 2>/dev/null | grep -q "$d"; then echo "@@alive"; fi',
    "  fi",
    `  for f in ${files}; do [ -s "$d/$f" ] && printf '@@file %s\\n' "$f"; done`,
    "done",
    "true",
  ].join("\n");
}

/** The jobs listCommand prints. */
export function parseJobs(stdout: string): HostJob[] {
  const jobs: HostJob[] = [];
  let job: HostJob | undefined;
  for (const line of stdout.split("\n")) {
    const match = line.match(/^@@(\w+) ?(.*)$/);
    if (!match) {
      continue;
    }
    const [, tag, value] = match;
    if (tag === "job") {
      job = isJobId(value)
        ? { id: value, stopRequested: false, alive: false, files: [] }
        : undefined;
      if (job) {
        jobs.push(job);
      }
      continue;
    }
    if (!job) {
      continue;
    }
    switch (tag) {
      case "record":
        try {
          job.record = JSON.parse(value);
        } catch {
          job.record = undefined;
        }
        break;
      case "exit":
        job.exitCode = /^\d+$/.test(value.trim())
          ? Number(value.trim())
          : undefined;
        break;
      case "started":
      case "ended": {
        const seconds = Number(value.trim());
        if (value.trim() && Number.isFinite(seconds)) {
          job[tag === "started" ? "startedAt" : "endedAt"] = seconds * 1000;
        }
        break;
      }
      case "stop":
        job.stopRequested = true;
        break;
      case "alive":
        job.alive = true;
        break;
      case "file": {
        const file = RESULT_FILES.find((f) => f === value.trim());
        if (file) {
          job.files.push(file);
        }
        break;
      }
    }
  }
  return jobs;
}

/** Prints a file of the job. */
export function readCommand(id: string, file: ResultFile): string {
  return `cat ${jobDir(id)}/${file} 2>/dev/null || exit ${EXIT_NO_JOB}`;
}

/**
 * Stops a running job: records that it was asked to stop, then sends
 * SIGTERM to the wrapper, which stops SAS; SAS gets SIGKILL if it is still
 * running after `graceSeconds`.
 */
export function cancelCommand(id: string, graceSeconds = 10): string {
  return [
    `cd ${jobDir(id)} 2>/dev/null || exit ${EXIT_NO_JOB}`,
    `[ -e exitcode ] && exit ${EXIT_ENDED}`,
    ": > stop-requested",
    '[ -f pid ] && set -- $(cat pid) && kill -TERM "$1" 2>/dev/null',
    // Only the timer goes to the background, without this shell's output:
    // the command ends now, not when the timer does.
    `if [ -n "$2" ]; then (sleep ${graceSeconds}; [ -e exitcode ] || kill -KILL "$2" 2>/dev/null) </dev/null >/dev/null 2>&1 & fi`,
    "exit 0",
  ].join("\n");
}

/**
 * Stops the job if it is running, and removes its folder. The wrapper is
 * killed outright, not asked to stop: on TERM it would write its exit code
 * while rm runs, and rm would fail with "Directory not empty". A job that
 * is just starting can still add its first files, so rm is tried again,
 * stopping the job again if its pid has appeared.
 */
export function deleteCommand(id: string): string {
  const dir = jobDir(id);
  return [
    `[ -d ${dir} ] || exit 0`,
    "cd /",
    "for attempt in 1 2 3 4 5; do",
    `  if [ ! -e ${dir}/exitcode ] && [ -f ${dir}/pid ]; then set -- $(cat ${dir}/pid); kill -KILL "$1" "$2" 2>/dev/null; fi`,
    `  rm -rf ${dir} 2>/dev/null`,
    `  [ -e ${dir} ] || exit 0`,
    "  sleep 1",
    "done",
    `rm -rf ${dir}`,
  ].join("\n");
}

/** Removes jobs that ended more than `days` days ago. */
export function pruneCommand(days: number): string {
  const n = Math.max(1, Math.floor(days));
  return [
    `cd "$HOME/${JOBS_FOLDER}" 2>/dev/null || exit 0`,
    "for d in *; do",
    `  [ -f "$d/exitcode" ] && [ -n "$(find "$d/exitcode" -mtime +${n} 2>/dev/null)" ] && rm -rf "$d"`,
    "done",
    "true",
  ].join("\n");
}

/** Jobs on this machine (with `sh`) or on a UNIX or Linux SSH server. */
export class UnixHost implements JobHost {
  /** The wrapper exports the job folder. */
  readonly htmlFolder = "%sysget(POSITRON_SAS_JOB_DIR)";

  /**
   * @param sas how to start SAS, or a function that finds out on the host
   *  (an SSH profile without saspath), called when a job is created.
   */
  constructor(
    private readonly shell: Shell,
    private readonly sas: SasCommand | (() => Promise<SasCommand>),
    readonly autoExecLines: string[] = [],
  ) {}

  async create(record: JobRecord, program: string): Promise<void> {
    const sas = typeof this.sas === "function" ? await this.sas() : this.sas;
    const result = check(
      await this.shell.run(createCommand(record, wrapperScript(sas)), program),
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
    return check(await this.shell.run(readCommand(id, file)), id).stdout;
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
