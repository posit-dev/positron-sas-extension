// Copyright © 2026, Posit Software, PBC.
// SPDX-License-Identifier: Apache-2.0
import { Disposable, commands, extensions, window, workspace } from "vscode";
import type { BaseLanguageClient } from "vscode-languageclient";

import type { DebugProtocol } from "@vscode/debugprotocol";

import { expect } from "chai";
import * as sinon from "sinon";

import { profileConfig } from "../../../src/commands/profile";
import {
  DEBUG_DOCUMENT_SCHEME,
  debugDocumentProvider,
} from "../../../src/components/debugger/DebugDocumentProvider";
import {
  SasDebugSession,
  SasLaunchRequestArguments,
} from "../../../src/components/debugger/SasDebugSession";
import * as connection from "../../../src/connection";
import { Session } from "../../../src/connection/session";
import { useRunStore } from "../../../src/store";

// Covers the fork's hardening of the upstream debugger: the server-side
// debugger is always quit, the session ends when the DATA step finishes, and
// breakpoints that cannot be applied are reported as unverified.

function request(command: string): DebugProtocol.Response {
  return {
    seq: 0,
    type: "response",
    request_seq: 1,
    command,
    success: true,
  };
}

class TestDebugSession extends SasDebugSession {
  async launch(args: SasLaunchRequestArguments) {
    this.configurationDoneRequest({
      ...request("configurationDone"),
    });
    const response: DebugProtocol.LaunchResponse = request("launch");
    await this.launchRequest(response, {
      position: { line: 0, character: 0 },
      ...args,
    });
    return response;
  }

  async step() {
    const response = { ...request("next"), body: {} };
    await this.nextRequest(response);
    return response;
  }

  async setBreakpoints(lines: number[], path?: string) {
    const response: DebugProtocol.SetBreakpointsResponse = {
      ...request("setBreakpoints"),
      body: { breakpoints: [] },
    };
    await this.setBreakPointsRequest(response, {
      source: path ? { path } : {},
      breakpoints: lines.map((line) => ({ line })),
    });
    return response;
  }

  async disconnect() {
    const response: DebugProtocol.DisconnectResponse = request("disconnect");
    await this.disconnectRequest(response);
  }
}

