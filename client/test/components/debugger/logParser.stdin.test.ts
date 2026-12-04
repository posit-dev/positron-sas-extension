// Copyright © 2026, Posit Software, PBC.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  createDebuggerLogVisibilityFilter,
  parseDebuggerLog,
} from "../../../src/components/debugger/logParser";
import type { LogLine } from "../../../src/connection";

// Output of a line-mode DATA step debugger that SAS read from stdin (local
// SAS and SSH), as captured on SAS Viya 4.0 (2026-12-04), with the lines that
// connection/stdinDebugger.ts adds: SAS doesn't echo the commands, so
// "DEBUG> ... hideInLog" lines come from %put.
const OPTIONS = "options dsoptions=ldebug notes source;";

const log = (...lines: string[]): LogLine[] =>
  lines.map((line) => ({ type: "normal", line }));

const start = log(
  "1    resetline;",
  `1    ${OPTIONS}`,
  "2    data _null_;",
  "3      a = 1;",
  "4      b = a + 2;",
  "5      c = 'hello';",
  "6    run;",
  "Stopped at line 3 column 3",
  "  3   a = 1;",
  "DEBUG> describe _all_ hideInLog",
  "Name = a, Type = NUM, Length = 8",
  "Name = b, Type = NUM, Length = 8",
  "Name = c, Type = CHAR, Length = 5",
  "Name = _ERROR_, Type = NUM, Length = 8",
  "Name = _N_, Type = NUM, Length = 8",
  "DEBUG> examine _all_ hideInLog",
  "a = .",
  "b = .",
  "c = ",
  "_ERROR_ = 0",
  "_N_ = 1",
);

const step = log(
  "Stepped to line 4 column 3",
  "  4   b = a + 2;",
  "DEBUG> examine _all_ hideInLog",
  "a = 1",
  "b = .",
  "c = ",
  "_ERROR_ = 0",
  "_N_ = 1",
);

describe("DATA step debugger log parser (stdin sessions)", () => {
  it("finds the code start, the stop, the variables and their values", () => {
    const transcript = parseDebuggerLog(start, OPTIONS);

    expect(transcript.firstCodeLogLine).to.equal(1);
    expect(transcript.stops).to.have.length(1);
    expect(transcript.stops[0]).to.include({
      logLine: 3,
      column: 3,
      sourceText: "a = 1;",
    });
    expect([...transcript.variables.keys()]).to.deep.equal([
      "a",
      "b",
      "c",
      "_ERROR_",
      "_N_",
    ]);
    expect(Object.fromEntries(transcript.stops[0].values)).to.deep.equal({
      a: ".",
      b: ".",
      c: "",
      _ERROR_: "0",
      _N_: "1",
    });
  });

  it("reads the values after a step from the marker line", () => {
    const [stop] = parseDebuggerLog(step, OPTIONS).stops;

    expect(stop.logLine).to.equal(4);
    expect(Object.fromEntries(stop.values)).to.include({ a: "1", _N_: "1" });
  });

  it("hides the describe and examine output from the debug console", () => {
    const isVisible = createDebuggerLogVisibilityFilter();

    const shown = [...start, ...step]
      .filter(isVisible)
      .map((entry) => entry.line);

    expect(shown).to.deep.equal([
      "1    resetline;",
      `1    ${OPTIONS}`,
      "2    data _null_;",
      "3      a = 1;",
      "4      b = a + 2;",
      "5      c = 'hello';",
      "6    run;",
      "Stopped at line 3 column 3",
      "  3   a = 1;",
      "Stepped to line 4 column 3",
      "  4   b = a + 2;",
    ]);
  });
});
