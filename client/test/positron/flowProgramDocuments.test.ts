// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { moveNode } from "../../src/flows/edit";
import { parseFlow } from "../../src/flows/model";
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

class FakeFileSystemError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
  static FileNotFound = () => new FakeFileSystemError("FileNotFound");
  static NoPermissions = () => new FakeFileSystemError("NoPermissions");
  static Unavailable = () => new FakeFileSystemError("Unavailable");
}

/** An open document of the flow, with offsets standing in for positions. */
class FakeDocument {
  version = 1;
  constructor(
    readonly uri: FakeUri,
    public text: string,
  ) {}
  getText() {
    return this.text;
  }
  positionAt(offset: number) {
    return offset;
  }
}

// These files also run inside a real VS Code (test-client), where `vscode` is
// the real module and there is nothing to add to: the suite is for the mocked
// run (test-positron) only.
const mock = require.cache.__vscode_mock__?.exports;

(mock ? describe : describe.skip)("ProgramDocuments", () => {
  const added = [
    "Uri",
    "Range",
    "WorkspaceEdit",
    "FileSystemError",
    "FileType",
    "FileChangeType",
    "workspace",
  ];
  const flow = FakeUri.parse("file:/home/me/Prepare.flw");
  let document: FakeDocument;
  let changeListeners: ((event: unknown) => void)[];
  let edits: { start: number; end: number; content: string }[];
  let applyResult: boolean;
  let files: {
    uriFor(flow: unknown, nodeId: string): Promise<FakeUri | undefined>;
    stat(uri: unknown): Promise<{ size: number; mtime: number; type: number }>;
    readFile(uri: unknown): Promise<Uint8Array>;
    writeFile(uri: unknown, content: Uint8Array): Promise<void>;
    delete(uri: unknown): void;
    onDidChangeFile(listener: (events: unknown[]) => void): unknown;
    dispose(): void;
  };

  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const bytes = (value: string) => new TextEncoder().encode(value);
  const codeIn = (flowText: string, id = PROGRAM) => {
    const parsed = parseFlow(flowText);
    return parsed.ok === true
      ? parsed.flow.lanes.flatMap((l) => l.nodes).find((n) => n.id === id)?.code
      : undefined;
  };
  /** The same change as the editor makes to the document. */
  const change = (next: string) => {
    document.text = next;
    document.version += 1;
    changeListeners.forEach((l) =>
      l({ document, contentChanges: [{ text: "x" }] }),
    );
  };

  beforeEach(() => {
    changeListeners = [];
    edits = [];
    applyResult = true;
    document = new FakeDocument(flow, studio);
    class FakeWorkspaceEdit {
      replace(_: unknown, range: { start: number; end: number }, c: string) {
        edits.push({ start: range.start, end: range.end, content: c });
      }
    }
    Object.assign(mock, {
      Uri: FakeUri,
      Range: class {
        constructor(
          readonly start: number,
          readonly end: number,
        ) {}
      },
      WorkspaceEdit: FakeWorkspaceEdit,
      FileSystemError: FakeFileSystemError,
      FileType: { File: 1 },
      FileChangeType: { Changed: 1, Deleted: 3 },
      workspace: {
        get textDocuments() {
          return [document];
        },
        registerFileSystemProvider: () => ({ dispose() {} }),
        onDidChangeTextDocument: (listener: (event: unknown) => void) => {
          changeListeners.push(listener);
          return { dispose() {} };
        },
        openTextDocument: async () => document,
        applyEdit: async () => {
          if (applyResult) {
            for (const { start, end, content } of edits) {
              document.text =
                document.text.slice(0, start) +
                content +
                document.text.slice(end);
            }
            document.version += 1;
          }
          return applyResult;
        },
        fs: { readFile: () => Promise.reject(new Error("not found")) },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ProgramDocuments } = require("../../src/flows/programDocuments");
    files = new ProgramDocuments();
  });

  afterEach(() => {
    files.dispose();
    added.forEach((name) => delete mock[name]);
  });

  it("names a program step's file after the step and points it at the flow", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    expect(uri.scheme).to.equal("sasFlowProgram");
    expect(uri.path).to.match(/^\/.+\.sas$/);
    expect(parseStepQuery(uri.query)).to.deep.equal({
      flowUri: flow.toString(),
      nodeId: PROGRAM,
    });
  });

  it("has no file for a built-in step, a table or an unknown step", async () => {
    expect(await files.uriFor(flow, QUERY)).to.equal(undefined);
    expect(await files.uriFor(flow, TABLE)).to.equal(undefined);
    expect(await files.uriFor(flow, "no-such-node")).to.equal(undefined);
  });

  it("reads the step's code, and says how big it is", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    const code = codeIn(studio);
    expect(text(await files.readFile(uri))).to.equal(code);
    const stat = await files.stat(uri);
    expect(stat.size).to.equal(bytes(code).length);
    expect(stat.type).to.equal(1);
  });

  it("writes the code back into the flow's document as one small edit", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    await files.writeFile(uri, bytes('data a;\n  x = "é";\nrun;\n'));
    expect(edits).to.have.length(1);
    // Only the code changed: the edit is a small part of the one-line flow.
    expect(edits[0].end - edits[0].start).to.be.lessThan(studio.length / 10);
    expect(codeIn(document.text)).to.equal('data a;\n  x = "é";\nrun;\n');
    // Nothing but that one value is different.
    const parsed = parseFlow(studio);
    const path =
      parsed.ok === true
        ? parsed.flow.lanes
            .flatMap((l) => l.nodes)
            .find((n) => n.id === PROGRAM).path
        : [];
    const expected = JSON.parse(studio);
    let at = expected;
    for (const part of [...path, "arguments", "codeOptions"]) {
      at = at[part];
    }
    at.code = 'data a;\n  x = "é";\nrun;\n';
    expect(JSON.parse(document.text)).to.deep.equal(expected);
    // And the file reads back as written.
    expect(text(await files.readFile(uri))).to.equal(
      'data a;\n  x = "é";\nrun;\n',
    );
  });

  it("refuses a write the editor could not apply", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    applyResult = false;
    let error: FakeFileSystemError;
    try {
      await files.writeFile(uri, bytes("run;"));
    } catch (e) {
      error = e;
    }
    expect(error?.code).to.equal("Unavailable");
  });

  it("keeps its time when the flow changes elsewhere, and moves it when the code does", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    const first = (await files.stat(uri)).mtime;
    const events: unknown[][] = [];
    files.onDidChangeFile((e) => events.push(e));
    const parsed = parseFlow(studio);
    const node = parsed.ok === true ? parsed.flow.lanes[0].nodes[0] : undefined;
    change(moveNode(studio, node, 300, 300));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await files.stat(uri)).mtime).to.equal(first);
    expect(events).to.have.length(0);

    await files.writeFile(uri, bytes("proc print; run;"));
    const written = (await files.stat(uri)).mtime;
    expect(written).to.be.greaterThan(first);
    // The editor changes the flow's text: the file's editors are told.
    change(document.text.replace("proc print; run;", "proc means; run;"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).to.have.length(1);
    expect((await files.stat(uri)).mtime).to.be.greaterThan(written);
  });

  it("says the file is gone when the step is", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    await files.stat(uri);
    const events: unknown[][] = [];
    files.onDidChangeFile((e) => events.push(e));
    change(studio.split(PROGRAM).join("id-other"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).to.have.length(1);
    let error: FakeFileSystemError;
    try {
      await files.readFile(uri);
    } catch (e) {
      error = e;
    }
    expect(error?.code).to.equal("FileNotFound");
  });

  it("is not a place to delete or rename files", async () => {
    const uri = await files.uriFor(flow, PROGRAM);
    expect(() => files.delete(uri)).to.throw();
  });
});
