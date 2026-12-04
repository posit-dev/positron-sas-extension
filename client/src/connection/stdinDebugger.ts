// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The DATA step debugger for sessions that talk to one long-lived SAS process
// over stdin (local SAS and SSH). SAS's line-mode debugger reads its commands
// from the same stream as ordinary code, and `%put` still runs while it is
// paused, so each debugger command is submitted like any other run and ends
// at the run-end marker.
//
// Differences from the Compute service, which the debugger's log parser
// expects, are made up here:
//  - SAS does not echo the commands it reads, so `DEBUG> describe _all_` and
//    `DEBUG> examine _all_` lines are written with %put before each of them.
//  - The options statement is only echoed in the log if the source option is
//    already on, which the parser needs to align log and document lines.
//  - The debugger option stays set after `quit;`, so it is switched off again.
import { l10n } from "vscode";

import type { LogLine, OnLogFn } from ".";
import { DEBUGGER_OPTIONS_STATEMENT } from "./rest/session";
import type { Session } from "./session";
import { LineCodes } from "./stdio/types";

/** Any value but `ldebug` switches the line-mode debugger off. */
export const DEBUGGER_OFF_STATEMENT = "options dsoptions=nodebug;";

const DESCRIBE_MARKER = "DEBUG> describe _all_ hideInLog";
const EXAMINE_MARKER = "DEBUG> examine _all_ hideInLog";

/** The submission that starts the debugger on a DATA step. */
export function debuggerStartLines(code: string): string[] {
  return [
    "options notes source;",
    "resetline;",
    DEBUGGER_OPTIONS_STATEMENT,
    ...code.split(/\r?\n/),
    ...inspectLines(),
  ];
}

/** The submission for one debugger command. */
export function debuggerCommandLines(
  command: string,
  checkVariableChanges: boolean,
): string[] {
  const lines = [command];
  if (/^\s*quit\s*;?\s*$/i.test(command)) {
    lines.push(DEBUGGER_OFF_STATEMENT);
  } else if (checkVariableChanges) {
    lines.push(`%put ${EXAMINE_MARKER};`, "examine _all_;");
  }
  return lines;
}

function inspectLines(): string[] {
  return [
    `%put ${DESCRIBE_MARKER};`,
    "describe _all_;",
    `%put ${EXAMINE_MARKER};`,
    "examine _all_;",
  ];
}

const PROMPT_WITH_OUTPUT = /^DEBUG>\s+(\S.*)$/;
// SAS's own prompt in line mode, "12? ", is also printed without a newline.
const LINE_PROMPT_BEFORE_ECHO = /^\s*\d*\?\s+(?=\d+\s)/;

const isMarker = (text: string): boolean =>
  text === DESCRIBE_MARKER || text === EXAMINE_MARKER;

/**
 * Cleans the log lines of a debugger submission. SAS prints its prompts
 * without a newline, so output can follow one or more of them on the same
 * line; the output is kept on a line of its own. The run-end marker and its
 * source echo are dropped.
 */
export function cleanDebuggerLog(onLog: OnLogFn): OnLogFn {
  return (lines) => {
    const cleaned: LogLine[] = [];
    for (const entry of lines) {
      let text = entry.line ?? "";
      if (text.includes(LineCodes.RunEndCode)) {
        continue;
      }
      const original = text;
      text = text.replace(LINE_PROMPT_BEFORE_ECHO, "");
      for (;;) {
        const prompt = PROMPT_WITH_OUTPUT.exec(text.trim());
        if (!prompt || isMarker(text.trim())) {
          break;
        }
        text = prompt[1];
      }
      cleaned.push(text === original ? entry : { ...entry, line: text });
    }
    if (cleaned.length > 0) {
      onLog(cleaned);
    }
  };
}

/**
 * Runs the debugger's submissions through a session's ordinary `run`.
 * The debugger lives in one SAS process, so a command is refused if that
 * process was replaced or ended since the debugger started.
 */
export class StdinDebugger {
  private runs = 0;
  private startedIn: unknown;

  /**
   * @param session the session whose SAS process hosts the debugger
   * @param identity a value that changes when the session's SAS process
   * does (the process, the stream, or the persistent session id)
   */
  constructor(
    private readonly session: Session,
    private readonly identity: () => unknown,
  ) {}

  public async start(code: string, onLog: OnLogFn): Promise<string> {
    const id = this.identity();
    if (!id) {
      throw new Error(l10n.t("No SAS session is available."));
    }
    this.startedIn = id;
    return this.submit(debuggerStartLines(code), onLog);
  }

  public async command(
    command: string,
    checkVariableChanges: boolean,
    onLog: OnLogFn,
  ): Promise<string> {
    const id = this.identity();
    if (!id || id !== this.startedIn) {
      this.startedIn = undefined;
      throw new Error(
        l10n.t(
          "The SAS session ended while the debugger was paused, so the debugger state is lost.",
        ),
      );
    }
    return this.submit(
      debuggerCommandLines(command, checkVariableChanges),
      onLog,
    );
  }

  private async submit(lines: string[], onLog: OnLogFn): Promise<string> {
    const previous = this.session.onExecutionLogFn;
    this.session.onExecutionLogFn = cleanDebuggerLog(onLog);
    try {
      await this.session.run(lines.join("\n"));
    } finally {
      // The setter does not take undefined
      this.session.onExecutionLogFn = previous ?? (() => undefined);
    }
    return `debugger-${++this.runs}`;
  }
}
