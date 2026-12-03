// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Quarto cell options in a {sas} cell are written `*| key: value;`. To SAS each
// one is a comment statement, so the lexer marks the whole line as a comment,
// and that semantic token hides the YAML colouring that `#|` lines get in R
// and Python cells. For the leading option lines of a notebook cell, emit
// tokens whose scopes match Quarto's grammar for `#|` lines instead.

export const cellOptionTokenTypes = [
  "cell-option-marker",
  "cell-option-key",
  "cell-option-sep",
  "cell-option-value",
  "cell-option-constant",
  "cell-option-number",
] as const;

export type CellOptionTokenType = (typeof cellOptionTokenTypes)[number];

export interface CellOptionToken {
  start: number;
  length: number;
  type: CellOptionTokenType;
}

// `*|`, then the option, then the closing `;`. quarto render reads the same
// lines; the `;` is required, or SAS would read the next line as comment too.
const optionLine = /^(\s*)(\*\s*\|)(.*?)(;)\s*$/;
const keyValue = /^(\s*)([^\s:][^:]*?)(\s*)(:)(?=\s|$)/;
const constant = /^(true|false|yes|no|null|~)$/i;
const number = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

// Quarto cells reach the server as notebook cells: Positron serves `.qmd`
// cells through a virtual notebook. Our own SAS notebooks (.sasnb) have no
// cell options, so a `*|` line there stays an ordinary comment, as does one
// in a .sas file.
export function isQuartoCellUri(uri: string): boolean {
  if (!uri.startsWith("vscode-notebook-cell:")) {
    return false;
  }
  const path = uri.split(/[?#]/)[0];
  return !/\.sasnb$/i.test(path);
}

function lineTokens(text: string): CellOptionToken[] | undefined {
  const match = optionLine.exec(text);
  if (!match) {
    return undefined;
  }
  const [, indent, marker, body, semicolon] = match;
  const tokens: CellOptionToken[] = [
    { start: indent.length, length: marker.length, type: "cell-option-marker" },
  ];
  const bodyStart = indent.length + marker.length;

  let valueStart = 0;
  const kv = keyValue.exec(body);
  if (kv) {
    const [, lead, key, gap, colon] = kv;
    tokens.push({
      start: bodyStart + lead.length,
      length: key.length,
      type: "cell-option-key",
    });
    tokens.push({
      start: bodyStart + lead.length + key.length + gap.length,
      length: colon.length,
      type: "cell-option-sep",
    });
    valueStart = kv[0].length;
  }

  const rest = body.slice(valueStart);
  const value = rest.trim();
  if (value) {
    tokens.push({
      start: bodyStart + valueStart + rest.indexOf(value),
      length: value.length,
      type: constant.test(value)
        ? "cell-option-constant"
        : number.test(value)
          ? "cell-option-number"
          : "cell-option-value",
    });
  }

  tokens.push({
    start: bodyStart + body.length,
    length: semicolon.length,
    type: "cell-option-marker",
  });
  return tokens;
}

// The tokens of the cell's leading option lines, by line. The run starts at
// the first line and stops at the first line that is not an option, as in
// quarto render, so a `*|` comment further down keeps its comment colour.
export function quartoCellOptionTokens(
  lineCount: number,
  getLine: (line: number) => string,
): Map<number, CellOptionToken[]> {
  const result = new Map<number, CellOptionToken[]>();
  for (let i = 0; i < lineCount; i++) {
    const tokens = lineTokens(getLine(i));
    if (!tokens) {
      break;
    }
    result.set(i, tokens);
  }
  return result;
}
