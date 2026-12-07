// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The part of a flow's generated SAS code that belongs to one step. SAS Studio
// writes each step as a header comment naming it (`* Node ID: <id>`, with the
// step's inputs and outputs), a setup region, the step's code, and a cleanup
// region. The ids are the node ids of the flow file.

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const COMMENT_START = /^\s*\/\*=+\*\s*$/;
const CLEANUP = /^\s*\/\*\s*region:\s*Generated (step|sub flow) cleanup/;
const SETUP = /^\s*\/\*\s*region:\s*Generated step setup/;
const REGION_END = /^\s*\/\*\s*endregion/;

/**
 * The step's generated code with its header comment, without the setup and
 * cleanup Studio wraps around every step. Undefined when the code has nothing
 * for the node (data nodes only get a cleanup call).
 */
export function stepCodeOf(
  generated: string,
  nodeId: string,
): string | undefined {
  const lines = generated.split(/\r?\n/);
  const idLine = new RegExp(`^\\*\\s*Node ID:\\s+${escapeRegExp(nodeId)}\\s*$`);
  const at = lines.findIndex((l) => idLine.test(l.trim()));
  if (at < 0) {
    return undefined;
  }
  let from = at;
  while (from > 0 && !COMMENT_START.test(lines[from])) {
    from -= 1;
  }
  let to = lines.findIndex((l, i) => i > at && CLEANUP.test(l));
  if (to < 0) {
    to = lines.length;
  }
  // The next step's header, if the cleanup is missing.
  const next = lines.findIndex((l, i) => i > at && COMMENT_START.test(l));
  if (next >= 0 && next < to) {
    to = next;
  }
  const kept: string[] = [];
  let inSetup = false;
  for (const line of lines.slice(from, to)) {
    if (SETUP.test(line)) {
      inSetup = true;
    }
    if (!inSetup) {
      kept.push(line);
    } else if (REGION_END.test(line)) {
      inSetup = false;
    }
  }
  const body = kept.join("\n").trim();
  return body ? body + "\n" : undefined;
}
