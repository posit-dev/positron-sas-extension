// Copyright © 2026, Posit Software, PBC.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import type { LogLine, RunResult } from "../../src/connection";
import { DEBUGGER_OPTIONS_STATEMENT } from "../../src/connection/rest/session";
import type { Session } from "../../src/connection/session";
import {
  DEBUGGER_OFF_STATEMENT,
  StdinDebugger,
  cleanDebuggerLog,
  debuggerCommandLines,
  debuggerStartLines,
} from "../../src/connection/stdinDebugger";
import { LineCodes } from "../../src/connection/stdio/types";
import { assertThrowsAsync } from "../utils";

const log = (...lines: string[]): LogLine[] =>
  lines.map((line) => ({ type: "normal", line }));

describe("stdin DATA step debugger", () => {
  describe("submissions", () => {
    it("turns the source option on before the line numbers restart", () => {
      const lines = debuggerStartLines("data _null_;\n  a = 1;\nrun;");

      expect(lines.slice(0, 3)).to.deep.equal([
        "options notes source;",
        "resetline;",
        DEBUGGER_OPTIONS_STATEMENT,
      ]);
      expect(lines.slice(3, 6)).to.deep.equal([
        "data _null_;",
        "  a = 1;",
        "run;",
      ]);
    });

    it("marks the describe and examine output after the code", () => {
      const lines = debuggerStartLines("data _null_; run;");

      expect(lines.slice(-4)).to.deep.equal([
        "%put DEBUG> describe _all_ hideInLog;",
        "describe _all_;",
        "%put DEBUG> examine _all_ hideInLog;",
        "examine _all_;",
      ]);
    });

    it("adds a marked examine to a command that can change variables", () => {
      expect(debuggerCommandLines("step;", true)).to.deep.equal([
        "step;",
        "%put DEBUG> examine _all_ hideInLog;",
        "examine _all_;",
      ]);
      expect(debuggerCommandLines("break 8;", false)).to.deep.equal([
        "break 8;",
      ]);
    });

    it("switches the debugger option off after quit", () => {
      for (const quit of ["quit;", "QUIT;", " quit "]) {
        expect(debuggerCommandLines(quit, false)).to.deep.equal([
          quit,
          DEBUGGER_OFF_STATEMENT,
        ]);
      }
      expect(DEBUGGER_OFF_STATEMENT).to.equal("options dsoptions=nodebug;");
    });
  });

  describe("log cleaning", () => {
    const clean = (lines: LogLine[]): LogLine[] => {
      const out: LogLine[] = [];
      cleanDebuggerLog((batch) => out.push(...batch))(lines);
      return out;
    };

    it("drops the run-end marker and its source echo", () => {
      const out = clean(
        log(
          "Stepped to line 4 column 3",
          `12   %put ${LineCodes.RunEndCode};`,
          LineCodes.RunEndCode,
        ),
      );

      expect(out.map((l) => l.line)).to.deep.equal([
        "Stepped to line 4 column 3",
      ]);
    });

    it("puts output that follows the prompt on its own line", () => {
      const out = clean(
        log(
          "DEBUG> Stepped to line 4 column 3",
          "DEBUG> Break at line 8 column 3",
        ),
      );

      expect(out.map((l) => l.line)).to.deep.equal([
        "Stepped to line 4 column 3",
        "Break at line 8 column 3",
      ]);
    });

    it("strips several prompts in a row but keeps a marker after them", () => {
      const out = clean(
        log(
          "DEBUG> DEBUG> Stepped to line 4 column 3",
          "DEBUG> DEBUG> examine _all_ hideInLog",
        ),
      );

      expect(out.map((l) => l.line)).to.deep.equal([
        "Stepped to line 4 column 3",
        "DEBUG> examine _all_ hideInLog",
      ]);
    });

    it("strips SAS's line prompt in front of a source echo", () => {
      const out = clean(
        log(" 11? 11   data _null_; put 'x'; run;", "5? 6    a = 1;", "12? "),
      );

      expect(out.map((l) => l.line)).to.deep.equal([
        "11   data _null_; put 'x'; run;",
        "6    a = 1;",
        "12? ",
      ]);
    });

    it("keeps the describe and examine marker lines", () => {
      const lines = log(
        "DEBUG> describe _all_ hideInLog",
        "DEBUG> examine _all_ hideInLog",
      );

      expect(clean(lines)).to.deep.equal(lines);
    });

    it("reports nothing for a batch with nothing left", () => {
      let called = false;
      cleanDebuggerLog(() => (called = true))(log(LineCodes.RunEndCode));

      expect(called).to.equal(false);
    });
  });

  describe("StdinDebugger", () => {
    class FakeSession {
      submitted: string[] = [];
      onExecutionLogFn: ((logs: LogLine[]) => void) | undefined;
      output: LogLine[] = [];
      fail: Error | undefined;

      async run(code: string): Promise<RunResult> {
        this.submitted.push(code);
        this.onExecutionLogFn?.(this.output);
        if (this.fail) {
          throw this.fail;
        }
        return {};
      }
    }

    const make = (identity: () => unknown) => {
      const session = new FakeSession();
      const original = (): void => undefined;
      session.onExecutionLogFn = original;
      return {
        session,
        original,
        stdin: new StdinDebugger(
          // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
          session as unknown as Session,
          identity,
        ),
      };
    };

    it("submits the code through the session's run and returns an id", async () => {
      const { session, stdin } = make(() => "proc-1");
      const got: LogLine[] = [];
      session.output = log("Stopped at line 3 column 3");

      const id = await stdin.start("data _null_; run;", (l) => got.push(...l));

      expect(id).to.be.a("string");
      expect(session.submitted[0].split("\n")[0]).to.equal(
        "options notes source;",
      );
      expect(got.map((l) => l.line)).to.deep.equal([
        "Stopped at line 3 column 3",
      ]);
    });

    it("gives the session's log function back after a run, even a failed one", async () => {
      const { session, original, stdin } = make(() => "proc-1");
      session.fail = new Error("SAS process ended");

      await assertThrowsAsync(
        async () => await stdin.start("data _null_; run;", () => undefined),
        "SAS process ended",
      );

      expect(session.onExecutionLogFn).to.equal(original);
    });

    it("refuses a command when there is no session", async () => {
      const { stdin } = make(() => undefined);

      await assertThrowsAsync(
        async () => await stdin.start("data _null_; run;", () => undefined),
        "No SAS session is available.",
      );
    });

    it("refuses a command once the SAS process was replaced", async () => {
      let host: unknown = "proc-1";
      const { session, stdin } = make(() => host);
      await stdin.start("data _null_; run;", () => undefined);
      session.submitted.length = 0;

      host = "proc-2";

      await assertThrowsAsync(
        async () => await stdin.command("step;", true, () => undefined),
        "The SAS session ended while the debugger was paused",
      );
      expect(session.submitted).to.deep.equal([]);
    });

    it("runs a command in the process the debugger started in", async () => {
      const { session, stdin } = make(() => "proc-1");
      await stdin.start("data _null_; run;", () => undefined);

      await stdin.command("go;", true, () => undefined);

      expect(session.submitted[1]).to.equal(
        "go;\n%put DEBUG> examine _all_ hideInLog;\nexamine _all_;",
      );
    });
  });
});
