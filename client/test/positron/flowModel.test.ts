// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { ParsedFlow, parseFlow } from "../../src/flows/model";

// The tests run from client/test (ts-node) and from client/out/test (compiled).
const fixtures = [
  join(__dirname, "..", "..", "testFixture"),
  join(__dirname, "..", "..", "..", "testFixture"),
].find((folder) => existsSync(folder));

const fixture = (name: string) => readFileSync(join(fixtures, name), "utf8");

function parsed(text: string): ParsedFlow {
  const result = parseFlow(text);
  if (result.ok === false) {
    throw new Error(result.error);
  }
  return result.flow;
}

describe("parseFlow", () => {
  describe("a flow written by SAS Studio (version 4, one line)", () => {
    const flow = parsed(fixture("studio_flow.flw"));

    it("reads the swimlanes with their nodes and connections", () => {
      expect(flow.swimlanes).to.equal(true);
      expect(flow.lanes.map((l) => l.name)).to.deep.equal([
        "Prepare HOME_EQUITY Data",
        "Prepare LOAN_CUSTOMERS Data",
      ]);
      expect(flow.lanes.map((l) => l.nodes.length)).to.deep.equal([6, 12]);
      expect(flow.lanes.map((l) => l.edges.length)).to.deep.equal([5, 11]);
    });

    it("tells steps from data nodes and names the known steps", () => {
      const nodes = flow.lanes[0].nodes;
      expect(nodes.map((n) => n.kind)).to.deep.equal([
        "sas",
        "outputTable",
        "calculateColumns",
        "outputTable",
        "query",
        "table",
      ]);
      expect(nodes[0].stepLabel).to.equal("SAS Program");
      expect(nodes[4].stepLabel).to.equal("Query");
    });

    it("reads positions from UI_PROP_LOCATION", () => {
      expect(flow.lanes[0].nodes[0]).to.include({ x: 65 });
      expect(flow.lanes[0].nodes[1]).to.include({ x: 192 });
    });

    it("reads the code of program steps only", () => {
      const nodes = flow.lanes[0].nodes;
      expect(nodes[0].code).to.contain("program code");
      expect(nodes[2].code).to.equal(undefined);
    });

    it("reads sticky notes", () => {
      expect(flow.lanes[0].notes).to.have.length(1);
      expect(flow.lanes[0].notes[0]).to.include({ x: 859.5, width: 261 });
      expect(flow.lanes[0].notes[0].text).to.contain("HOMEEQUITY_FINAL");
    });

    it("only connects nodes that exist", () => {
      for (const lane of flow.lanes) {
        const ids = new Set(lane.nodes.map((n) => n.id));
        for (const edge of lane.edges) {
          expect(ids.has(edge.source), edge.source).to.equal(true);
          expect(ids.has(edge.target), edge.target).to.equal(true);
        }
      }
    });
  });

  describe("flows written by the notebook converter (version 2)", () => {
    it("reads a single node and its separate x and y", () => {
      const flow = parsed(fixture("test_single_node.flw"));
      expect(flow.swimlanes).to.equal(false);
      expect(flow.lanes).to.have.length(1);
      expect(flow.lanes[0].nodes).to.have.length(1);
      expect(flow.lanes[0].nodes[0].kind).to.equal("sas");
      expect(flow.lanes[0].nodes[0].code).to.be.a("string");
    });

    it("reads swimlanes", () => {
      const flow = parsed(fixture("test_multi_swimlane.flw"));
      expect(flow.swimlanes).to.equal(true);
      expect(flow.lanes).to.have.length(3);
      expect(flow.lanes[0].nodes[0].kind).to.equal("python");
    });

    it("lays out steps of a flat flow that have no position", () => {
      const flow = parsed(fixture("test_multi_node.flw"));
      const xs = flow.lanes[0].nodes.map((n) => n.x);
      expect(new Set(xs).size).to.equal(xs.length);
    });
  });

  describe("input it does not understand", () => {
    it("reports text that is not JSON", () => {
      const result = parseFlow("{ not json");
      expect(result.ok).to.equal(false);
    });

    it("reports JSON that is not a flow", () => {
      const result = parseFlow('{"hello": "world"}');
      expect(result.ok).to.equal(false);
    });

    it("keeps nodes of an unknown type and step", () => {
      const flow = parsed(
        JSON.stringify({
          name: "x",
          nodes: {
            a: { nodeType: "futureThing", id: "a", name: "A" },
            b: {
              nodeType: "step",
              id: "b",
              name: "B",
              stepReference: { path: "/dataFlows/steps/not-known" },
            },
          },
        }),
      );
      expect(flow.lanes[0].nodes.map((n) => n.kind)).to.deep.equal([
        "unknown",
        "unknown",
      ]);
      expect(flow.lanes[0].nodes[0].nodeType).to.equal("futureThing");
    });

    it("ignores malformed positions, connections and notes", () => {
      const flow = parsed(
        JSON.stringify({
          nodes: {
            a: {
              nodeType: "step",
              id: "a",
              name: "A",
              properties: { UI_PROP_LOCATION: "left right" },
            },
          },
          connections: [
            null,
            { sourcePort: { node: "a" }, targetPort: { node: "missing" } },
          ],
          stickyNotes: [null, { description: 5 }],
        }),
      );
      const lane = flow.lanes[0];
      expect(lane.nodes[0]).to.include({ x: 0, y: 75 });
      expect(lane.edges).to.have.length(0);
      expect(lane.notes).to.have.length(1);
    });
  });
});
