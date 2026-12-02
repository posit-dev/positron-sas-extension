// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs as SAS processes the extension starts itself, on a host
// (JobHost) that keeps a folder per job: SAS in batch mode on UNIX and Linux
// (unix.ts), or a SAS Integration Technologies runner on Windows
// (windows.ts). Every call reads the job folders again, so jobs from other
// windows and from before a reload show up too.
import {
  AlreadyFinishedError,
  JobNotFoundError,
  type JobsPage,
} from "../JobsModel";
import type { JobsBackend } from "../backend";
import type { ComputeLogLine, ExecutionJob } from "../types";
import {
  HostJob,
  JobRecord,
  ResultFile,
  jobProgram,
  logLinesOf,
  newJobId,
  parseFileId,
  sortJobs,
  stateOf,
  toExecutionJob,
} from "./model";
import type { ShellResult } from "./shell";

/** Where jobs run, and the commands for their folders there. */
export interface JobHost {
  /** Where ODS HTML5 writes results.html, as a SAS expression. */
  readonly htmlFolder: string;
  readonly autoExecLines: string[];
  /** Creates the job's folder with job.json and program.sas. */
  create(record: JobRecord, program: string): Promise<void>;
  start(id: string): Promise<void>;
  /** All jobs, or the one with `id`. */
  list(id?: string): Promise<HostJob[]>;
  /** Throws JobNotFoundError when the job or the file is gone. */
  read(id: string, file: ResultFile): Promise<string>;
  /** Throws JobNotFoundError or AlreadyFinishedError. */
  cancel(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Removes jobs that ended more than `days` days ago. */
  prune(days: number): Promise<void>;
  dispose(): void;
}

/** What a job is submitted with. */
export interface JobSubmission {
  title: string;
  description?: string;
  code: string;
}

export class ProcessJobs implements JobsBackend {
  constructor(
    private readonly host: JobHost,
    /** The connection profile's name, recorded with each job. */
    private readonly profile: string,
  ) {}

  async listJobs(start: number, limit: number): Promise<JobsPage> {
    const jobs = sortJobs(await this.host.list());
    const now = Date.now();
    return {
      items: jobs
        .slice(start, start + limit)
        .map((job) => toExecutionJob(job, now)),
      hasMore: jobs.length > start + limit,
    };
  }

  async getState(id: string): Promise<string> {
    return stateOf(await this.find(id)).state;
  }

  async getJob(id: string): Promise<ExecutionJob> {
    return toExecutionJob(await this.find(id));
  }

  cancel(id: string): Promise<void> {
    return this.host.cancel(id);
  }

  deleteJob(id: string): Promise<void> {
    return this.host.remove(id);
  }

  async getLogLines(fileId: string): Promise<ComputeLogLine[]> {
    return logLinesOf(await this.getFileText(fileId));
  }

  getFileText(fileId: string): Promise<string> {
    const parsed = parseFileId(fileId);
    if (!parsed) {
      throw new JobNotFoundError(fileId);
    }
    return this.host.read(parsed.jobId, parsed.file);
  }

  async submit(submission: JobSubmission): Promise<ExecutionJob> {
    const record: JobRecord = {
      id: newJobId(),
      title: submission.title,
      description: submission.description,
      profile: this.profile,
      submittedAt: new Date().toISOString(),
      code: submission.code,
    };
    await this.host.create(
      record,
      jobProgram(
        submission.code,
        this.host.htmlFolder,
        this.host.autoExecLines,
      ),
    );
    await this.host.start(record.id);
    return toExecutionJob({
      id: record.id,
      record,
      stopRequested: false,
      alive: true,
      files: [],
    });
  }

  prune(days: number): Promise<void> {
    return this.host.prune(days);
  }

  dispose(): void {
    this.host.dispose();
  }

  private async find(id: string): Promise<HostJob> {
    const [job] = await this.host.list(id);
    if (!job) {
      throw new JobNotFoundError(id);
    }
    return job;
  }
}

/** The exit status of host commands for a job that isn't there. */
export const EXIT_NO_JOB = 3;
/** The exit status of cancel for a job that has ended. */
export const EXIT_ENDED = 4;

/**
 * The result of a host command that succeeded; throws JobNotFoundError,
 * AlreadyFinishedError, or an error with the command's error output.
 */
export function check(result: ShellResult, id = ""): ShellResult {
  if (result.code === EXIT_NO_JOB) {
    throw new JobNotFoundError(id);
  }
  if (result.code === EXIT_ENDED) {
    throw new AlreadyFinishedError(id);
  }
  if (result.code !== 0) {
    throw new Error(
      result.stderr.trim() ||
        `The command ended with exit status ${result.code ?? "unknown"}.`,
    );
  }
  return result;
}

/** Throws when a command's output lacks the word it ends with. */
export function expectOutput(
  result: ShellResult,
  word: string,
  failure: string,
): void {
  if (!result.stdout.includes(word)) {
    throw new Error(result.stderr.trim() || failure);
  }
}
