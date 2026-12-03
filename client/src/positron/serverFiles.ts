// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { type SilentSession } from "./sharedStorage";
import { findSasErrors, quoteLocalPath } from "./xptFormat";

// No VS Code imports: this module is unit-tested without VS Code.
//
// Read-only access to the SAS server's file system for coding agents (#155),
// through SAS code, so it works for every connection type (Viya, SSH, local,
// Windows) and for storage Positron can't see.

const LIST_MARK = "_SASFL|";
const READ_MARK = "_SASFR|";

export const DEFAULT_LIST_LIMIT = 500;
export const DEFAULT_READ_LINES = 200;
export const MAX_READ_LINES = 2000;

export interface ServerFileEntry {
  name: string;
  isDirectory: boolean;
  /** Bytes; absent for folders or when SAS could not tell. */
  size?: number;
  modified?: string;
}

export interface ServerFileListing {
  path: string;
  entries: ServerFileEntry[];
  /** Entries in the folder, which can exceed `entries.length`. */
  total: number;
  truncated: boolean;
}

export interface ServerFileContent {
  path: string;
  /** The first lines of the file, as text. */
  text: string;
  lines: number;
  /** True when the file has more lines than were read. */
  truncated: boolean;
}

function checkPath(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Argument 'path' must be a path on the SAS server.");
  }
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Argument 'path' must not contain line breaks.");
  }
  return value;
}

function clampInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "number" ? Math.floor(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
}

function markedLines(log: string, mark: string): string[] {
  return log
    .split(/\r?\n/)
    .filter((line) => line.startsWith(mark))
    .map((line) => line.slice(mark.length));
}

function failure(lines: string[], log: string, what: string): Error {
  const errors = findSasErrors(log);
  return new Error(
    lines.find((l) => l.startsWith("ERR|"))?.slice(4) ||
      errors[0] ||
      `SAS did not report ${what}.`,
  );
}

export function buildListCode(dir: string, limit: number): string {
  return `data _null_;
  file log linesize=32767;
  length dir name full $ 4096 sep $ 1 stamp $ 64 msg $ 1024;
  dir = ${quoteLocalPath(dir)};
  sep = ifc(index(dir, '\\') > 0, '\\', '/');
  rc = filename('_sasfd', dir);
  did = dopen('_sasfd');
  if did <= 0 then do;
    msg = sysmsg();
    put '${LIST_MARK}ERR|Cannot open folder ' dir +(-1) ': ' msg;
    stop;
  end;
  total = dnum(did);
  put '${LIST_MARK}N|' total;
  do i = 1 to min(total, ${limit});
    name = dread(did, i);
    full = catx(sep, dir, name);
    rc = filename('_sasfe', full);
    sub = dopen('_sasfe');
    size = .; stamp = '';
    if sub > 0 then do;
      kind = 'D';
      rc = dclose(sub);
    end;
    else do;
      kind = 'F';
      fid = fopen('_sasfe');
      if fid > 0 then do;
        size = input(finfo(fid, 'File Size (bytes)'), ?? best32.);
        stamp = finfo(fid, 'Last Modified');
        rc = fclose(fid);
      end;
    end;
    rc = filename('_sasfe');
    put '${LIST_MARK}' kind +(-1) '|' name +(-1) '|' size +(-1) '|' stamp;
  end;
  rc = dclose(did);
  rc = filename('_sasfd');
run;`;
}

export function parseListing(dir: string, log: string): ServerFileListing {
  const lines = markedLines(log, LIST_MARK);
  const total = Number(
    lines
      .find((l) => l.startsWith("N|"))
      ?.slice(2)
      .trim(),
  );
  if (!Number.isFinite(total)) {
    throw failure(lines, log, "the folder");
  }
  const entries: ServerFileEntry[] = [];
  for (const line of lines) {
    const parts = line.split("|");
    if (parts[0] !== "D" && parts[0] !== "F") {
      continue;
    }
    // The name sits between the kind and the last two fields; it may hold |.
    const modified = parts[parts.length - 1].trim();
    const sizeText = parts[parts.length - 2].trim();
    const size = sizeText && sizeText !== "." ? Number(sizeText) : undefined;
    entries.push({
      name: parts.slice(1, -2).join("|"),
      isDirectory: parts[0] === "D",
      ...(size !== undefined && Number.isFinite(size) ? { size } : {}),
      ...(modified ? { modified } : {}),
    });
  }
  entries.sort(
    (a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      a.name.localeCompare(b.name),
  );
  return { path: dir, entries, total, truncated: entries.length < total };
}

export function buildReadCode(file: string, maxLines: number): string {
  // INFILE reads whole lines (FGET would split them at blanks). The first
  // step marks that SAS ran this, so an empty file isn't taken for a failure.
  return `data _null_;
  file log;
  put '${READ_MARK}START|';
run;
data _null_;
  file log linesize=32767;
  infile ${quoteLocalPath(file)} lrecl=32767 truncover;
  input;
  n + 1;
  if n > ${maxLines} then do;
    put '${READ_MARK}MORE|1';
    stop;
  end;
  put '${READ_MARK}L|' _infile_;
run;`;
}

export function parseContent(file: string, log: string): ServerFileContent {
  const lines = markedLines(log, READ_MARK);
  const errors = findSasErrors(log);
  if (errors.length > 0) {
    throw new Error(errors[0]);
  }
  if (!lines.includes("START|")) {
    throw new Error("SAS did not report on the file.");
  }
  const text = lines.filter((l) => l.startsWith("L|")).map((l) => l.slice(2));
  return {
    path: file,
    text: text.map((l) => l.trimEnd()).join("\n"),
    lines: text.length,
    truncated: lines.some((l) => l.startsWith("MORE|")),
  };
}

export async function listServerFiles(
  session: SilentSession,
  dir: unknown,
  limit?: unknown,
): Promise<ServerFileListing> {
  const folder = checkPath(dir);
  const max = clampInt(limit, DEFAULT_LIST_LIMIT, 5000);
  return parseListing(
    folder,
    await session.runSilent(buildListCode(folder, max)),
  );
}

export async function readServerFile(
  session: SilentSession,
  file: unknown,
  maxLines?: unknown,
): Promise<ServerFileContent> {
  const target = checkPath(file);
  const max = clampInt(maxLines, DEFAULT_READ_LINES, MAX_READ_LINES);
  return parseContent(
    target,
    await session.runSilent(buildReadCode(target, max)),
  );
}
