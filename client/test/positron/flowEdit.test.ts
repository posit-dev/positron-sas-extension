// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import {
  EditResult,
  addProgramNode,
  connectNodes,
  deleteNodes,
  disconnectEdge,
  moveNode,
  removeItems,
  renameNode,
  replacement,
  setProgramCode,
} from "../../src/flows/edit";
import {
  FlowLane,
  FlowNode,
  ParsedFlow,
  parseFlow,
} from "../../src/flows/model";

// The tests run from client/test (ts-node) and from client/out/test (compiled).
const fixtures = [
  join(__dirname, "..", "..", "testFixture"),
  join(__dirname, "..", "..", "..", "testFixture"),
].find((folder) => existsSync(folder));
const fixture = (name: string) => readFileSync(join(fixtures, name), "utf8");

const studio = fixture("studio_flow.flw");
const chain = fixture("test_multi_node.flw");

function parsed(text: string): ParsedFlow {
  const result = parseFlow(text);
  if (result.ok === false) {
    throw new Error(result.error);
  }
  return result.flow;
}

const node = (lane: FlowLane, id: string): FlowNode =>
  lane.nodes.find((n) => n.id === id);

/** The JSON of `text` with the value at `path` replaced, for "only this changed". */
function without(text: string, path: (string | number)[]): unknown {
  const root = JSON.parse(text);
  let at = root;
  for (const part of path.slice(0, -1)) {
    at = at[part];
  }
  delete at[path[path.length - 1]];
  return root;
}

const done = (result: EditResult) => {
  if (result.ok === false) {
    throw new Error(`The edit failed: ${result.reason}`);
  }
  return result;
};

const ok = (result: EditResult): string => done(result).text;
const idOf = (result: EditResult): string => done(result).id;

