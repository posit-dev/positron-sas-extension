// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import * as sinon from "sinon";

import { parseStepQuery } from "../../src/flows/stepSource";

// The tests run from client/test (ts-node) and from client/out/test (compiled).
const fixtures = [
  join(__dirname, "..", "..", "testFixture"),
  join(__dirname, "..", "..", "..", "testFixture"),
].find((folder) => existsSync(folder));
const studio = readFileSync(join(fixtures, "studio_flow.flw"), "utf8");

const PROGRAM = "id-1670433998181-43284";
const QUERY = "id-1670434667897-45356";
const TABLE = "id-1670434012296-43579";

const generated = `/*===========================================================================*
* Node name:        Add State Population
* Node ID:          ${QUERY}
*----------------------------------------------------------------------------*/

/* region: Generated step setup */
%_flw_action_start(${QUERY});
/* endregion */

proc sql; select 1 from work.a; quit;

/* region: Generated step cleanup for Add State Population */
%_flw_action_end(${QUERY}, , , );
/* endregion */
`;

/** A Uri with the parts the provider uses, and a round trip through text. */
class FakeUri {
  constructor(
    readonly scheme: string,
    readonly path: string,
    readonly query: string,
  ) {}
  static from(parts: { scheme: string; path: string; query?: string }) {
    return new FakeUri(parts.scheme, parts.path, parts.query ?? "");
  }
  static parse(text: string) {
    const match = /^([a-z][a-z0-9+.-]*):([^?#]*)(?:\?([^#]*))?/i.exec(text);
    return new FakeUri(match[1], match[2], match[3] ?? "");
  }
  toString() {
    return `${this.scheme}:${this.path}${this.query ? `?${this.query}` : ""}`;
  }
}

// These files also run inside a real VS Code (test-client), where `vscode` is
// the real module and there is nothing to add to: the suite is for the mocked
// run (test-positron) only.
const mock = require.cache.__vscode_mock__?.exports;

(mock ? describe : describe.skip)("StepDocuments", () => {
  // The shared vscode mock has only what most tests need; this test adds what
  // the provider uses, and takes it away again.
  const added = ["Uri", "l10n", "workspace", "commands"];
  const flow = FakeUri.parse("file:/home/me/Prepare.flw");
  let changeListeners: ((event: unknown) => void)[];
  let executeCommand: sinon.SinonStub;
  let documents: {
    provideTextDocumentContent(uri: unknown): Promise<string>;
    uriFor(flow: unknown, nodeId: string): Promise<FakeUri | undefined>;
    onDidChange(listener: (uri: FakeUri) => void): unknown;
    dispose(): void;
  };
  let textDocuments: { uri: FakeUri; getText(): string }[];

  beforeEach(() => {
    changeListeners = [];
    textDocuments = [{ uri: flow, getText: () => studio }];
    executeCommand = sinon.stub().resolves(generated);
    Object.assign(mock, {
      Uri: FakeUri,
      l10n: { t: (text: string) => text },
      commands: { executeCommand },
      workspace: {
        get textDocuments() {
          return textDocuments;
        },
        registerTextDocumentContentProvider: () => ({ dispose() {} }),
        onDidChangeTextDocument: (listener: (event: unknown) => void) => {
          changeListeners.push(listener);
          return { dispose() {} };
        },
        onDidCloseTextDocument: () => ({ dispose() {} }),
        fs: { readFile: () => Promise.reject(new Error("not found")) },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { StepDocuments } = require("../../src/flows/stepDocuments");
    documents = new StepDocuments();
  });

  afterEach(() => {
    documents.dispose();
    added.forEach((name) => delete mock[name]);
  });

  it("names a step's document after the step and points it at the flow", async () => {
    const uri = await documents.uriFor(flow, QUERY);
    expect(uri.scheme).to.equal("sasFlowStep");
    expect(uri.path).to.equal(
      "/Add State Population (generated, read-only).sas",
    );
    expect(parseStepQuery(uri.query)).to.deep.equal({
      flowUri: flow.toString(),
      nodeId: QUERY,
    });
  });

  it("has no document for a table or an unknown step", async () => {
    expect(await documents.uriFor(flow, TABLE)).to.equal(undefined);
    expect(await documents.uriFor(flow, "no-such-node")).to.equal(undefined);
  });

  it("shows a program step's own code without asking the server", async () => {
    const uri = await documents.uriFor(flow, PROGRAM);
    expect(uri.path).to.not.contain("generated");
    const text = await documents.provideTextDocumentContent(uri);
    expect(text).to.contain("program code");
    expect(text).to.not.contain("Read-only");
    expect(executeCommand.called).to.equal(false);
  });

  it("shows a built-in step's part of the generated code, quietly requested", async () => {
    const uri = await documents.uriFor(flow, QUERY);
    const text = await documents.provideTextDocumentContent(uri);
    expect(text).to.contain("proc sql");
    expect(text).to.not.contain("_flw_action");
    expect(text).to.match(/^\/\* Generated by SAS Studio .*Read-only/);
    expect(executeCommand.firstCall.args).to.deep.equal([
      "SAS.flow.generatedCode",
      flow,
      true,
    ]);
  });

  it("generates once for as long as the flow's text is the same", async () => {
    const uri = await documents.uriFor(flow, QUERY);
    await documents.provideTextDocumentContent(uri);
    await documents.provideTextDocumentContent(uri);
    expect(executeCommand.callCount).to.equal(1);
    textDocuments[0] = { uri: flow, getText: () => studio + " " };
    await documents.provideTextDocumentContent(uri);
    expect(executeCommand.callCount).to.equal(2);
  });

  it("says a connection is needed, and asks again later, without one", async () => {
    executeCommand.resolves(undefined);
    const uri = await documents.uriFor(flow, QUERY);
    expect(await documents.provideTextDocumentContent(uri)).to.contain(
      "Connect to SAS Viya",
    );
    await documents.provideTextDocumentContent(uri);
    expect(executeCommand.callCount).to.equal(2);
  });

  it("says so when the generated code has nothing for the step", async () => {
    executeCommand.resolves("/* nothing for this node */\n");
    const uri = await documents.uriFor(flow, QUERY);
    expect(await documents.provideTextDocumentContent(uri)).to.contain(
      "has nothing for this step",
    );
  });

  it("follows the flow when it changes", async () => {
    const uri = await documents.uriFor(flow, QUERY);
    textDocuments.push({ uri, getText: () => "" });
    const changed: string[] = [];
    documents.onDidChange((u) => changed.push(u.toString()));
    changeListeners.forEach((l) =>
      l({ document: { uri: flow }, contentChanges: [{}] }),
    );
    expect(changed).to.deep.equal([uri.toString()]);
  });
});
