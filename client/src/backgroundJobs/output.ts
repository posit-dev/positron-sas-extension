// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What a finished background job left, as the text of a log, a listing and an
// HTML report, for SAS.output.saveNextToProgram (#255). It reads the same
// files the Background Jobs view opens, from the Files service or from the
// SAS host, so it works wherever the job ran. Nothing here imports `vscode`.
import { logText } from "../components/programOutput/core";
import type { ProgramOutput } from "../components/programOutput/core";
import type { JobsBackend } from "./backend";
import type { ExecutionJob } from "./types";
import { htmlFileOf, listingFileOf, logFileOf, logJsonFileOf } from "./utils";

type Reader = Pick<JobsBackend, "getFileText" | "getLogLines">;

/**
 * The log, listing and HTML of a job. A part the job didn't produce is left
 * out, and so is one that can't be read: the others are still worth keeping.
 */
export async function jobOutput(
  job: ExecutionJob,
  backend: Reader,
  onError: (part: string, error: unknown) => void = () => undefined,
): Promise<ProgramOutput> {
  const output: ProgramOutput = {};
  const attempt = async (
    part: string,
    read: () => Promise<string | undefined>,
  ) => {
    try {
      return await read();
    } catch (error) {
      onError(part, error);
      return undefined;
    }
  };

  output.log = await attempt("log", async () => {
    const text = logFileOf(job);
    if (text?.kind === "log") {
      return backend.getFileText(text.id);
    }
    const structured = logJsonFileOf(job);
    if (structured) {
      const lines = await backend.getLogLines(structured.id);
      return lines.length ? logText(lines) : undefined;
    }
    return undefined;
  });

  const listing = listingFileOf(job);
  if (listing) {
    output.listing = await attempt("listing", () =>
      backend.getFileText(listing.id),
    );
  }
  const html = htmlFileOf(job);
  if (html) {
    output.html = await attempt("html", () => backend.getFileText(html.id));
  }
  return output;
}
