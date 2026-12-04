// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import { attachableComputeSession } from "../../../src/connection/rest/attach";
import { SessionGoneError } from "../../../src/connection/sessionGone";

/** An error as axios raises it for an HTTP status. */
const httpError = (status: number) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status },
  });

describe("attachableComputeSession", () => {
  it("returns a session that is idle, running or pending", async () => {
    for (const state of ["idle", "running", "pending", "Idle"]) {
      const session = { id: "s1", state };
      expect(await attachableComputeSession("s1", async () => session)).to.equal(
        session,
      );
    }
  });

  it("asks for the session it was given", async () => {
    let asked: string | undefined;
    await attachableComputeSession("abc-123", async (id) => {
      asked = id;
      return { state: "idle" };
    });
    expect(asked).to.equal("abc-123");
  });

  it("accepts a session without a state", async () => {
    const session = { id: "s1", state: undefined };
    expect(await attachableComputeSession("s1", async () => session)).to.equal(
      session,
    );
  });

  it("says the session is gone for 404, 403 and 410", async () => {
    for (const status of [404, 403, 410]) {
      let error: unknown;
      await attachableComputeSession("s1", async () => {
        throw httpError(status);
      }).catch((err) => (error = err));
      expect(error, `status ${status}`).to.be.instanceOf(SessionGoneError);
    }
  });

  it("says the session is gone when it has ended", async () => {
    for (const state of ["completed", "failed", "stopped", "FAILED"]) {
      let error: unknown;
      await attachableComputeSession("s1", async () => ({ state })).catch(
        (err) => (error = err),
      );
      expect(error, state).to.be.instanceOf(SessionGoneError);
    }
  });

  it("passes on other failures: a new session would fail the same way", async () => {
    const failures = [httpError(500), httpError(401), new Error("getaddrinfo ENOTFOUND")];
    for (const failure of failures) {
      let error: unknown;
      await attachableComputeSession("s1", async () => {
        throw failure;
      }).catch((err) => (error = err));
      expect(error).to.equal(failure);
      expect(error).to.not.be.instanceOf(SessionGoneError);
    }
  });
});
