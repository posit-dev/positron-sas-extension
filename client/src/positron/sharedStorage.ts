// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as fs from "fs";
import * as path from "path";

import { findSasErrors, quoteLocalPath } from "./xptFormat";

// No VS Code imports: this module is unit-tested without VS Code.

/** The part of a SAS session the probe and the file commands use. */
export interface SilentSession {
  runSilent(code: string): Promise<string>;
}

/**
 * Whether SAS and Positron see the same files (#155): true when a path in
 * the workspace means the same file to both, false when SAS runs on a
 * machine with its own disk (SAS Viya compute, SAS 9.4 or Analytics Pro over
 * SSH without a shared mount), null when the check couldn't tell.
 */
export interface SharedStorage {
  shared: boolean | null;
  /** One sentence for the assistant: what was checked, or why it failed. */
  note: string;
}

const MARKER = "_SASSHARED=";
const SENTINEL_PREFIX = ".sas-positron-probe-";

/** The file system calls the probe makes; replaced in tests. */
export interface ProbeFs {
  writeFile(file: string, data: string): Promise<void>;
  unlink(file: string): Promise<void>;
}

const nodeFs: ProbeFs = {
  writeFile: (file, data) => fs.promises.writeFile(file, data, { flag: "wx" }),
  unlink: (file) => fs.promises.unlink(file),
};

function sasSees(log: string): boolean | undefined {
  const match = new RegExp(`${MARKER}(\\d+)`).exec(log);
  return match ? match[1] !== "0" : undefined;
}

function existsCode(file: string): string {
  // A DATA step, so a path with & or % isn't taken for a macro reference.
  return `data _null_; x = fileexist(${quoteLocalPath(file)}); put '${MARKER}' x; run;`;
}

/**
 * Check whether the SAS session sees the workspace folder's files. It
 * creates an empty hidden file in the folder, asks SAS whether the same path
 * exists, and removes the file again. Nothing is written when the folder is
 * read-only: then it asks only whether SAS has the folder, which can show
 * that storage is separate but not that it is shared.
 */
export async function probeSharedStorage(
  session: SilentSession,
  folder: string,
  files: ProbeFs = nodeFs,
): Promise<SharedStorage> {
  const sentinel = path.join(
    folder,
    `${SENTINEL_PREFIX}${Math.random().toString(36).slice(2, 10)}`,
  );
  let written = false;
  try {
    try {
      await files.writeFile(sentinel, "");
      written = true;
    } catch {
      // A folder Positron can't write to: fall back to the folder itself.
    }
    const target = written ? sentinel : folder;
    const log = await session.runSilent(existsCode(target));
    if (findSasErrors(log).length > 0) {
      return { shared: null, note: "The check could not run in SAS." };
    }
    const seen = sasSees(log);
    if (seen === undefined) {
      return { shared: null, note: "SAS did not answer the check." };
    }
    if (written) {
      return seen
        ? {
            shared: true,
            note: `SAS sees files Positron creates in ${folder}.`,
          }
        : {
            shared: false,
            note: `SAS does not see files Positron creates in ${folder}: the workspace is not on a disk the SAS server can read.`,
          };
    }
    return seen
      ? {
          shared: null,
          note: `SAS has a folder at ${folder}, but the workspace is read-only, so it could not be told whether it is the same folder.`,
        }
      : {
          shared: false,
          note: `SAS has no folder at ${folder}: the workspace is not on a disk the SAS server can read.`,
        };
  } catch (e) {
    return {
      shared: null,
      note: `The check failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    if (written) {
      await files.unlink(sentinel).catch(() => undefined);
    }
  }
}

// ─── What each running console knows ─────────────────────────────────────────

interface Entry {
  session: SilentSession;
  storage?: Promise<SharedStorage>;
}

const live = new Map<string, Entry>();

/** Make a console reachable by its session ID; returns an unregister call. */
export function registerAgentSession(
  sessionId: string,
  session: SilentSession,
): () => void {
  const entry: Entry = { session };
  live.set(sessionId, entry);
  return () => {
    if (live.get(sessionId) === entry) {
      live.delete(sessionId);
    }
  };
}

export function agentSession(sessionId: string): SilentSession | undefined {
  return live.get(sessionId)?.session;
}

/** Record the pending or finished shared-storage check of a console. */
export function setSharedStorageCheck(
  sessionId: string,
  check: Promise<SharedStorage>,
): void {
  const entry = live.get(sessionId);
  if (entry) {
    entry.storage = check;
  }
}

/**
 * The result of a console's shared-storage check, waiting up to `waitMs` for
 * one still running. Undefined when there is none or it is not done by then.
 */
export async function sharedStorageOf(
  sessionId: string,
  waitMs = 5000,
): Promise<SharedStorage | undefined> {
  const check = live.get(sessionId)?.storage;
  if (!check) {
    return undefined;
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), waitMs);
  });
  try {
    return await Promise.race([check, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
