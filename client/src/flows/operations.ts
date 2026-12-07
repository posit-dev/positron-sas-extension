// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What the flow viewer asks for when the user edits the diagram, applied to
// the flow's text. The editor sends these by lane id and node id, so a request
// that has gone stale (the text changed meanwhile) finds nothing instead of
// the wrong step. No vscode import.
import {
  EditResult,
  ProgramKind,
  addProgramNode,
  connectNodes,
  moveNode,
  removeItems,
  renameNode,
} from "./edit";
import { parseFlow } from "./model";

export type FlowOperation =
  | { type: "move"; laneId: string; nodeId: string; x: number; y: number }
  | { type: "rename"; laneId: string; nodeId: string; name: string }
  | { type: "add"; laneId: string; kind: ProgramKind; x: number; y: number }
  | { type: "connect"; laneId: string; source: string; target: string }
  | {
      type: "remove";
      laneId: string;
      nodeIds: string[];
      edgeIndexes: number[];
    };

export function performEdit(text: string, op: FlowOperation): EditResult {
  const parsed = parseFlow(text);
  if (parsed.ok === false) {
    return { ok: false, reason: "missing" };
  }
  const lane = parsed.flow.lanes.find((l) => l.id === op.laneId);
  if (!lane) {
    return { ok: false, reason: "missing" };
  }
  switch (op.type) {
    case "move":
    case "rename": {
      const node = lane.nodes.find((n) => n.id === op.nodeId);
      if (!node) {
        return { ok: false, reason: "missing" };
      }
      return {
        ok: true,
        text:
          op.type === "move"
            ? moveNode(text, node, Math.max(0, op.x), Math.max(0, op.y))
            : renameNode(text, node, op.name),
      };
    }
    case "add":
      return addProgramNode(text, lane, op.kind, {
        x: Math.max(0, op.x),
        y: Math.max(0, op.y),
      });
    case "connect":
      return connectNodes(text, lane, op.source, op.target);
    case "remove":
      return removeItems(text, lane, op.nodeIds, op.edgeIndexes);
  }
}
