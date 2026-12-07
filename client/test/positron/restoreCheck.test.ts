// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import * as sinon from "sinon";

import { remoteSessionState } from "../../src/positron/restoreCheck";

describe("remoteSessionState", () => {
  it("is running for a SAS process that is up", async () => {
    expect(
      await remoteSessionState(() => Promise.resolve("running\n"), 1000),
    ).to.equal("running");
  });

  it("is gone for an ended session", async () => {
    expect(
      await remoteSessionState(() => Promise.resolve("ended\n"), 1000),
    ).to.equal("gone");
  });

  it("is gone when the session's folder is missing", async () => {
    expect(
      await remoteSessionState(() => Promise.resolve("missing\n"), 1000),
    ).to.equal("gone");
  });

  it("is unknown when the server can't be asked", async () => {
    expect(
      await remoteSessionState(
        () =>
          Promise.reject(
            new Error("All configured authentication methods failed"),
          ),
        1000,
      ),
    ).to.equal("unknown");
  });

  it("is unknown when the answer takes too long", async () => {
    const clock = sinon.useFakeTimers();
    try {
      const state = remoteSessionState(
        () => new Promise<string>(() => {}),
        8000,
      );
      await clock.tickAsync(8000);
      expect(await state).to.equal("unknown");
    } finally {
      clock.restore();
    }
  });
});
