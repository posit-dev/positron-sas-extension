// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What the Background Jobs view, its commands and the result viewers need
// from wherever jobs run: the SAS Viya Job Execution service (JobsModel), or
// SAS processes the extension starts itself for the other connection types
// (process/). Jobs of both kinds take the Job Execution service's shape.
import type { JobsPage } from "./JobsModel";
import type { ComputeLogLine, ExecutionJob } from "./types";

export interface JobsBackend {
  /** This client's jobs, newest first. */
  listJobs(start: number, limit: number): Promise<JobsPage>;
  /** The job's state; throws JobNotFoundError when it is gone. */
  getState(id: string): Promise<string>;
  getJob(id: string): Promise<ExecutionJob>;
  /** Throws AlreadyFinishedError when the job has ended. */
  cancel(id: string): Promise<void>;
  deleteJob(id: string): Promise<void>;
  /** The lines of a structured log file (a JobFile of kind "logJson"). */
  getLogLines(fileId: string): Promise<ComputeLogLine[]>;
  getFileText(fileId: string): Promise<string>;
}

/** A backend that forwards to the one in use, which can change. */
export class ActiveJobsBackend implements JobsBackend {
  constructor(readonly current: () => JobsBackend) {}

  listJobs(start: number, limit: number): Promise<JobsPage> {
    return this.current().listJobs(start, limit);
  }
  getState(id: string): Promise<string> {
    return this.current().getState(id);
  }
  getJob(id: string): Promise<ExecutionJob> {
    return this.current().getJob(id);
  }
  cancel(id: string): Promise<void> {
    return this.current().cancel(id);
  }
  deleteJob(id: string): Promise<void> {
    return this.current().deleteJob(id);
  }
  getLogLines(fileId: string): Promise<ComputeLogLine[]> {
    return this.current().getLogLines(fileId);
  }
  getFileText(fileId: string): Promise<string> {
    return this.current().getFileText(fileId);
  }
}
