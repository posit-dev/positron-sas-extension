// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Writes the log, listing and ODS HTML of a run beside its program, for
// SAS.output.saveNextToProgram (#255). See ./core.ts.
import { LogOutputChannel, Uri, l10n, window, workspace } from "vscode";

import { ProgramOutput, canSaveBeside, outputFiles, writeFiles } from "./core";

export { logText } from "./core";
export type { ProgramOutput } from "./core";

let channel: LogOutputChannel | undefined;
let notedUntitled = false;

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
 * Write what a run produced beside its program, when the setting is on.
 * Never throws: a run doesn't fail because a file could not be written.
 */
export async function saveProgramOutput(
  program: Uri | undefined,
  output: ProgramOutput,
  untitled = false,
): Promise<void> {
  if (!isSaveNextToProgramEnabled() || !program) {
    return;
  }
  if (!canSaveBeside(program.toString(), untitled)) {
    if (!notedUntitled) {
      notedUntitled = true;
      note(
        "SAS.output.saveNextToProgram: no files are written for a program that is not a saved file in the workspace (an unsaved editor, or a file in SAS Content or on a SAS server).",
      );
    }
    return;
  }
  const files = outputFiles(program.toString(), output);
  const result = await writeFiles(files, (file) =>
    Promise.resolve(
      workspace.fs.writeFile(
        Uri.parse(file.uri),
        new TextEncoder().encode(file.text),
      ),
    ),
  );
  if (result.failed.length) {
    for (const failure of result.failed) {
      note(`Could not write ${failure.uri}: ${failure.message}`);
    }
    window.showWarningMessage(
      l10n.t("Could not save the SAS output next to {program}: {message}", {
        program: program.path.split("/").pop() ?? "",
        message: result.failed[0].message,
      }),
    );
  }
}
