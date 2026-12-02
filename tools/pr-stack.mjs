// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Works out the stack of a pull request, for pr-vsix.yml: the open pull
// requests it builds on, which its VSIX must include, and the open pull
// requests that build on it, whose VSIX must be rebuilt when it changes.
//
// A pull request builds on another when
// - its base branch is the other one's head branch (a GitHub stack), or
// - its description says so in a line of its own, which starts with
//   "Depends on #12", "Stacked on #12 and #13" or "Based on #12, #13"
//   (Markdown list markers and bold are fine). Only the start of a line
//   counts, so a sentence about other pull requests, such as "#204 depends
//   on #203", makes no dependency.
// Merged and closed pull requests are left out: they are on main already,
// or are not wanted. So are pull requests from forks, whose code must not
// be built with this repository's token.
//
// Usage: gh pr list --state open --limit 200 \
//          --json number,baseRefName,headRefName,body,isCrossRepository |
//        node tools/pr-stack.mjs <number>
// Prints JSON: { "merge": [numbers, dependencies first, <number> last],
//                "dependents": [numbers] }
import { readFileSync } from "node:fs";

const DEPENDS =
  /^[\s>*_-]*(?:depends|stacked|based)\s+on[\s:*_]+((?:#\d+(?:\s*(?:,|and|&)\s*)?)+)/gim;

/** The numbers of the open pull requests `pr` builds on, directly. */
export function directDependencies(pr, open) {
  const deps = new Set();
  const parent = open.find(
    (p) => !p.isCrossRepository && p.headRefName === pr.baseRefName,
  );
  if (parent) {
    deps.add(parent.number);
  }
  for (const match of (pr.body ?? "").matchAll(DEPENDS)) {
    for (const ref of match[1].matchAll(/#(\d+)/g)) {
      deps.add(Number(ref[1]));
    }
  }
  deps.delete(pr.number);
  // Code from forks isn't built with this repository's token.
  const numbers = new Set(
    open.filter((p) => !p.isCrossRepository).map((p) => p.number),
  );
  return [...deps].filter((n) => numbers.has(n)).sort((a, b) => a - b);
}

/** `number` and what it builds on, dependencies first. */
export function mergeOrder(number, open) {
  const byNumber = new Map(open.map((p) => [p.number, p]));
  const order = [];
  const state = new Map();
  const visit = (n, path) => {
    if (state.get(n) === "done") {
      return;
    }
    if (state.get(n) === "visiting") {
      throw new Error(
        `Pull requests depend on each other: #${[...path, n].join(" -> #")}`,
      );
    }
    state.set(n, "visiting");
    const pr = byNumber.get(n);
    if (!pr) {
      throw new Error(`#${n} is not an open pull request`);
    }
    for (const dep of directDependencies(pr, open)) {
      visit(dep, [...path, n]);
    }
    state.set(n, "done");
    order.push(n);
  };
  visit(number, []);
  return order;
}

/**
 * The open pull requests that build on `number`, directly or not. Pull
 * requests from forks are left out: their code must not be built with this
 * repository's token.
 */
export function dependents(number, open) {
  return open
    .filter((p) => p.number !== number && !p.isCrossRepository)
    .filter((p) => {
      try {
        return mergeOrder(p.number, open).includes(number);
      } catch {
        return false;
      }
    })
    .map((p) => p.number)
    .sort((a, b) => a - b);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const number = Number(process.argv[2]);
  const open = JSON.parse(readFileSync(0, "utf8"));
  const isOpen = open.some((p) => p.number === number);
  console.log(
    JSON.stringify({
      merge: isOpen ? mergeOrder(number, open) : [],
      dependents: dependents(number, open),
    }),
  );
}
