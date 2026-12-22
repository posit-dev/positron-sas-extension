// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Writes the log, listing and ODS HTML of a run beside its program: for
// SAS.output.saveNextToProgram (#255), and always for background jobs (#263).
// See ./core.ts and ./content.ts.
import { LogOutputChannel, Uri, l10n, window, workspace } from "vscode";

import { ProgramOutput, canSaveBeside, outputFiles, writeFiles } from "./core";
import type { WriteResult } from "./core";

export { logText } from "./core";
export type { ProgramOutput } from "./core";

let channel: LogOutputChannel | undefined;
let notedUntitled = false;

/** Writes beside a program that is not in the workspace. */
type ContentWriter = (
  program: Uri,
  output: ProgramOutput,
) => Promise<WriteResult>;

/** By URI scheme: SAS Content and SAS Server register theirs. */
const contentWriters = new Map<string, ContentWriter>();

export function registerContentWriter(
  scheme: string,
  writer: ContentWriter,
): void {
  contentWriters.set(scheme, writer);
}

/** Opened on first use: it only ever says why a file was not written. */
function note(message: string): void {
  channel ??= window.createOutputChannel("SAS Output Files", { log: true });
  channel.info(message);
}

export function isSaveNextToProgramEnabled(): boolean {
  return !!workspace
    .getConfiguration("SAS")
    .get<boolean>("output.saveNextToProgram");
}

/**
 * Write what a run produced beside its program. A run writes when the setting
 * is on, and only into the workspace. A background job always writes, also
 * into SAS Content and SAS Server folders, as SAS Studio does.
 * Never throws: a run doesn't fail because a file could not be written.
 */
export async function saveProgramOutput(
  program: Uri | undefined,
  output: ProgramOutput,
  { untitled = false, backgroundJob = false } = {},
): Promise<void> {
  if (!program || !(backgroundJob || isSaveNextToProgramEnabled())) {
    return;
  }
  const writer = backgroundJob ? contentWriters.get(program.scheme) : undefined;
  if (!writer && !canSaveBeside(program.toString(), untitled)) {
    if (!notedUntitled) {
      notedUntitled = true;
      note(
        "No output files are written beside this program: it is not a saved file in a folder that can be written to (an unsaved editor, or, for a run, a file in SAS Content or on a SAS server).",
      );
    }
    return;
  }

  let result: WriteResult;
  try {
    result = writer
      ? await writer(program, output)
      : await writeFiles(outputFiles(program.toString(), output), (file) =>
          Promise.resolve(
            workspace.fs.writeFile(
              Uri.parse(file.uri),
              new TextEncoder().encode(file.text),
            ),
          ),
        );
  } catch (error) {
    result = {
      written: [],
      failed: [
        {
          uri: program.toString(),
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  if (result.failed.length) {
    for (const failure of result.failed) {
      note(`Could not write ${failure.uri}: ${failure.message}`);
    }
    warnNotSaved(program, result.failed[0].message);
  }
}

export function warnNotSaved(program: Uri, message: string): void {
  window.showWarningMessage(
    l10n.t("Could not save the SAS output next to {program}: {message}", {
      program: program.path.split("/").pop() ?? "",
      message,
    }),
  );
}
