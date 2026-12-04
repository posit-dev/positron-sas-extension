// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Attaching a console to the SAS Viya compute session it ran before the
// Positron window reloaded. Nothing here imports `vscode`.
import { SessionGoneError } from "../sessionGone";
import { httpStatus } from "./keepAlive";

/** Compute session states that are over: the session can't run code again. */
const ENDED_STATES = new Set(["completed", "failed", "stopped"]);

/** HTTP statuses that mean the session isn't there for this user any more. */
const GONE_STATUSES = new Set([403, 404, 410]);

/**
 * The compute session `id`, if it is still there and can run code.
 * Throws SessionGoneError when the server doesn't know it (the inactivity
 * timeout ended it, or it was deleted) or it has ended. Other failures, such
 * as a network error, are thrown as they are: starting a new session would
 * fail the same way.
 */
export async function attachableComputeSession<
  T extends { state?: string },
>(id: string, get: (id: string) => Promise<T>): Promise<T> {
  let session: T;
  try {
    session = await get(id);
  } catch (err) {
    if (GONE_STATUSES.has(httpStatus(err))) {
      throw new SessionGoneError(`The compute session ${id} is gone.`);
    }
    throw err;
  }
  const state = session.state?.toLowerCase();
  if (state && ENDED_STATES.has(state)) {
    throw new SessionGoneError(`The compute session ${id} has ${state}.`);
  }
  return session;
}
