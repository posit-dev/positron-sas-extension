// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import * as sinon from "sinon";

import { RestoreGate } from "../../src/positron/restoreGate";

describe("RestoreGate", () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers();
  });

  afterEach(() => {
    clock.restore();
  });

  /** Whether the gate has opened, after pending callbacks ran. */
  const isOpen = async (gate: RestoreGate) => {
    let open = false;
    void gate.settled().then(() => {
      open = true;
    });
    await clock.tickAsync(0);
    return open;
  };

  it("is open when no console was recorded", async () => {
    const gate = new RestoreGate([], 30_000, () => {});
    expect(await isOpen(gate)).to.be.true;
  });

  it("opens once every recorded console is restored or rejected", async () => {
    const gate = new RestoreGate(["a", "b"], 30_000, () => {});
    gate.willRestore("a");
    gate.settle("a");
    expect(await isOpen(gate)).to.be.false;
    // Not recorded: no effect.
    gate.settle("x");
    expect(await isOpen(gate)).to.be.false;
    gate.settle("b");
    expect(await isOpen(gate)).to.be.true;
  });

  it("opens after the timeout, dropping consoles Positron never asked about", async () => {
    const onTimeout = sinon.spy();
    const gate = new RestoreGate(["asked", "stale"], 30_000, onTimeout);
    gate.willRestore("asked");
    await clock.tickAsync(29_999);
    expect(await isOpen(gate)).to.be.false;
    await clock.tickAsync(1);
    expect(await isOpen(gate)).to.be.true;
    expect(onTimeout.calledOnceWith(["stale"])).to.be.true;
  });

  it("does not time out once open", async () => {
    const onTimeout = sinon.spy();
    const gate = new RestoreGate(["a"], 30_000, onTimeout);
    gate.settle("a");
    await clock.tickAsync(60_000);
    expect(onTimeout.called).to.be.false;
  });
});
