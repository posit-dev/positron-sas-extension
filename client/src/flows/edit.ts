// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Edits to a SAS Studio flow (.flw), as text in and text out. The format is
// not documented and SAS Studio keeps much that this extension does not know,
// so nothing is parsed and written back: every change is a minimal edit of the
// JSON text (jsonc-parser), at the place the model recorded for the node.
// What an edit does not name stays byte for byte as it was, including the
// file's one-line or indented layout.
//
// Moving, renaming and changing a program step's code change values that exist.
// Adding, connecting, disconnecting and deleting program steps write the same
// node and connection shapes that the notebook converter writes, which SAS
// Studio opens; they are limited to program steps for that reason. No vscode
// import: the editor and the tests both use this.
import { randomUUID } from "crypto";
import {
  Node as JsonNode,
  applyEdits,
  findNodeAtLocation,
  modify,
  parseTree,
} from "jsonc-parser";

import type { FlowEdge, FlowLane, FlowNode, JsonPath } from "./model";

export type EditFailure =
  | "unsupported"
  | "notProgram"
  | "sameStep"
  | "exists"
  | "inputInUse"
  | "cycle"
  | "missing";

export type EditResult =
  { ok: true; text: string; id?: string } | { ok: false; reason: EditFailure };

const fail = (reason: EditFailure): EditResult => ({ ok: false, reason });

export type ProgramKind = "sas" | "python";

const PROGRAM_KINDS: ReadonlySet<string> = new Set(["sas", "python"]);

/** Program steps are the only steps this editor adds, connects and deletes. */
export const isProgramNode = (node: FlowNode): boolean =>
  PROGRAM_KINDS.has(node.kind);

const STEP_ID: Record<ProgramKind, string> = {
  sas: "a7190700-f59c-4a94-afe2-214ce639fcde",
  python: "ab59f8c4-af9a-4608-a5d5-a8365357bb99",
};

const STEP_NAME: Record<ProgramKind, string> = {
  sas: "SAS Program",
  python: "Python Program",
};

const STARTER_CODE: Record<ProgramKind, string> = {
  sas: "/* SAS program */\n",
  python: "# Python program\n",
};

const IN_PORT = "inTables";
const OUT_PORT = "outTables";

const number = (n: number) => String(Math.round(n * 100) / 100);

// ---------------------------------------------------------------------------
// Text edits at a path

/** Set a value that exists, or add it. Other text stays as it is. */
function setValue(text: string, path: JsonPath, value: unknown): string {
  return applyEdits(text, modify(text, path, value, {}));
}

function removeValue(text: string, path: JsonPath): string {
  const tree = parseTree(text);
  const value = tree && findNodeAtLocation(tree, path);
  // The element of an array, or the property (key and value) of an object.
  const item = value?.parent?.type === "property" ? value.parent : value;
  const siblings = item?.parent?.children;
  if (!item || !siblings) {
    return text;
  }
  const at = siblings.indexOf(item);
  const end = (n: JsonNode) => n.offset + n.length;
  // Take the comma with the element: the one after it, or, for the last of
  // several, the one before. (jsonc-parser's own removal leaves a character of
  // the last element behind in a file with no line breaks.)
  const [from, to] =
    at < siblings.length - 1
      ? [item.offset, siblings[at + 1].offset]
      : at > 0
        ? [end(siblings[at - 1]), end(item)]
        : [item.offset, end(item)];
  return text.slice(0, from) + text.slice(to);
}

/** The indent unit and nesting of a text that is laid out over many lines. */
function indentOf(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart, offset));
  return match ? match[0] : "";
}

/**
 * Add a value to the object or array at `container`: under `key` for an
 * object, at the end for an array. A one-line file gets the value on its line;
 * an indented file gets it laid out as its neighbours are.
 */
function insertValue(
  text: string,
  container: JsonPath,
  key: string | undefined,
  value: unknown,
): string {
  const tree = parseTree(text);
  const parent = tree && findNodeAtLocation(tree, container);
  if (!parent || !parent.children) {
    return key === undefined
      ? setValue(text, [...container, 0], value)
      : setValue(text, [...container, key], value);
  }
  const last: JsonNode | undefined =
    parent.children[parent.children.length - 1];
  const multiLine = text.includes("\n") && last !== undefined;
  if (!multiLine) {
    const edits =
      key === undefined
        ? modify(text, [...container, parent.children.length], value, {
            isArrayInsertion: true,
          })
        : modify(text, [...container, key], value, {});
    return applyEdits(text, edits);
  }
  // Lay the new entry out like the last one: the same indent, and one level of
  // indent as the container's own children have.
  const indent = indentOf(text, last.offset);
  const outer = indentOf(text, parent.offset);
  const unit =
    indent.startsWith(outer) && indent.length > outer.length
      ? indent.slice(outer.length)
      : "  ";
  const laidOut = JSON.stringify(value, null, unit).replace(
    /\n/g,
    "\n" + indent,
  );
  const entry =
    key === undefined ? laidOut : `${JSON.stringify(key)}: ${laidOut}`;
  const end = last.offset + last.length;
  return text.slice(0, end) + `,\n${indent}${entry}` + text.slice(end);
}

