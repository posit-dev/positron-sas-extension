// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The files a SAS run leaves next to its program when
// SAS.output.saveNextToProgram is on (#255): <program>.log, <program>.lst and
// <program>.html, written by the extension from what it fetched from wherever
// SAS ran (the Files service, the SAS host over ssh, the session's own log),
// so they appear in the program's folder even when SAS itself can't see it.
//
// Nothing here imports `vscode`, so it can be unit tested.

/** What a run produced; every part is optional. */
export interface ProgramOutput {
  log?: string;
  listing?: string;
  html?: string;
}

/** One file to write: the URI of the file, as a string, and its text. */
export interface OutputFile {
  uri: string;
  text: string;
}

const EXTENSIONS: [keyof ProgramOutput, string][] = [
  ["log", ".log"],
  ["listing", ".lst"],
  ["html", ".html"],
];

/** Schemes of files in the workspace, which the extension may write to. */
const WORKSPACE_SCHEMES = /^(file|vscode-remote):/i;

/**
 * Whether output can be written beside a program: a saved file in the
 * workspace (local, or on a Remote-SSH, WSL or container host). Untitled
 * editors have no folder, and files in SAS Content or on a SAS server are
 * not in the workspace.
 */
export function canSaveBeside(programUri: string, untitled = false): boolean {
  if (untitled || !WORKSPACE_SCHEMES.test(programUri)) {
    return false;
  }
  return !stripQuery(programUri).endsWith("/");
}

/** One file to write, by its name in the program's folder. */
export interface NamedOutput {
  name: string;
  text: string;
}

/**
 * The names and contents of the files for the parts that a run produced. A
 * part that is missing or blank is left out, so a program with no listing
 * doesn't get an empty .lst, and a file never overwrites the program itself
 * (a program named x.log).
 */
export function outputNames(
  programName: string,
  output: ProgramOutput,
): NamedOutput[] {
  const dot = programName.lastIndexOf(".");
  // A name that is only an extension (".sas") keeps it as its stem.
  const stem = dot > 0 ? programName.slice(0, dot) : programName;
  const files: NamedOutput[] = [];
  for (const [part, extension] of EXTENSIONS) {
    const text = output[part];
    const name = stem + extension;
    if (text === undefined || text.trim() === "" || name === programName) {
      continue;
    }
    files.push({ name, text });
  }
  return files;
}

/** The files for a program in the workspace, as URIs in its folder. */
export function outputFiles(
  programUri: string,
  output: ProgramOutput,
): OutputFile[] {
  const path = stripQuery(programUri);
  const slash = path.lastIndexOf("/");
  const folder = path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  if (!name) {
    return [];
  }
  return outputNames(name, output).map((file) => ({
    uri: folder + file.name,
    text: file.text,
  }));
}

function stripQuery(uri: string): string {
  const end = uri.search(/[?#]/);
  return end === -1 ? uri : uri.slice(0, end);
}

/** The log as text, one line each, as SAS writes it. */
export function logText(lines: readonly { line: string }[]): string {
  return lines.map((l) => l.line).join("\n") + (lines.length ? "\n" : "");
}

/** What writing the files came to. */
export interface WriteResult {
  written: string[];
  failed: { uri: string; message: string }[];
}

/** Write each file with `write`, going on after one fails. */
export async function writeFiles(
  files: readonly OutputFile[],
  write: (file: OutputFile) => Promise<void>,
): Promise<WriteResult> {
  const result: WriteResult = { written: [], failed: [] };
  for (const file of files) {
    try {
      await write(file);
      result.written.push(file.uri);
    } catch (error) {
      result.failed.push({
        uri: file.uri,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}
