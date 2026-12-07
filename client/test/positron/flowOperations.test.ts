// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { parseFlow } from "../../src/flows/model";
import { FlowOperation, performEdit } from "../../src/flows/operations";

// The tests run from client/test (ts-node) and from client/out/test (compiled).
const fixtures = [
  join(__dirname, "..", "..", "testFixture"),
  join(__dirname, "..", "..", "..", "testFixture"),
].find((folder) => existsSync(folder));
const studio = readFileSync(join(fixtures, "studio_flow.flw"), "utf8");
const chain = readFileSync(join(fixtures, "test_multi_node.flw"), "utf8");

const lanesOf = (text: string) => {
  const parsed = parseFlow(text);
  return parsed.ok === true ? parsed.flow.lanes : [];
};

describe("flow operations", () => {
  const lane = lanesOf(studio)[0];
  const step = lane.nodes[0];

  it("moves a step in the lane it names", () => {
    const result = performEdit(studio, {
      type: "move",
      laneId: lane.id,
      nodeId: step.id,
      x: 200,
      y: 90,
    });
    expect(result.ok).to.equal(true);
    const moved = lanesOf(result.ok === true ? result.text : "")[0].nodes[0];
    expect([moved.x, moved.y]).to.deep.equal([200, 90]);
  });

  it("does not store a place left of or above the flow's origin", () => {
    const result = performEdit(studio, {
      type: "move",
      laneId: lane.id,
      nodeId: step.id,
      x: -40,
      y: -2,
    });
    const moved = lanesOf(result.ok === true ? result.text : "")[0].nodes[0];
    expect([moved.x, moved.y]).to.deep.equal([0, 0]);
  });

  it("renames a step", () => {
    const result = performEdit(studio, {
      type: "rename",
      laneId: lane.id,
      nodeId: step.id,
      name: "Load the data",
    });
    expect(
      lanesOf(result.ok === true ? result.text : "")[0].nodes[0].name,
    ).to.equal("Load the data");
  });

  it("adds, connects and removes program steps", () => {
    const first = performEdit(studio, {
      type: "add",
      laneId: lane.id,
      kind: "sas",
      x: 700,
      y: 150,
    });
    expect(first.ok).to.equal(true);
    const text = first.ok === true ? first.text : "";
    const added = first.ok === true ? first.id : "";
    const connect: FlowOperation = {
      type: "connect",
      laneId: lane.id,
      source: step.id,
      target: added,
    };
    // The first step's output already goes on to a table; an output may feed
    // several steps.
    const joined = performEdit(text, connect);
    expect(joined.ok).to.equal(true);
    const after = lanesOf(joined.ok === true ? joined.text : "")[0];
    expect(after.edges).to.have.length(lane.edges.length + 1);
    const removed = performEdit(joined.ok === true ? joined.text : "", {
      type: "remove",
      laneId: lane.id,
      nodeIds: [added],
      edgeIndexes: [],
    });
    // The connection went with the step. (The first step keeps the port
    // labels that connecting gave it, so the text is not the original.)
    const back = lanesOf(removed.ok === true ? removed.text : "")[0];
    expect(back.nodes.map((n) => n.id)).to.deep.equal(
      lane.nodes.map((n) => n.id),
    );
    expect(back.edges).to.have.length(lane.edges.length);
  });

  it("finds nothing when the flow has changed since the request was made", () => {
    expect(
      performEdit(studio, {
        type: "move",
        laneId: lane.id,
        nodeId: "no-such-step",
        x: 1,
        y: 1,
      }),
    ).to.deep.equal({ ok: false, reason: "missing" });
    expect(
      performEdit(studio, {
        type: "move",
        laneId: "no-such-lane",
        nodeId: step.id,
        x: 1,
        y: 1,
      }),
    ).to.deep.equal({ ok: false, reason: "missing" });
    expect(
      performEdit("not json", {
        type: "rename",
        laneId: lane.id,
        nodeId: step.id,
        name: "x",
      }),
    ).to.deep.equal({ ok: false, reason: "missing" });
  });

  it("says why a connection is refused", () => {
    const [a] = lanesOf(chain)[0].nodes;
    expect(
      performEdit(chain, {
        type: "connect",
        laneId: lanesOf(chain)[0].id,
        source: a.id,
        target: a.id,
      }),
    ).to.deep.equal({ ok: false, reason: "sameStep" });
  });
});