type Dict = Record<string | number, unknown>;

function isRecord(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAt(text: string, path: JsonPath): unknown {
  let current: unknown;
  try {
    current = JSON.parse(text);
  } catch {
    return undefined;
  }
  for (const part of path) {
    if (Array.isArray(current)) {
      current = typeof part === "number" ? current[part] : undefined;
    } else if (isRecord(current)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
}

// ---------------------------------------------------------------------------
// Values that exist

/** Move a step. The file's own way of storing the position is kept. */
export function moveNode(
  text: string,
  node: FlowNode,
  x: number,
  y: number,
): string {
  const properties: JsonPath = [...node.path, "properties"];
  if (node.locationStyle === "location") {
    return setValue(
      text,
      [...properties, "UI_PROP_LOCATION"],
      `${number(x)} ${number(y)}`,
    );
  }
  return setValue(
    setValue(text, [...properties, "UI_PROP_XPOS"], number(x)),
    [...properties, "UI_PROP_YPOS"],
    number(y),
  );
}

export function renameNode(text: string, node: FlowNode, name: string): string {
  return setValue(text, [...node.path, "name"], name);
}

/** Change a program step's embedded code; undefined for any other step. */
export function setProgramCode(
  text: string,
  node: FlowNode,
  code: string,
): string | undefined {
  return node.code === undefined
    ? undefined
    : setValue(text, [...node.path, "arguments", "codeOptions", "code"], code);
}

// ---------------------------------------------------------------------------
// Program steps: add, connect, disconnect, delete

/** A program step as the notebook converter writes one. */
function programStep(
  kind: ProgramKind,
  id: string,
  position: { x: number; y: number },
  style: FlowNode["locationStyle"],
  priority: number,
): Record<string, unknown> {
  const properties: Record<string, string> = {
    UI_PROP_COLORGRP: "0",
    UI_PROP_IS_INPUT_EXPANDED: "false",
    UI_PROP_IS_OUTPUT_EXPANDED: "false",
    UI_PROP_NODE_DATA_ID: STEP_ID[kind],
    UI_PROP_NODE_DATA_MODIFIED_DATE: String(Date.now()),
    ...portLabels(IN_PORT),
    ...portLabels(OUT_PORT),
  };
  if (style === "location") {
    properties.UI_PROP_LOCATION = `${number(position.x)} ${number(position.y)}`;
  } else {
    properties.UI_PROP_XPOS = number(position.x);
    properties.UI_PROP_YPOS = number(position.y);
  }
  return {
    nodeType: "step",
    version: 1,
    id,
    name: STEP_NAME[kind],
    note: {
      version: 1,
      id: randomUUID(),
      name: null,
      description: null,
      properties: {
        UI_NOTE_PROP_HEIGHT: "0",
        UI_NOTE_PROP_IS_EXPANDED: "false",
        UI_NOTE_PROP_IS_STICKYNOTE: "false",
        UI_NOTE_PROP_WIDTH: "0",
      },
    },
    priority,
    properties,
    portMappings: [
      {
        mappingType: "tableStructure",
        portIndex: 0,
        portName: OUT_PORT,
        tableStructure: { columnDefinitions: null },
      },
    ],
    stepReference: {
      type: "uri",
      path: `/dataFlows/steps/${STEP_ID[kind]}`,
    },
    arguments: {
      codeOptions: {
        code: STARTER_CODE[kind],
        contentType: "embedded",
        logHTML: "",
        resultsHTML: "",
        variables: [inputVariable(), outputVariable()],
      },
    },
  };
}

function portLabels(port: string): Record<string, string> {
  const input = port === IN_PORT;
  return {
    [`UI_PROP_PORT_DESCRIPTION|${port}|0`]: input
      ? "Input tables"
      : "Output tables",
    [`UI_PROP_PORT_LABEL|${port}|0`]: input
      ? "Input table 1"
      : "Output table 1",
  };
}

const inputVariable = () => ({
  name: "_input1",
  value: { portIndex: 0, portName: IN_PORT, referenceType: "inputPort" },
});

const outputVariable = () => ({
  name: "_output1",
  value: {
    arguments: {},
    portIndex: 0,
    portName: OUT_PORT,
    referenceType: "outputPort",
  },
});

/** Add a program step to a lane at a position in the file's own coordinates. */
export function addProgramNode(
  text: string,
  lane: FlowLane,
  kind: ProgramKind,
  position: { x: number; y: number },
): EditResult {
  const id = randomUUID();
  const style = lane.nodes.some((n) => n.locationStyle === "location")
    ? "location"
    : "xy";
  const step = programStep(kind, id, position, style, lane.nodes.length);
  return {
    ok: true,
    text: insertValue(text, [...lane.path, "nodes"], id, step),
    id,
  };
}

/** Whether `from` leads to `to` along the lane's connections. */
function reaches(edges: FlowEdge[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop();
    if (id === to) {
      return true;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    edges.filter((e) => e.source === id).forEach((e) => stack.push(e.target));
  }
  return false;
}

/**
 * Connect the output of one program step to the input of another, as the
 * converter does: the first output port to the first input port, and no
 * connection that would make a loop.
 */
export function connectNodes(
  text: string,
  lane: FlowLane,
  sourceId: string,
  targetId: string,
): EditResult {
  const source = lane.nodes.find((n) => n.id === sourceId);
  const target = lane.nodes.find((n) => n.id === targetId);
  if (!source || !target) {
    return fail("missing");
  }
  if (source.id === target.id) {
    return fail("sameStep");
  }
  if (!isProgramNode(source) || !isProgramNode(target)) {
    return fail("notProgram");
  }
  if (lane.edges.some((e) => e.source === sourceId && e.target === targetId)) {
    return fail("exists");
  }
  if (
    lane.edges.some(
      (e) =>
        e.target === targetId &&
        e.targetPort.name === IN_PORT &&
        e.targetPort.index === 0,
    )
  ) {
    return fail("inputInUse");
  }
  if (reaches(lane.edges, targetId, sourceId)) {
    return fail("cycle");
  }
  for (const node of [source, target]) {
    const variables = valueAt(text, [
      ...node.path,
      "arguments",
      "codeOptions",
      "variables",
    ]);
    if (!Array.isArray(variables)) {
      return fail("unsupported");
    }
  }

  let out = text;
  // The ports the step's code reads and writes, and their labels.
  out = ensureVariable(out, target, "_input1", inputVariable());
  out = ensureVariable(out, source, "_output1", outputVariable());
  out = ensureProperties(out, target, portLabels(IN_PORT));
  out = ensureProperties(out, source, portLabels(OUT_PORT));
  out = insertValue(out, [...lane.path, "connections"], undefined, {
    sourcePort: { node: sourceId, portName: OUT_PORT, index: 0 },
    targetPort: { node: targetId, portName: IN_PORT, index: 0 },
  });
  return { ok: true, text: out };
}

function ensureVariable(
  text: string,
  node: FlowNode,
  name: string,
  variable: unknown,
): string {
  const path = [...node.path, "arguments", "codeOptions", "variables"];
  const variables = valueAt(text, path);
  if (
    Array.isArray(variables) &&
    !variables.some((v) => isRecord(v) && v.name === name)
  ) {
    return insertValue(text, path, undefined, variable);
  }
  return text;
}

function ensureProperties(
  text: string,
  node: FlowNode,
  wanted: Record<string, string>,
): string {
  let out = text;
  const existing = valueAt(text, [...node.path, "properties"]);
  const have = isRecord(existing) ? existing : {};
  for (const [key, value] of Object.entries(wanted)) {
    if (have[key] === undefined) {
      out = setValue(out, [...node.path, "properties", key], value);
    }
  }
  return out;
}

/**
 * Remove program steps and connections of one lane in one edit: the steps, the
 * connections that touch them, and any other connections named by their place
 * in the lane. Indexes are worked from the end so that each still names the
 * element it did.
 */
export function removeItems(
  text: string,
  lane: FlowLane,
  nodeIds: string[],
  edgeIndexes: number[],
): EditResult {
  const doomed = lane.nodes.filter((n) => nodeIds.includes(n.id));
  if (!doomed.every(isProgramNode)) {
    return fail("notProgram");
  }
  const gone = new Set(doomed.map((n) => n.id));
  const edges = new Set(
    lane.edges
      .filter(
        (e) =>
          edgeIndexes.includes(e.index) ||
          gone.has(e.source) ||
          gone.has(e.target),
      )
      .map((e) => e.index),
  );
  if (!doomed.length && !edges.size) {
    return fail("missing");
  }
  let out = text;
  for (const index of [...edges].sort((a, b) => b - a)) {
    out = removeValue(out, [...lane.path, "connections", index]);
  }
  const nodes = [...doomed].sort((a, b) => {
    const ka = a.path[a.path.length - 1];
    const kb = b.path[b.path.length - 1];
    return typeof ka === "number" && typeof kb === "number" ? kb - ka : 0;
  });
  for (const node of nodes) {
    out = removeValue(out, node.path);
  }
  return { ok: true, text: out };
}

/** Remove one connection of a lane. */
export function disconnectEdge(
  text: string,
  lane: FlowLane,
  edgeIndex: number,
): EditResult {
  return removeItems(text, lane, [], [edgeIndex]);
}

/** Delete program steps of a lane and the connections that touch them. */
export function deleteNodes(
  text: string,
  lane: FlowLane,
  ids: string[],
): EditResult {
  return removeItems(text, lane, ids, []);
}

// ---------------------------------------------------------------------------

/**
 * The smallest single replacement that turns `before` into `after`: what to
 * replace in `before`, and with what. For applying a change to an open
 * document without rewriting all of its text.
 */
export function replacement(
  before: string,
  after: string,
): { offset: number; length: number; content: string } | undefined {
  if (before === after) {
    return undefined;
  }
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) {
    start += 1;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (
    endBefore > start &&
    endAfter > start &&
    before[endBefore - 1] === after[endAfter - 1]
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return {
    offset: start,
    length: endBefore - start,
    content: after.slice(start, endAfter),
  };
}
