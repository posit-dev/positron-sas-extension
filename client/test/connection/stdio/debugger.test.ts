// Copyright © 2026, Posit Software, PBC.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { EventEmitter } from "events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as sinon from "sinon";

import { parseDebuggerLog } from "../../../src/components/debugger/logParser";
import type { LogLine } from "../../../src/connection";
import { DEBUGGER_OPTIONS_STATEMENT } from "../../../src/connection/rest/session";
import { StdioSession, processLauncher } from "../../../src/connection/stdio";
import { LineCodes } from "../../../src/connection/stdio/types";
import { assertThrowsAsync } from "../../utils";

// What local SAS prints for the DATA step debugger when it reads the commands
// from stdin, as captured from SAS Viya 4.0 (2026-12-04): the log is on
// stdout, the prompt has no newline, and commands are not echoed.
const startOutput = [
  "1    resetline;",
  `1    ${DEBUGGER_OPTIONS_STATEMENT}`,
  "2    data _null_;",
  "3      a = 1;",
  "4      b = a + 2;",
  "5    run;",
  "Stopped at line 3 column 3",
  "  3   a = 1;",
  "DEBUG> describe _all_ hideInLog",
  "Name = a, Type = NUM, Length = 8",
  "Name = b, Type = NUM, Length = 8",
  "DEBUG> examine _all_ hideInLog",
  "a = .",
  "b = .",
  LineCodes.RunEndCode,
  "DEBUG> ",
].join("\n");

const stepOutput = [
  "Stepped to line 4 column 3",
  "  4   b = a + 2;",
  "DEBUG> examine _all_ hideInLog",
  "a = 1",
  "b = .",
  LineCodes.RunEndCode,
  "DEBUG> ",
].join("\n");

describe("stdio connection: DATA step debugger", () => {
  let fakeSasDir: string;
  let fakeSas: string;
  before(() => {
    fakeSasDir = mkdtempSync(join(tmpdir(), "stdio-debugger-test-"));
    fakeSas = join(fakeSasDir, "sas");
    writeFileSync(fakeSas, "#!/bin/sh\n");
    chmodSync(fakeSas, 0o755);
  });
  after(() => {
    rmSync(fakeSasDir, { recursive: true, force: true });
  });

  let sandbox: sinon.SinonSandbox;
  let session: StdioSession;
  let writeStub: sinon.SinonStub;
  const stdout = new EventEmitter();

  // run() settles a few promise turns after the marker; the timers are fake.
  const flush = async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
  };

  /** Everything written to SAS's stdin after setup, as one list of strings. */
  const written = (): string[] => writeStub.args.map((args) => String(args[0]));

  beforeEach(async () => {
    sandbox = sinon.createSandbox({
      useFakeTimers: { shouldClearNativeTimers: true },
    });
    stdout.removeAllListeners();
    const stderr = new EventEmitter();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stdin: any = new EventEmitter();
    writeStub = sandbox.stub();
    stdin.write = writeStub;
    stdin.end = sandbox.stub();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const child: any = new EventEmitter();
    child.stdin = stdin;
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = sandbox.stub();
    child.killed = false;
    sandbox.stub(processLauncher, "spawn").returns(child);

    session = new StdioSession({ saspath: fakeSas, sasOptions: [] });
    const setup = session.setup();
    stdout.emit("data", Buffer.from("?"));
    stderr.emit(
      "data",
      Buffer.from("WORKDIR/tmp/work WORKDIREND\nSASENC utf-8 SASENCEND\n"),
    );
    await setup;
    writeStub.resetHistory();
  });

  afterEach(() => {
    sandbox.restore();
    if (sandbox.clock) {
      sandbox.clock.restore();
    }
  });

  it("starts the debugger in the session's SAS process and reads its stop", async () => {
    const got: LogLine[] = [];

    const started = session.executeDebuggerCode(
      "data _null_;\n  a = 1;\n  b = a + 2;\nrun;",
      (lines) => got.push(...lines),
    );
    stdout.emit("data", Buffer.from(startOutput));
    await started;

    const submitted = written()[0];
    expect(submitted).to.equal(
      [
        "options notes source;",
        "resetline;",
        DEBUGGER_OPTIONS_STATEMENT,
        "data _null_;",
        "  a = 1;",
        "  b = a + 2;",
        "run;",
        "%put DEBUG> describe _all_ hideInLog;",
        "describe _all_;",
        "%put DEBUG> examine _all_ hideInLog;",
        "examine _all_;",
        "",
      ].join("\n"),
    );
    expect(written()[1]).to.equal(`%put ${LineCodes.RunEndCode};\n`);

    const transcript = parseDebuggerLog(got, DEBUGGER_OPTIONS_STATEMENT);
    expect(transcript.firstCodeLogLine).to.equal(1);
    expect(transcript.stops).to.have.length(1);
    expect(transcript.stops[0]).to.include({
      logLine: 3,
      sourceText: "a = 1;",
    });
    expect([...transcript.variables.keys()]).to.deep.equal(["a", "b"]);
    expect(Object.fromEntries(transcript.stops[0].values)).to.deep.equal({
      a: ".",
      b: ".",
    });
    expect(got.some((l) => l.line.includes(LineCodes.RunEndCode))).to.be.false;
  });

  it("steps and reads the variables from the marked examine", async () => {
    const started = session.executeDebuggerCode("data _null_; run;", () => {});
    stdout.emit("data", Buffer.from(startOutput));
    await started;
    writeStub.resetHistory();
    const got: LogLine[] = [];

    const stepped = session.executeDebuggerCommand("step;", true, (lines) =>
      got.push(...lines),
    );
    stdout.emit("data", Buffer.from(stepOutput));
    await stepped;

    expect(written()[0]).to.equal(
      "step;\n%put DEBUG> examine _all_ hideInLog;\nexamine _all_;\n",
    );
    const [stop] = parseDebuggerLog(got, DEBUGGER_OPTIONS_STATEMENT).stops;
    expect(stop.logLine).to.equal(4);
    expect(Object.fromEntries(stop.values)).to.deep.equal({ a: "1", b: "." });
  });

  it("switches the debugger option off when it quits", async () => {
    const started = session.executeDebuggerCode("data _null_; run;", () => {});
    stdout.emit("data", Buffer.from(startOutput));
    await started;
    writeStub.resetHistory();

    const quit = session.executeDebuggerCommand("quit;", false, () => {});
    stdout.emit("data", Buffer.from(`${LineCodes.RunEndCode}\n`));
    await quit;

    expect(written()[0]).to.equal("quit;\noptions dsoptions=nodebug;\n");
  });

  it("keeps the log function of the session's own runs", async () => {
    const own: LogLine[] = [];
    session.onExecutionLogFn = (lines) => own.push(...lines);

    const started = session.executeDebuggerCode("data _null_; run;", () => {});
    stdout.emit("data", Buffer.from(startOutput));
    await started;
    session.run("%put hello;");
    stdout.emit("data", Buffer.from("hello\n"));
    await flush();

    expect(own.map((l) => l.line)).to.include("hello");
  });

  it("refuses a command after the SAS process ended", async () => {
    const started = session.executeDebuggerCode("data _null_; run;", () => {});
    stdout.emit("data", Buffer.from(startOutput));
    await started;

    session.close();

    await assertThrowsAsync(
      async () => await session.executeDebuggerCommand("step;", true, () => {}),
      "The SAS session ended while the debugger was paused",
    );
  });
});
