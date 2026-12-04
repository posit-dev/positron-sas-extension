// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import type { LogLine } from "../../connection";

export interface DebuggerVariableInfo {
  name: string;
  type: string;
  length: number;
}

export interface DebuggerStop {
  /** Line number as reported in the SAS log, not the document */
  logLine: number;
  column: number;
  /** Source text SAS echoes after the stop message, when present */
  sourceText?: string;
  /** Values reported by EXAMINE while stopped here, in output order */
  values: Map<string, string>;
}

export interface DebuggerTranscript {
  /** SAS log line number of the first submitted statement */
  firstCodeLogLine?: number;
  /** Variable attributes reported by DESCRIBE, in output order */
  variables: Map<string, DebuggerVariableInfo>;
  stops: DebuggerStop[];
}

const STOP_PATTERN =
  /^(?:Stopped at|Stepped to|Break at) line (\d+) column (\d+)$/;
// The log language follows the Accept-Language of the compute session, so
// "Stopped at line 3 column 3" arrives as "Stopped at Zeile 3 Spalte 3" or
// "停止 : 行 3 列 3". The fallbacks below match the structure instead of the
// words. A stop line is only accepted if the next line echoes the statement
// with the same line number, which no other log text does.
const LOCALIZED_STOP_PATTERN = /^\D*?(\d+)\D+?(\d+)\s*$/;
const LOCALIZED_DESCRIBE_PATTERN =
  /^[^=,]+ = ([^,\s]+), [^=,]+ = ([^,]+), [^=,]+ = (\d+)\s*$/;
const PROMPT_PATTERN = /^DEBUG>\s*(.*)$/;
const DESCRIBE_PATTERN = /^Name = ([^,\s]+), Type = (\w+), Length = (\d+)/;
const VALUE_PATTERN = /^([A-Za-z_][\w.]*) =(?: (.*))?$/;
const SOURCE_ECHO_PATTERN = /^(\d+)\s+(.*)$/;
// Local and SSH sessions get no command echo from SAS, so they write
// "DEBUG> examine _all_ hideInLog" lines of their own (see stdinDebugger.ts).
const HIDDEN_COMMAND_PATTERN =
  /^(?:DEBUG>\s*|\d+\s+)?(?:describe|examine)\s+_all_\s*(?:;\s*\/\*\s*hideInLog\s*\*\/|\s+hideInLog\s*$)/i;

export function createDebuggerLogVisibilityFilter(): (
  entry: LogLine,
) => boolean {
  let hidingResponse = false;
  return (entry) => {
    const text = entry.line?.trim() ?? "";
    if (PROMPT_PATTERN.test(text) || STOP_PATTERN.test(text)) {
      hidingResponse = false;
    }
    if (HIDDEN_COMMAND_PATTERN.test(text)) {
      hidingResponse = true;
      return false;
    }
    return (
      !hidingResponse || entry.type === "error" || entry.type === "warning"
    );
  };
}

const isExamineCommand = (command: string): boolean => {
  const word = command.split(/[\s;]/)[0].toLowerCase();
  return word.length > 0 && "examine".startsWith(word);
};

const isDescribeCommand = (command: string): boolean => {
  const word = command.split(/[\s;]/)[0].toLowerCase();
  // "d" and "de" are ambiguous with DELETE and others
  return word.length >= 3 && "describe".startsWith(word);
};

/**
 * Parses the log of a completed DATA step debugger job.
 *
 * @param firstStatement the first statement submitted with the job, used to
 * find where the submitted code starts in the log's line numbering
 */
export function parseDebuggerLog(
  lines: LogLine[],
  firstStatement: string,
): DebuggerTranscript {
  const transcript: DebuggerTranscript = {
    variables: new Map(),
    stops: [],
  };
  let currentStop: DebuggerStop | undefined;
  let awaitingSourceEcho = false;
  let pendingStop: { logLine: number; column: number } | undefined;
  let examining = false;
  let describing = false;

  for (const entry of lines) {
    const text = entry.line?.trim() ?? "";
    if (!text) {
      continue;
    }

    if (pendingStop) {
      const candidate = pendingStop;
      pendingStop = undefined;
      const echo = SOURCE_ECHO_PATTERN.exec(text);
      if (echo && Number(echo[1]) === candidate.logLine) {
        currentStop = {
          ...candidate,
          sourceText: echo[2],
          values: new Map(),
        };
        transcript.stops.push(currentStop);
        examining = false;
        describing = false;
        continue;
      }
    }

    if (awaitingSourceEcho) {
      awaitingSourceEcho = false;
      const echo = SOURCE_ECHO_PATTERN.exec(text);
      if (echo && Number(echo[1]) === currentStop.logLine) {
        currentStop.sourceText = echo[2];
        continue;
      }
    }

    const stop = STOP_PATTERN.exec(text);
    if (stop) {
      currentStop = {
        logLine: Number(stop[1]),
        column: Number(stop[2]),
        values: new Map(),
      };
      transcript.stops.push(currentStop);
      awaitingSourceEcho = true;
      examining = false;
      describing = false;
      continue;
    }

    const prompt = PROMPT_PATTERN.exec(text);
    if (prompt) {
      examining = isExamineCommand(prompt[1]);
      describing = isDescribeCommand(prompt[1]);
      continue;
    }

    const describe = DESCRIBE_PATTERN.exec(text);
    if (describe) {
      transcript.variables.set(describe[1], {
        name: describe[1],
        type: describe[2].toUpperCase(),
        length: Number(describe[3]),
      });
      continue;
    }

    if (describing) {
      const localized = LOCALIZED_DESCRIBE_PATTERN.exec(text);
      if (localized) {
        transcript.variables.set(localized[1], {
          name: localized[1],
          // Localized type names (e.g. 数値) are kept as they are
          type: localized[2].trim().toUpperCase(),
          length: Number(localized[3]),
        });
        continue;
      }
    }

    if (!examining && !describing) {
      const localized = LOCALIZED_STOP_PATTERN.exec(text);
      if (localized) {
        pendingStop = {
          logLine: Number(localized[1]),
          column: Number(localized[2]),
        };
        continue;
      }
    }

    if (transcript.firstCodeLogLine === undefined) {
      const echo = SOURCE_ECHO_PATTERN.exec(text);
      if (echo && echo[2].trim() === firstStatement.trim()) {
        transcript.firstCodeLogLine = Number(echo[1]);
        continue;
      }
    }

    if (examining && currentStop) {
      const value = VALUE_PATTERN.exec(text);
      if (value) {
        currentStop.values.set(value[1], value[2] ?? "");
      }
    }
  }

  return transcript;
}
