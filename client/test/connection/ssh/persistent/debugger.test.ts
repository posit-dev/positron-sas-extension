// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The DATA step debugger in a persistent SSH session, end to end against a
// fake SAS that behaves like the line-mode debugger reading from stdin.
import { expect } from "chai";
import { execFileSync } from "child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as sinon from "sinon";

import { parseDebuggerLog } from "../../../../src/components/debugger/logParser";
import type { LogLine } from "../../../../src/connection";
import { DEBUGGER_OPTIONS_STATEMENT } from "../../../../src/connection/rest/session";
import { SSHSession } from "../../../../src/connection/ssh";
import { assertThrowsAsync } from "../../../utils";
import { LocalSsh, fakeDebugSas } from "./localClient";

const CODE = "data _null_;\n  a = 1;\n  b = a + 2;\nrun;";

describe("persistent ssh session: DATA step debugger", function () {
  this.timeout(30_000);
  if (process.platform === "win32") {
    return;
  }

  let sandbox: sinon.SinonSandbox;
  let home: string;
  let ssh: LocalSsh;
  let session: SSHSession;

  const sessionsDir = () => join(home, ".positron-sas", "sessions");

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    home = mkdtempSync(join(tmpdir(), "positron-sas-home-"));
    ssh = new LocalSsh(sandbox, home);
    session = new SSHSession({
      host: "host",
      username: "user",
      port: 22,
      saspath: fakeDebugSas,
      persistent: true,
      persistentIdleTimeout: 0,
      profileName: "Test",
    });
    session.onExecutionLogFn = () => undefined;
    session.onSessionLogFn = () => undefined;
    await session.setup(true);
  });

  afterEach(async () => {
    await Promise.resolve(session.close()).catch(() => undefined);
    if (existsSync(sessionsDir())) {
      for (const id of readdirSync(sessionsDir())) {
        try {
          execFileSync(
            "sh",
            [
              "-c",
              `kill $(cat "${join(sessionsDir(), id, "sas.pid")}") 2>/dev/null; true`,
            ],
            { stdio: "ignore" },
          );
        } catch {
          // already gone
        }
      }
    }
    sandbox.restore();
    rmSync(home, { recursive: true, force: true });
  });

  const lines = (log: LogLine[]) => log.map((l) => l.line);

  it("stops at the first statement and reads the variables", async () => {
    const log: LogLine[] = [];

    await session.executeDebuggerCode(CODE, (l) => log.push(...l));

    const transcript = parseDebuggerLog(log, DEBUGGER_OPTIONS_STATEMENT);
    expect(transcript.firstCodeLogLine).to.equal(1);
    expect(transcript.stops).to.have.length(1);
    expect(transcript.stops[0]).to.include({
      logLine: 3,
      sourceText: "a = 1;",
    });
    expect([...transcript.variables.keys()]).to.deep.equal(["a", "_N_"]);
    expect(Object.fromEntries(transcript.stops[0].values)).to.deep.equal({
      a: "1",
      _N_: "1",
    });
    expect(lines(log).some((l) => l.includes("submit-end"))).to.be.false;
  });

  it("steps, sets a breakpoint and runs to the end", async () => {
    await session.executeDebuggerCode(CODE, () => undefined);

    const step: LogLine[] = [];
    await session.executeDebuggerCommand("step;", true, (l) => step.push(...l));
    const [stop] = parseDebuggerLog(step, DEBUGGER_OPTIONS_STATEMENT).stops;
    expect(stop).to.include({ logLine: 4, sourceText: "b = a + 2;" });
    expect(Object.fromEntries(stop.values)).to.include({ a: "2" });

    const brk: LogLine[] = [];
    await session.executeDebuggerCommand("break 4;", false, (l) =>
      brk.push(...l),
    );
    expect(lines(brk)).to.include("Breakpoint 1 set at line 4");

    const end: LogLine[] = [];
    await session.executeDebuggerCommand("go;", true, (l) => end.push(...l));
    expect(lines(end)).to.include(
      "The DATA STEP program has completed execution",
    );
    expect(
      parseDebuggerLog(end, DEBUGGER_OPTIONS_STATEMENT).stops,
    ).to.deep.equal([]);
  });

  it("switches the debugger option off when it quits", async () => {
    await session.executeDebuggerCode(CODE, () => undefined);
    const log: LogLine[] = [];

    await session.executeDebuggerCommand("quit;", false, (l) => log.push(...l));

    expect(lines(log)).to.include("NOTE: dsoptions=nodebug");
  });

  it("goes on after the connection drops while paused", async () => {
    await session.executeDebuggerCode(CODE, () => undefined);

    ssh.drop();
    const log: LogLine[] = [];
    await session.executeDebuggerCommand("step;", true, (l) => log.push(...l));

    const [stop] = parseDebuggerLog(log, DEBUGGER_OPTIONS_STATEMENT).stops;
    expect(stop.logLine).to.equal(4);
  });

  it("refuses a command after the session was closed", async () => {
    await session.executeDebuggerCode(CODE, () => undefined);
    await session.close();

    await assertThrowsAsync(
      async () =>
        await session.executeDebuggerCommand("step;", true, () => undefined),
    );
  });
});
