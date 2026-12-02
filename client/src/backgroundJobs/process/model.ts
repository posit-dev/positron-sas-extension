// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs that the extension runs as SAS processes of its own, for
// connections without the SAS Viya Job Execution service: SAS in batch mode
// (stdio, SSH to UNIX and Linux), or a SAS Integration Technologies session
// held by a PowerShell runner (COM, IOM, SSH to Windows).
//
// Each job has a folder, ~/.positron-sas/jobs/<id>/, on the machine where it
// runs. The folder is the only record of the job:
//
//   job.json        the job (JobRecord), written at submit
//   program.sas     the code
//   pid             the runner's process id (UNIX: "<runner> <sas>")
//   started, ended  UNIX seconds
//   exitcode        0 (no warnings), 1 (warnings) or 2 and above (errors)
//   error.txt       why the runner failed, if it says
//   stop-requested  written by Cancel, before the process is stopped
//   job.log         the SAS log
//   job.lst         the SAS listing
//   results.html    the ODS HTML5 output
//
// Nothing here imports `vscode`, so it can be unit tested.
import type {
  ComputeLogLine,
  ExecutionJob,
  JobState,
  SasError,
} from "../types";

/** The jobs folder, relative to the user's home. */
export const JOBS_FOLDER = ".positron-sas/jobs";

/** The files a job can show, by their name in the job folder. */
export const LOG_FILE = "job.log";
export const LISTING_FILE = "job.lst";
export const HTML_FILE = "results.html";
export const RESULT_FILES = [LOG_FILE, LISTING_FILE, HTML_FILE] as const;
export type ResultFile = (typeof RESULT_FILES)[number];

/** A job that hasn't started this long after it was submitted is lost. */
const START_GRACE_MS = 120_000;

/** What job.json holds. */
export interface JobRecord {
  id: string;
  title: string;
  description?: string;
  /** The connection profile it was submitted with. */
  profile: string;
  /** ISO time. */
  submittedAt: string;
  code: string;
}

/** A job as its folder shows it. */
export interface HostJob {
  id: string;
  record?: JobRecord;
  exitCode?: number;
  /** stop-requested exists. */
  stopRequested: boolean;
  /** The runner is still running. */
  alive: boolean;
  /** Epoch milliseconds. */
  startedAt?: number;
  endedAt?: number;
  files: ResultFile[];
  error?: string;
}

/** Job ids sort by submit time: 20261202-103012-1a2b3c. */
export function newJobId(now = new Date(), random = Math.random()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const suffix = Math.floor(random * 0xffffff)
    .toString(16)
    .padStart(6, "0");
  return `${stamp}-${suffix}`;
}

export function isJobId(id: string): boolean {
  return /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(id);
}

/** Identifies a file of a job, as a JobFile id: "<job id>:<file>". */
export function fileIdOf(jobId: string, file: ResultFile): string {
  return `${jobId}:${file}`;
}

export function parseFileId(
  fileId: string,
): { jobId: string; file: ResultFile } | undefined {
  const [jobId, name] = fileId.split(":");
  const file = RESULT_FILES.find((f) => f === name);
  return isJobId(jobId) && file ? { jobId, file } : undefined;
}

/** The job's state and error, from its folder. */
export function stateOf(
  job: HostJob,
  now = Date.now(),
): { state: JobState; error?: SasError } {
  if (job.exitCode === undefined && job.alive) {
    return { state: job.startedAt ? "running" : "pending" };
  }
  if (job.stopRequested) {
    return { state: "canceled" };
  }
  if (job.error) {
    return { state: "failed", error: { message: job.error.trim() } };
  }
  if (job.exitCode === 0) {
    return { state: "completed" };
  }
  if (job.exitCode === 1) {
    return {
      state: "completed",
      error: { message: "SAS reported warnings. See the log." },
    };
  }
  if (job.exitCode !== undefined) {
    return {
      state: "failed",
      error: {
        message: job.files.includes(LOG_FILE)
          ? `SAS ended with exit code ${job.exitCode}. See the log.`
          : `SAS ended with exit code ${job.exitCode} without writing a log. Check saspath and sasOptions in the connection profile.`,
      },
    };
  }
  // Not running and no exit code: about to start, or gone.
  const submitted = Date.parse(job.record?.submittedAt ?? "");
  if (!job.startedAt && now - submitted < START_GRACE_MS) {
    return { state: "pending" };
  }
  return {
    state: "failed",
    error: {
      message:
        "The job ended without an exit code: its process was stopped, or the machine restarted.",
    },
  };
}