describe("flow edits", () => {
  describe("a flow SAS Studio wrote (one line)", () => {
    const lane = parsed(studio).lanes[0];
    const step = node(lane, "id-1670433998181-43284");

    it("moves a step by changing one value and nothing else", () => {
      const out = moveNode(studio, step, 300, 90.5);
      expect(out).to.not.equal(studio);
      expect(out).to.not.contain("\n");
      expect(out.length - studio.length).to.be.lessThan(8);
      const location = [...step.path, "properties", "UI_PROP_LOCATION"];
      expect(JSON.parse(out).nodes[parsed(out).lanes[0].id] ?? true).to.be.ok;
      expect(without(out, location)).to.deep.equal(without(studio, location));
      expect(parsed(out).lanes[0].nodes[0]).to.include({ x: 300, y: 90.5 });
    });

    it("leaves every byte before and after the changed value alone", () => {
      const out = moveNode(studio, step, 1, 2);
      const change = replacement(studio, out);
      expect(studio.slice(0, change.offset)).to.equal(
        out.slice(0, change.offset),
      );
      expect(studio.slice(change.offset + change.length)).to.equal(
        out.slice(change.offset + change.content.length),
      );
      expect(change.length).to.be.lessThan(30);
    });

    it("renames a step", () => {
      const out = renameNode(studio, step, 'Load "data" é');
      expect(parsed(out).lanes[0].nodes[0].name).to.equal('Load "data" é');
      expect(without(out, [...step.path, "name"])).to.deep.equal(
        without(studio, [...step.path, "name"]),
      );
    });

    it("changes a program step's code, with newlines, quotes and accents", () => {
      const code = 'data a;\n  x = "é\\n";\nrun;\n';
      const out = setProgramCode(studio, step, code);
      expect(parsed(out).lanes[0].nodes[0].code).to.equal(code);
      expect(out).to.not.contain("\n  x");
    });

    it("does not change the code of a step that has none", () => {
      const query = node(lane, "id-1670434667897-45356");
      expect(setProgramCode(studio, query, "x")).to.equal(undefined);
    });

    it("moves and renames a built-in step without touching its settings", () => {
      const query = node(lane, "id-1670434667897-45356");
      const out = renameNode(moveNode(studio, query, 5, 6), query, "Renamed");
      expect(valueOf(out, [...query.path, "arguments"])).to.deep.equal(
        valueOf(studio, [...query.path, "arguments"]),
      );
      expect(valueOf(out, [...query.path, "name"])).to.equal("Renamed");
    });
  });

  describe("a flow the notebook converter wrote", () => {
    const lane = parsed(chain).lanes[0];

    it("moves a step with separate x and y", () => {
      const out = moveNode(chain, lane.nodes[1], 410, 120);
      expect(parsed(out).lanes[0].nodes[1]).to.include({ x: 410, y: 120 });
      expect(parsed(out).lanes[0].nodes[0].x).to.equal(lane.nodes[0].x);
    });
  });

  describe("replacement", () => {
    it("is the smallest single change, or nothing", () => {
      expect(replacement("abc", "abc")).to.equal(undefined);
      expect(replacement("abcdef", "abXef")).to.deep.equal({
        offset: 2,
        length: 2,
        content: "X",
      });
      expect(replacement("ab", "abcd")).to.deep.equal({
        offset: 2,
        length: 0,
        content: "cd",
      });
    });
  });

  describe("program steps", () => {
    it("adds a step that the viewer reads, keeping a one-line file on one line", () => {
      const lane = parsed(chain).lanes[0];
      const result = addProgramNode(chain, lane, "python", { x: 600, y: 75 });
      const out = ok(result);
      expect(out).to.not.contain("\n");
      const added = parsed(out).lanes[0].nodes.find(
        (n) => n.id === idOf(result),
      );
      expect(added).to.include({ kind: "python", x: 600, y: 75 });
      expect(added.code).to.contain("Python");
      expect(parsed(out).lanes[0].nodes).to.have.length(4);
      // The nodes that were there are as they were.
      for (const old of lane.nodes) {
        expect(
          JSON.stringify(valueOf(out, node(parsed(out).lanes[0], old.id).path)),
        ).to.equal(JSON.stringify(valueOf(chain, old.path)));
      }
    });

    it("adds a step in the Studio file's own position style, in a swimlane", () => {
      const lane = parsed(studio).lanes[1];
      const result = addProgramNode(studio, lane, "sas", { x: 10.5, y: 20 });
      const added = parsed(ok(result)).lanes[1].nodes.find(
        (n) => n.id === idOf(result),
      );
      expect(added.locationStyle).to.equal("location");
      expect(added).to.include({ kind: "sas", x: 10.5, y: 20 });
      expect(parsed(ok(result)).lanes[0].nodes).to.have.length(6);
    });

    it("adds a step to an indented file, laid out like its neighbours", () => {
      const pretty = JSON.stringify(JSON.parse(chain), null, 2);
      const lane = parsed(pretty).lanes[0];
      const out = ok(addProgramNode(pretty, lane, "sas", { x: 1, y: 2 }));
      expect(parsed(out).lanes[0].nodes).to.have.length(4);
      // Every line the edit added is indented; nothing else moved.
      expect(JSON.stringify(JSON.parse(out).nodes).length).to.be.greaterThan(
        10,
      );
      const change = replacement(pretty, out);
      expect(pretty.slice(change.offset + change.length)).to.equal(
        out.slice(out.length - (pretty.length - change.offset - change.length)),
      );
      expect(out).to.match(/\n {4}"[0-9a-f-]{36}": \{\n {6}"nodeType": "step"/);
    });

    it("connects two program steps and writes what the converter writes", () => {
      const lane = parsed(chain).lanes[0];
      const c = lane.nodes[2];
      // The chain is a -> b -> c: add a step d, and connect c to it.
      const added = addProgramNode(chain, lane, "sas", { x: 450, y: 75 });
      const withD = ok(added);
      const laneD = parsed(withD).lanes[0];
      const out = ok(connectNodes(withD, laneD, c.id, idOf(added)));
      const edges = parsed(out).lanes[0].edges;
      expect(edges).to.have.length(3);
      expect(edges[2]).to.deep.include({ source: c.id, target: idOf(added) });
      expect(edges[2].sourcePort).to.deep.equal({
        name: "outTables",
        index: 0,
      });
      expect(edges[2].targetPort).to.deep.equal({
        name: "inTables",
        index: 0,
      });
      expect(out).to.not.contain("\n");
    });

    it("refuses connections that would be wrong", () => {
      const lane = parsed(chain).lanes[0];
      const [a, b, c] = lane.nodes;
      const reason = (s: string, t: string) => {
        const result = connectNodes(chain, lane, s, t);
        return result.ok === false ? result.reason : "ok";
      };
      expect(reason(a.id, a.id)).to.equal("sameStep");
      expect(reason(a.id, b.id)).to.equal("exists");
      expect(reason(a.id, c.id)).to.equal("inputInUse");
      expect(reason(c.id, b.id)).to.equal("inputInUse");
      expect(reason(c.id, a.id)).to.equal("cycle");
      expect(reason(a.id, "nowhere")).to.equal("missing");
    });

    it("fills in the ports a step from SAS Studio lacks", () => {
      const lane = parsed(chain).lanes[0];
      // Take the port variables and labels off the last step, as a step made
      // elsewhere may lack them, then connect to it from a new step.
      const added = addProgramNode(chain, lane, "sas", { x: 0, y: 0 });
      const withD = ok(added);
      const laneD = parsed(withD).lanes[0];
      const d = node(laneD, idOf(added));
      const bare = JSON.parse(withD);
      let at = bare;
      for (const part of d.path) {
        at = at[part];
      }
      at.arguments.codeOptions.variables = [];
      for (const key of Object.keys(at.properties)) {
        if (key.startsWith("UI_PROP_PORT")) {
          delete at.properties[key];
        }
      }
      const out = ok(
        connectNodes(
          JSON.stringify(bare),
          laneD,
          lane.nodes[2].id,
          idOf(added),
        ),
      );
      const stepD = valueOf(out, d.path);
      expect(stepD).to.have.nested.property(
        "arguments.codeOptions.variables[0].name",
        "_input1",
      );
      expect(stepD).to.have.nested.property(
        "properties.UI_PROP_PORT_LABEL|inTables|0",
        "Input table 1",
      );
    });

    it("refuses to connect a step that is not a program step", () => {
      const lane = parsed(studio).lanes[0];
      const program = node(lane, "id-1670433998181-43284");
      const table = node(lane, "id-1670434012296-43579");
      const result = connectNodes(studio, lane, program.id, table.id);
      expect(result).to.deep.equal({ ok: false, reason: "notProgram" });
    });

    it("disconnects", () => {
      const lane = parsed(chain).lanes[0];
      const out = ok(disconnectEdge(chain, lane, 0));
      const edges = parsed(out).lanes[0].edges;
      expect(edges).to.have.length(1);
      expect(edges[0].source).to.equal(lane.nodes[1].id);
    });

    it("deletes a program step and its connections, and nothing else", () => {
      const lane = parsed(chain).lanes[0];
      const middle = lane.nodes[1];
      const out = ok(deleteNodes(chain, lane, [middle.id]));
      const after = parsed(out).lanes[0];
      expect(after.nodes.map((n) => n.id)).to.deep.equal([
        lane.nodes[0].id,
        lane.nodes[2].id,
      ]);
      expect(after.edges).to.have.length(0);
      expect(JSON.stringify(valueOf(out, after.nodes[0].path))).to.equal(
        JSON.stringify(valueOf(chain, lane.nodes[0].path)),
      );
    });

    it("deletes the last of several items of a one-line file cleanly", () => {
      // A step added to the end of a Studio flow and connected, then deleted:
      // the connection and the step are the last of their arrays, and the
      // file is one line, which is where a removal can leave a character.
      const lane = parsed(studio).lanes[0];
      const first = done(
        addProgramNode(studio, lane, "sas", { x: 745, y: 150 }),
      );
      const second = done(
        addProgramNode(first.text, parsed(first.text).lanes[0], "sas", {
          x: 875,
          y: 150,
        }),
      );
      const joined = ok(
        connectNodes(
          second.text,
          parsed(second.text).lanes[0],
          first.id,
          second.id,
        ),
      );
      const afterJoin = parsed(joined).lanes[0];
      expect(afterJoin.edges).to.have.length(lane.edges.length + 1);
      const out = ok(deleteNodes(joined, afterJoin, [second.id]));
      const after = parsed(out).lanes[0];
      expect(after.edges).to.have.length(lane.edges.length);
      expect(after.nodes).to.have.length(lane.nodes.length + 1);
      expect(() => JSON.parse(out)).to.not.throw();
    });

    it("gives back the original bytes when an added step is deleted again", () => {
      for (const text of [studio, chain]) {
        const lane = parsed(text).lanes[0];
        const added = done(
          addProgramNode(text, lane, "python", { x: 5, y: 5 }),
        );
        const out = ok(
          deleteNodes(added.text, parsed(added.text).lanes[0], [added.id]),
        );
        expect(out).to.equal(text);
      }
    });

    it("deletes a connection and a step in one change", () => {
      const lane = parsed(chain).lanes[0];
      const out = ok(removeItems(chain, lane, [lane.nodes[2].id], [0]));
      const after = parsed(out).lanes[0];
      expect(after.nodes).to.have.length(2);
      expect(after.edges).to.have.length(0);
    });

    it("refuses to delete a step that is not a program step", () => {
      const lane = parsed(studio).lanes[0];
      const result = deleteNodes(studio, lane, ["id-1670434667897-45356"]);
      expect(result).to.deep.equal({ ok: false, reason: "notProgram" });
    });
  });
});

function valueOf(text: string, path: (string | number)[]): unknown {
  let at = JSON.parse(text);
  for (const part of path) {
    at = at[part];
  }
  return at;
}
