// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Whether the SAS session a restored console was attached to is still there.
// Nothing here imports `vscode`.
import { parseStatus } from "../connection/ssh/persistent/scripts";

/** What is known about a recorded SAS session on the server. */
export type RemoteSessionState = "running" | "gone" | "unknown";

/**
 * The state of session `id`, from `readStatus`, which prints what
 * `statusCommand` prints. A SAS session that has ended or whose folder is
 * missing is gone. A failure to find out, such as a server that can't be
 * reached without a prompt, is "unknown": the console then restores as before
 * and decides when it attaches.
 */
export async function remoteSessionState(
  readStatus: () => Promise<string>,
  timeoutMs: number,
): Promise<RemoteSessionState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stdout = await Promise.race([
      readStatus(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
    return parseStatus(stdout) === "running" ? "running" : "gone";
  } catch {
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}
