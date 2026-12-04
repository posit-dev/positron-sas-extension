// Copyright © 2026, Posit Software, PBC.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import { parseDebuggerLog } from "../../../src/components/debugger/logParser";
import type { LogLine } from "../../../src/connection";

// Log lines captured from a live Viya compute session whose Accept-Language
// was de-DE and ja-JP when the session was created (2026-12-04). The server
// localizes the stop message and, for Japanese, the DESCRIBE output too.
const OPTIONS = "options dsoptions=ldebug notes source;";

const toLog = (type: LogLine["type"], lines: string[]): LogLine[] =>
  lines.map((line) => ({ type, line }));

const source = toLog("source", [
  "1    resetline;",
  `1    ${OPTIONS}`,
  "2    data _null_;",
  "3      a = 1;",
  "4      c = 'hello';",
  "5    run;",
]);

describe("DATA step debugger log parser (localized logs)", () => {
  it("finds the stop and variables in a German log", () => {
    const log = [
      ...source,
      ...toLog("note", ["Stopped at Zeile 3 Spalte 3"]),
      ...toLog("normal", ["  3   a = 1;"]),
      ...toLog("note", [
        "DEBUG> describe _all_; /*hideInLog*/",
        "Name = a, Type = NUM, Length = 8",
        "Name = c, Type = CHAR, Length = 5",
        "DEBUG> examine _all_; /*hideInLog*/",
        "a = .",
        "c = ",
      ]),
    ];

    const transcript = parseDebuggerLog(log, OPTIONS);

    expect(transcript.firstCodeLogLine).to.equal(1);
    expect(transcript.stops).to.have.length(1);
    expect(transcript.stops[0]).to.include({
      logLine: 3,
      column: 3,
      sourceText: "a = 1;",
    });
    expect([...transcript.stops[0].values]).to.deep.equal([
      ["a", "."],
      ["c", ""],
    ]);
    expect(transcript.variables.get("c")).to.deep.equal({
      name: "c",
      type: "CHAR",
      length: 5,
    });
  });

  it("finds the stop and variables in a Japanese log", () => {
    const log = [
      ...source,
      ...toLog("note", ["停止 : 行 3 列 3"]),
      ...toLog("normal", ["  3   a = 1;"]),
      ...toLog("note", [
        "DEBUG> describe _all_; /*hideInLog*/",
        "名前 = a, タイプ = 数値, 長さ = 8",
        "名前 = c, タイプ = 文字, 長さ = 5",
        "DEBUG> examine _all_; /*hideInLog*/",
        "a = .",
        "c = ",
      ]),
    ];

    const transcript = parseDebuggerLog(log, OPTIONS);

    expect(transcript.stops).to.have.length(1);
    expect(transcript.stops[0]).to.include({ logLine: 3, column: 3 });
    expect([...transcript.variables.keys()]).to.deep.equal(["a", "c"]);
    expect(transcript.variables.get("a")).to.include({ length: 8 });
    expect(transcript.stops[0].values.get("a")).to.equal(".");
  });

  it("follows a localized step to its new line", () => {
    const log = [
      ...toLog("note", ["DEBUG> step;", "Stepped to Zeile 4 Spalte 3"]),
      ...toLog("normal", ["  4   c = 'hello';"]),
      ...toLog("note", ["DEBUG> examine _all_; /*hideInLog*/", "a = 1"]),
    ];

    const [stop] = parseDebuggerLog(log, OPTIONS).stops;

    expect(stop).to.include({ logLine: 4, column: 3 });
    expect(stop.values.get("a")).to.equal("1");
  });

  it("does not take a note with two numbers for a stop without the echo", () => {
    const log = toLog("note", [
      "DEBUG> break 6;",
      "Breakpoint 1 set at line 6",
      "DEBUG>",
    ]);

    expect(parseDebuggerLog(log, OPTIONS).stops).to.deep.equal([]);
  });

  it("keeps DESCRIBE lines whose variable names contain digits", () => {
    const log = toLog("note", [
      "DEBUG> describe _all_; /*hideInLog*/",
      "Name = x1, Type = NUM, Length = 8",
      "Name = y2, Type = CHAR, Length = 3",
    ]);

    const { variables, stops } = parseDebuggerLog(log, OPTIONS);

    expect([...variables.keys()]).to.deep.equal(["x1", "y2"]);
    expect(stops).to.deep.equal([]);
  });
});
