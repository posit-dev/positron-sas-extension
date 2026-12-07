// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What a step opens as in an editor, and the name of that document. No vscode
// import: the document provider (stepDocuments.ts) does the I/O around this.
import { FlowNode, parseFlow } from "./model";

export type StepSource =
  /** A program step: its own code. */
  | { type: "program"; node: FlowNode; code: string }
  /** A built-in step: SAS Studio generates its code from the settings. */
  | { type: "generated"; node: FlowNode }
  /** A table has no code; an unreadable flow or unknown node has none either. */
  | { type: "none"; node?: FlowNode };

export function stepSource(flowText: string, nodeId: string): StepSource {
  const parsed = parseFlow(flowText);
  if (parsed.ok === false) {
    return { type: "none" };
  }
  for (const lane of parsed.flow.lanes) {
    const node = lane.nodes.find((n) => n.id === nodeId);
    if (!node) {
      continue;
    }
    if (node.code !== undefined) {
      return { type: "program", node, code: node.code };
    }
    return node.kind === "table" || node.kind === "outputTable"
      ? { type: "none", node }
      : { type: "generated", node };
  }
  return { type: "none" };
}

/**
 * The language of a program step's code. SAS Studio uses one step for Python
 * and R, so the code decides; generated code is always SAS.
 */
export function programLanguage(
  node: FlowNode,
  code: string,
): "sas" | "python" | "r" {
  if (node.kind !== "python") {
    return "sas";
  }
  const looksPython =
    /^\s*(import|from)\s+\w|^\s*def\s+\w+\s*\(|^\s*class\s+\w+/m;
  const looksR = /<-|\blibrary\s*\(|\bfunction\s*\(|%>%|\bdata\.frame\s*\(/;
  return looksR.test(code) && !looksPython.test(code) ? "r" : "python";
}

const EXTENSION = { sas: "sas", python: "py", r: "R" };

/** A tab-friendly file name; the extension makes the editor pick the language. */
export function stepFileName(
  name: string,
  language: "sas" | "python" | "r",
): string {
  const base =
    name
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "step";
  // A step named after its file ("Import.py") keeps that one extension.
  const extension = EXTENSION[language];
  return base.toLowerCase().endsWith(`.${extension.toLowerCase()}`)
    ? base
    : `${base}.${extension}`;
}

/** The query of a step document's URI: which flow, which node. */
export function stepQuery(flowUri: string, nodeId: string): string {
  return new URLSearchParams({ flow: flowUri, node: nodeId }).toString();
}

export function parseStepQuery(
  query: string,
): { flowUri: string; nodeId: string } | undefined {
  const params = new URLSearchParams(query);
  const flowUri = params.get("flow");
  const nodeId = params.get("node");
  return flowUri && nodeId ? { flowUri, nodeId } : undefined;
}
