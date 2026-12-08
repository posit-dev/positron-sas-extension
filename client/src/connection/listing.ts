// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The SAS listing of a run on a stdio or SSH connection (#255). SAS in line
// mode writes the listing to stdout, in the middle of the log, so the
// connection can't tell it apart from the log. When the listing is to be saved
// next to the program (SAS.output.saveNextToProgram), the run sends it to a
// file in the session's WORK folder instead, named like the HTML body file,
// and the connection reads that file back after the run, as it does the HTML.
//
// Nothing here imports `vscode`, so it can be unit tested.

const NAME = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** The statement that sends the listing to `<name>.lst` in the WORK folder. */
export function listingOpenCode(name: string): string {
  return `ods listing file="${name}.lst";`;
}

/** The statement that ends it, so later code lists to the log again. */
export const LISTING_CLOSE = "ods listing close;";

/**
 * The listing file name (without .lst) in a line of code, or `defaultValue`.
 * Only a name the extension made, a UUID, counts.
 */
export function extractListingFileName(
  line: string,
  defaultValue: string,
): string {
  return (
    line.match(new RegExp(`ods listing file="(${NAME})\\.lst"`, "i"))?.[1] ??
    defaultValue
  );
}

/** Whether a connection type sends the listing to a file for the extension. */
export function listingFromFile(connectionType: string | undefined): boolean {
  return connectionType === "stdio" || connectionType === "ssh";
}
