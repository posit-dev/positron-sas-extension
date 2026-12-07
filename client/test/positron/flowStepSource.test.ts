// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import type { FlowNode } from "../../src/flows/model";
import {
  parseStepQuery,
  programLanguage,
  stepFileName,
  stepQuery,
  stepSource,
} from "../../src/flows/stepSource";

// The tests run from client/test (ts-node) and from client/out/test (compiled).
const fixtures = [
  join(__dirname, "..", "..", "testFixture"),
  join(__dirname, "..", "..", "..", "testFixture"),
].find((folder) => existsSync(folder));
const studio = readFileSync(join(fixtures, "studio_flow.flw"), "utf8");

describe("stepSource", () => {
  it("opens a program step as its own code", () => {
    const source = stepSource(studio, "id-1670433998181-43284");
    expect(source.type).to.equal("program");
    if (source.type === "program") {
      expect(source.code).to.contain("program code");
      expect(source.node.name).to.equal("Import HOMEEQUITY.sas");
    }
  });

  it("opens a built-in step as generated code", () => {
    const source = stepSource(studio, "id-1670434667897-45356");
    expect(source.type).to.equal("generated");
    expect(source.node?.stepLabel).to.equal("Query");
  });

  it("has nothing for a table, an unknown node or a broken flow", () => {
    expect(stepSource(studio, "id-1670434012296-43579").type).to.equal("none");
    expect(stepSource(studio, "no-such-node").type).to.equal("none");
    expect(stepSource("{ not json", "x").type).to.equal("none");
  });
});

describe("programLanguage", () => {
  const python: FlowNode = {
    id: "a",
    path: ["nodes", "a"],
    locationStyle: "location",
    kind: "python",
    name: "p",
    x: 0,
    y: 0,
  };
  const sas: FlowNode = {
    id: "b",
    path: ["nodes", "b"],
    locationStyle: "location",
    kind: "sas",
    name: "s",
    x: 0,
    y: 0,
  };

  it("is SAS for SAS steps and for anything that is not the Python step", () => {
    expect(programLanguage(sas, "import os")).to.equal("sas");
  });

  it("tells Python from R in the shared Python/R step", () => {
    expect(
      programLanguage(python, "import pandas as pd\ndf = pd.read_csv('a')"),
    ).to.equal("python");
    expect(programLanguage(python, "library(dplyr)\nx <- 1")).to.equal("r");
    expect(programLanguage(python, "print('hi')")).to.equal("python");
  });
});

describe("stepFileName", () => {
  it("names the file after the step, with the language's extension", () => {
    expect(stepFileName("Add State Population", "sas")).to.equal(
      "Add State Population.sas",
    );
    expect(stepFileName("Import_CUSTOMERS.py", "python")).to.equal(
      "Import_CUSTOMERS.py",
    );
    expect(stepFileName("a/b:c", "r")).to.equal("a b c.R");
    expect(stepFileName("  ", "sas")).to.equal("step.sas");
  });
});

describe("step document queries", () => {
  it("round-trips a flow URI and a node id", () => {
    const flow = "sascontent:/files/files/a b?x=1&y=2#z";
    expect(parseStepQuery(stepQuery(flow, "id-1&2"))).to.deep.equal({
      flowUri: flow,
      nodeId: "id-1&2",
    });
  });

  it("is undefined when a part is missing", () => {
    expect(parseStepQuery("")).to.equal(undefined);
    expect(parseStepQuery("flow=x")).to.equal(undefined);
  });
});