function createLanguageClient(): BaseLanguageClient {
  const client = {
    isRunning: () => true,
    sendRequest: async (
      _method: string,
      params: { textDocument: { uri: string } },
    ) => {
      const document = workspace.textDocuments.find(
        (open) => open.uri.toString() === params.textDocument.uri,
      );
      const end = document.lineAt(document.lineCount - 1).range.end;
      return {
        type: 0,
        startLine: 0,
        startCol: 0,
        endLine: end.line,
        endCol: end.character,
      };
    },
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return client as unknown as BaseLanguageClient;
}

class TestSession extends Session {
  executeDebuggerCode = sinon.stub().resolves("debug-job");
  executeDebuggerCommand = sinon.stub().resolves("step-job");
  protected async establishConnection() {}
  protected async _run() {
    return {};
  }
  protected _close() {}
  sessionId() {
    return "test-session";
  }
}

const program = ["data _null_;", "  a = 1 + 2;", "run;"].join("\n");

const stoppedLog = (): connection.LogLine[] =>
  [
    "1    options dsoptions=ldebug notes source;",
    "2    data _null_;",
    "3      a = 1 + 2;",
    "4    run;",
    "Stopped at line 3 column 3",
    "3      a = 1 + 2;",
    "DEBUG> describe _all_;",
    "Name = a, Type = NUM, Length = 8",
    "DEBUG> examine _all_;",
    "a = .",
  ].map((line) => ({ type: "normal", line }));

describe("DATA step debugger lifecycle", () => {
  let adapter: TestDebugSession;
  let session: TestSession;
  let events: sinon.SinonStub;
  let debugDocuments: Disposable;

  before(async () => {
    await extensions.getExtension("SAS.sas-lsp")?.activate();
    debugDocuments = workspace.registerTextDocumentContentProvider(
      DEBUG_DOCUMENT_SCHEME,
      debugDocumentProvider,
    );
  });

  after(() => debugDocuments.dispose());

  beforeEach(() => {
    adapter = new TestDebugSession(createLanguageClient());
    sinon.stub(adapter, "sendResponse");
    events = sinon.stub(adapter, "sendEvent");
    session = new TestSession();
    sinon.stub(session, "setup").resolves();
    sinon.stub(connection, "getSession").returns(session);
    sinon.stub(profileConfig, "getActiveProfile").returns("test");
    useRunStore.getState().setIsExecutingCode(false);
  });

  afterEach(async () => {
    adapter.dispose();
    sinon.restore();
    useRunStore.getState().setIsExecutingCode(false);
    await commands.executeCommand("setContext", "SAS.running", false);
  });

  const launch = async (log: connection.LogLine[]) => {
    const document = await workspace.openTextDocument({
      language: "sas",
      content: program,
    });
    session.executeDebuggerCode.callsFake(
      async (_code: string, onLog: connection.OnLogFn) => {
        onLog(log);
        return "debug-job";
      },
    );
    await adapter.launch({ program: document.uri.toString() });
    return window.activeTextEditor.document;
  };

  const quitCalls = () =>
    session.executeDebuggerCommand.args.filter(
      ([command]) => command === "quit;",
    );

  it("quits the debugger and terminates when the DATA step finishes", async () => {
    await launch(stoppedLog());
    events.resetHistory();
    session.executeDebuggerCommand.callsFake(
      async (_command: string, _check: boolean, onLog: connection.OnLogFn) => {
        onLog([
          {
            type: "warning",
            line: "The DATA STEP program has completed execution",
          },
        ]);
        return "step-job";
      },
    );

    await adapter.step();

    expect(quitCalls()).to.have.length(1);
    sinon.assert.calledWithMatch(events, { event: "terminated" });
    sinon.assert.neverCalledWithMatch(events, { event: "stopped" });
  });

  it("quits and terminates when the first submission never stops", async () => {
    await launch([{ type: "normal", line: "NOTE: done" }]);

    expect(quitCalls()).to.have.length(1);
    sinon.assert.calledWithMatch(events, { event: "terminated" });
  });

  it("quits a paused debugger on disconnect, once", async () => {
    await launch(stoppedLog());
    expect(quitCalls()).to.have.length(0);

    await adapter.disconnect();
    await adapter.disconnect();

    expect(quitCalls()).to.have.length(1);
    sinon.assert.calledWith(
      session.executeDebuggerCommand,
      "quit;",
      false,
      sinon.match.func,
    );
  });

  it("does not submit quit when no debugger was started", async () => {
    await adapter.disconnect();

    sinon.assert.notCalled(session.executeDebuggerCommand);
  });

  it("does not fail disconnect when quit fails", async () => {
    await launch(stoppedLog());
    session.executeDebuggerCommand.rejects(new Error("session is gone"));

    await adapter.disconnect();

    expect(quitCalls()).to.have.length(1);
  });

  it("reports breakpoints set before the debugger paused as unverified", async () => {
    const response = await adapter.setBreakpoints([3]);

    expect(response.success).to.equal(true);
    expect(response.body.breakpoints).to.have.length(1);
    expect(response.body.breakpoints[0]).to.include({
      verified: false,
      line: 3,
    });
    sinon.assert.notCalled(session.executeDebuggerCommand);
  });

  it("reports breakpoints in other files as unverified without a command", async () => {
    await launch(stoppedLog());
    session.executeDebuggerCommand.resetHistory();

    const response = await adapter.setBreakpoints([3], "/some/other/file.sas");

    expect(response.success).to.equal(true);
    expect(response.body.breakpoints[0]).to.include({ verified: false });
    sinon.assert.notCalled(session.executeDebuggerCommand);
  });
});
