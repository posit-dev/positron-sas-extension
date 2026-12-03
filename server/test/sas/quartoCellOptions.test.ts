// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { TextDocument } from "vscode-languageserver-textdocument";

import { assert } from "chai";

import {
  LanguageServiceProvider,
  legend,
} from "../../src/sas/LanguageServiceProvider";
import {
  isQuartoCellUri,
  quartoCellOptionTokens,
} from "../../src/sas/quartoCellOptions";

const qmdCell = "vscode-notebook-cell:/work/test.qmd.ipynb#W2scXVhcnRvLWNlbGxz";

// Decode the LSP delta encoding into absolute [line, start, length, type].
const decode = (data: number[]) => {
  const result: [number, number, number, string][] = [];
  let line = 0;
  let start = 0;
  for (let i = 0; i < data.length; i += 5) {
    line += data[i];
    start = data[i] === 0 ? start + data[i + 1] : data[i + 1];
    result.push([line, start, data[i + 2], legend.tokenTypes[data[i + 3]]]);
  }
  return result;
};

const tokens = (uri: string, lines: string[]) => {
  const doc = TextDocument.create(uri, "sas", 1, lines.join("\n"));
  return decode(new LanguageServiceProvider(doc).getTokens());
};

const optionTokens = (lines: string[]) =>
  quartoCellOptionTokens(lines.length, (i) => lines[i]);

describe("Quarto cell options", () => {
  it("recognises Quarto cells by their notebook cell URI", () => {
    assert.isTrue(isQuartoCellUri(qmdCell));
    assert.isTrue(
      isQuartoCellUri("vscode-notebook-cell:/work/a.ipynb#W0sZmlsZQ%3D%3D"),
    );
    assert.isFalse(isQuartoCellUri("file:///work/test.sas"));
    assert.isFalse(isQuartoCellUri("untitled:Untitled-1"));
    assert.isFalse(
      isQuartoCellUri("vscode-notebook-cell:/work/a.sasnb#W0sZmlsZQ%3D%3D"),
    );
  });

  it("splits an option into marker, key, separator and value", () => {
    assert.deepEqual(optionTokens(["*| label: sas;"]).get(0), [
      { start: 0, length: 2, type: "cell-option-marker" },
      { start: 3, length: 5, type: "cell-option-key" },
      { start: 8, length: 1, type: "cell-option-sep" },
      { start: 10, length: 3, type: "cell-option-value" },
      { start: 13, length: 1, type: "cell-option-marker" },
    ]);
  });

  it("types booleans and numbers, and keeps colons inside the value", () => {
    const result = optionTokens([
      "*| echo: false;",
      "*| fig-width: 6.5;",
      '*| fig-cap: "a: b";',
    ]);
    assert.equal(result.get(0)?.[3].type, "cell-option-constant");
    assert.equal(result.get(1)?.[3].type, "cell-option-number");
    assert.deepEqual(result.get(2)?.[1], {
      start: 3,
      length: 7,
      type: "cell-option-key",
    });
    assert.deepEqual(result.get(2)?.[3], {
      start: 12,
      length: 6,
      type: "cell-option-value",
    });
  });

  it("handles indentation, spacing and options without a key", () => {
    assert.deepEqual(optionTokens(["  * | echo: true ;  "]).get(0), [
      { start: 2, length: 3, type: "cell-option-marker" },
      { start: 6, length: 4, type: "cell-option-key" },
      { start: 10, length: 1, type: "cell-option-sep" },
      { start: 12, length: 4, type: "cell-option-constant" },
      { start: 17, length: 1, type: "cell-option-marker" },
    ]);
    // YAML needs a space after the colon: `echo:true` is a plain value
    assert.deepEqual(
      optionTokens(["*| echo:true;"])
        .get(0)
        ?.map(({ type }) => type),
      ["cell-option-marker", "cell-option-value", "cell-option-marker"],
    );
    assert.deepEqual(optionTokens(["*| ;"]).get(0), [
      { start: 0, length: 2, type: "cell-option-marker" },
      { start: 3, length: 1, type: "cell-option-marker" },
    ]);
  });

  it("stops at the first line that is not an option", () => {
    const result = optionTokens([
      "*| label: a;",
      "*| no semicolon",
      "*| echo: false;",
    ]);
    assert.deepEqual([...result.keys()], [0]);
    assert.equal(optionTokens(["", "*| label: a;"]).size, 0);
  });

  it("replaces the comment token of leading options in a Quarto cell", () => {
    const result = tokens(qmdCell, [
      "*| label: sas;",
      "data a;",
      "*| label: b;",
    ]);
    assert.deepEqual(
      result.filter(([line]) => line === 0),
      [
        [0, 0, 2, "cell-option-marker"],
        [0, 3, 5, "cell-option-key"],
        [0, 8, 1, "cell-option-sep"],
        [0, 10, 3, "cell-option-value"],
        [0, 13, 1, "cell-option-marker"],
      ],
    );
    assert.equal(result.find(([line]) => line === 1)?.[3], "sec-keyword");
    assert.deepEqual(
      result.filter(([line]) => line === 2).map(([, , , type]) => type),
      ["comment"],
    );
  });

  it("leaves *| comments alone outside Quarto cells", () => {
    for (const uri of [
      "file:///work/test.sas",
      "vscode-notebook-cell:/work/a.sasnb#W0sZmlsZQ%3D%3D",
    ]) {
      const result = tokens(uri, ["*| label: sas;", "data a;"]);
      assert.deepEqual(
        result.filter(([line]) => line === 0).map(([, , , type]) => type),
        ["comment"],
      );
    }
  });
});