/** The job in the Job Execution service's shape, for the view. */
export function toExecutionJob(job: HostJob, now = Date.now()): ExecutionJob {
  const { state, error } = stateOf(job, now);
  const title = job.record?.title ?? job.id;
  const ended = state !== "running" && state !== "pending";
  const results: Record<string, string> = {};
  if (ended) {
    for (const file of job.files) {
      // Keys tell utils.classifyResultKey what each file is: a ".log" is
      // read as lines with types (getLogLines), as the JSON log is.
      results[file] = `/files/files/${fileIdOf(job.id, file)}`;
    }
  }
  const endedAt = ended ? (job.endedAt ?? undefined) : undefined;
  return {
    id: job.id,
    state,
    error,
    results,
    jobRequest: {
      name: title,
      description: job.record?.description,
      jobDefinition: {
        name: title,
        type: "Compute",
        code: job.record?.code,
      },
    },
    creationTimeStamp: job.record?.submittedAt,
    endTimeStamp: endedAt ? new Date(endedAt).toISOString() : undefined,
    elapsedTime: endedAt && job.startedAt ? endedAt - job.startedAt : undefined,
    submittedByApplication: "positron-sas",
  };
}

/** Newest first: the ids sort by submit time. */
export function sortJobs(jobs: HostJob[]): HostJob[] {
  return [...jobs].sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * A plain-text SAS log as typed lines, for the coloured log view: the line
 * types SAS would have recorded, as far as the text tells.
 */
export function logLinesOf(text: string): ComputeLogLine[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  let current = "normal";
  return lines.map((line) => {
    // Page breaks.
    const clean = line.replace(/^\f/, "");
    if (/^ERROR( \d+-\d+)?:/.test(clean)) {
      current = "error";
    } else if (/^WARNING( \d+-\d+)?:/.test(clean)) {
      current = "warning";
    } else if (/^NOTE( \d+-\d+)?:/.test(clean)) {
      current = "note";
    } else if (/^\d+\s/.test(clean)) {
      current = "source";
    } else if (!/^ {5,}\S/.test(clean)) {
      // Continuation lines of a message are indented; anything else ends it.
      current = "normal";
    }
    return { type: current, line: clean };
  });
}

/**
 * The program a job runs: the profile's autoexec lines, then the code, with
 * its ODS HTML5 output written to `htmlFolder` (a SAS expression for a
 * folder) as results.html.
 */
export function jobProgram(
  code: string,
  htmlFolder: string,
  autoExecLines: string[] = [],
): string {
  return [
    ...autoExecLines,
    `ods html5(id=positronjob) path="${htmlFolder}" body="${HTML_FILE}" options(bitmap_mode='inline' svg_mode='inline');`,
    code,
    `;*';*";*/;run;quit;ods html5(id=positronjob) close;`,
    "",
  ].join("\n");
}

/** Days in an ISO 8601 duration such as P7D or PT12H, at least 1. */
export function durationDays(duration: string): number {
  const match = duration.match(
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/,
  );
  if (!match) {
    return 7;
  }
  const [, y, mo, w, d, h, mi, s] = match.map((v) => Number(v ?? 0));
  const days = y * 365 + mo * 30 + w * 7 + d + h / 24 + mi / 1440 + s / 86400;
  return Math.max(1, Math.ceil(days));
}
