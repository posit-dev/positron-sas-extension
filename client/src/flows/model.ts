// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A read-only view of a SAS Studio flow (.flw). The format is not documented;
// this reads what SAS Studio writes (version 4) and what the notebook
// converter writes (version 2), and ignores everything it does not know. It
// never throws on unexpected fields and never changes the text it reads.
//
// Both formats keep nodes in an object keyed by id. A flow is either flat
// (steps directly in the flow) or a set of swimlanes, each holding a nested
// flow under dataFlowAndBindings.dataFlow.

export type NodeKind =
  | "sas"
  | "python"
  | "query"
  | "calculateColumns"
  | "branchRows"
  | "manageColumns"
  | "export"
  | "table"
  | "outputTable"
  | "unknown";

/** A place in the flow's JSON: object keys and array indexes from the root. */
export type JsonPath = (string | number)[];

export interface FlowNode {
  id: string;
  /** Where the node's object is in the flow's JSON. */
  path: JsonPath;
  /** How the file stores the position: "x y" in one string, or x and y apart. */
  locationStyle: "location" | "xy";
  kind: NodeKind;
  /** The step's own name in SAS Studio, e.g. "Python Program". */
  stepLabel?: string;
  /** The name the author gave the node. */
  name: string;
  x: number;
  y: number;
  /** Embedded program code, for program steps. */
  code?: string;
  /** The node type as written, when it is not one this view knows. */
  nodeType?: string;
}

export interface FlowPort {
  name: string;
  index: number;
}

export interface FlowEdge {
  id: string;
  /** The place in the lane's connections array. */
  index: number;
  source: string;
  target: string;
  sourcePort: FlowPort;
  targetPort: FlowPort;
}

export interface FlowNote {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLane {
  id: string;
  /** The flow object that holds this lane's nodes and connections. */
  path: JsonPath;
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  notes: FlowNote[];
}

export interface ParsedFlow {
  name: string;
  version?: number;
  /** A flat flow has one lane that is not a swimlane in the file. */
  swimlanes: boolean;
  lanes: FlowLane[];
}

export type ParseResult =
  { ok: true; flow: ParsedFlow } | { ok: false; error: string };

type Dict = Record<string, unknown>;

/** Steps SAS Studio ships, by the id in a node's stepReference. */
const KNOWN_STEPS: Record<string, { kind: NodeKind; label: string }> = {
  "a7190700-f59c-4a94-afe2-214ce639fcde": { kind: "sas", label: "SAS Program" },
  "ab59f8c4-af9a-4608-a5d5-a8365357bb99": {
    kind: "python",
    label: "Python Program",
  },
  "c072ab75-0a02-4aa1-acf3-63fe9c17a711": { kind: "query", label: "Query" },
  "32925769-6fac-4ce6-b2d9-7278526fccfd": {
    kind: "calculateColumns",
    label: "Calculate Columns",
  },
  "68e987dd-bf9c-4f04-967c-e2bad96348b9": {
    kind: "branchRows",
    label: "Branch Rows",
  },
  "c1b50be2-5bb9-4216-ab9c-1105e16632ef": {
    kind: "manageColumns",
    label: "Manage Columns",
  },
  "da1549ad-a598-4600-9459-97a9f26d07fc": { kind: "export", label: "Export" },
};

const NODE_SPACING = 150;
const DEFAULT_Y = 75;

function isRecord(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

interface Entry {
  node: Dict;
  /** The key in an object of nodes, or the index in an array of them. */
  key: string | number;
}

/** The nodes of a flow: an object keyed by id (an array is read too). */
function nodeEntries(nodes: unknown): Entry[] {
  if (Array.isArray(nodes)) {
    return nodes.flatMap((node, key) =>
      isRecord(node) ? [{ node, key }] : [],
    );
  }
  return isRecord(nodes)
    ? Object.entries(nodes).flatMap(([key, node]) =>
        isRecord(node) ? [{ node, key }] : [],
      )
    : [];
}

/** "x y" in SAS Studio flows; separate x and y in converter flows. */
function position(
  properties: unknown,
  index: number,
): { x: number; y: number } {
  const props = isRecord(properties) ? properties : {};
  const location = str(props.UI_PROP_LOCATION)?.trim().split(/\s+/);
  const lx = num(location?.[0]);
  const ly = num(location?.[1]);
  if (lx !== undefined && ly !== undefined) {
    return { x: lx, y: ly };
  }
  return {
    x: num(props.UI_PROP_XPOS) ?? index * NODE_SPACING,
    y: num(props.UI_PROP_YPOS) ?? DEFAULT_Y,
  };
}

function stepIdOf(node: Dict): string | undefined {
  const path = isRecord(node.stepReference)
    ? str(node.stepReference.path)
    : undefined;
  return path?.split("/").filter(Boolean).pop();
}

function codeOf(node: Dict): string | undefined {
  const args = isRecord(node.arguments) ? node.arguments : {};
  const options = isRecord(args.codeOptions) ? args.codeOptions : {};
  const contentType = str(options.contentType);
  return contentType === undefined || contentType === "embedded"
    ? str(options.code)
    : undefined;
}

function toNode(
  { node, key }: Entry,
  index: number,
  nodesPath: JsonPath,
): FlowNode {
  const id = str(node.id) ?? `node-${index}`;
  const name = str(node.name) ?? "";
  const nodeType = str(node.nodeType);
  const { x, y } = position(node.properties, index);
  const path = [...nodesPath, key];
  const props = isRecord(node.properties) ? node.properties : {};
  const locationStyle =
    props.UI_PROP_LOCATION === undefined &&
    (props.UI_PROP_XPOS !== undefined || props.UI_PROP_YPOS !== undefined)
      ? "xy"
      : "location";
  if (nodeType === "table" || nodeType === "outputTable") {
    return { id, path, locationStyle, kind: nodeType, name, x, y };
  }
  if (nodeType === "step") {
    const known = KNOWN_STEPS[stepIdOf(node) ?? ""];
    const code = codeOf(node);
    return {
      id,
      path,
      locationStyle,
      kind: known?.kind ?? "unknown",
      stepLabel: known?.label,
      name,
      x,
      y,
      ...(code === undefined ? {} : { code }),
    };
  }
  return {
    id,
    path,
    locationStyle,
    kind: "unknown",
    name,
    x,
    y,
    nodeType: nodeType ?? "?",
  };
}

function toEdges(connections: unknown, ids: Set<string>): FlowEdge[] {
  if (!Array.isArray(connections)) {
    return [];
  }
  const edges: FlowEdge[] = [];
  connections.forEach((connection, index) => {
    if (!isRecord(connection)) {
      return;
    }
    const from = isRecord(connection.sourcePort) ? connection.sourcePort : {};
    const to = isRecord(connection.targetPort) ? connection.targetPort : {};
    const source = str(from.node);
    const target = str(to.node);
    if (source && target && ids.has(source) && ids.has(target)) {
      edges.push({
        id: `edge-${index}`,
        index,
        source,
        target,
        sourcePort: {
          name: str(from.portName) ?? "",
          index: typeof from.index === "number" ? from.index : 0,
        },
        targetPort: {
          name: str(to.portName) ?? "",
          index: typeof to.index === "number" ? to.index : 0,
        },
      });
    }
  });
  return edges;
}

function toNotes(notes: unknown): FlowNote[] {
  if (!Array.isArray(notes)) {
    return [];
  }
  return notes.filter(isRecord).map((note, index) => {
    const props = isRecord(note.properties) ? note.properties : {};
    const size = str(props.UI_PROP_NOTE_DIMENSIONS)?.trim().split(/\s+/);
    return {
      id: str(note.id) || `note-${index}`,
      text: str(note.description) ?? "",
      ...position(props, index),
      width: num(size?.[0]) ?? 200,
      height: num(size?.[1]) ?? 100,
    };
  });
}

function toLane(
  flow: Dict,
  id: string,
  name: string,
  entries: Entry[],
  path: JsonPath,
): FlowLane {
  const flowNodes = entries.map((entry, index) =>
    toNode(entry, index, [...path, "nodes"]),
  );
  return {
    id,
    path,
    name,
    nodes: flowNodes,
    edges: toEdges(flow.connections, new Set(flowNodes.map((n) => n.id))),
    notes: toNotes(flow.stickyNotes),
  };
}

/** The flow nested in a swimlane node, if it is one. */
function nestedFlow(node: Dict): Dict | undefined {
  const bindings = node.dataFlowAndBindings;
  return isRecord(bindings) && isRecord(bindings.dataFlow)
    ? bindings.dataFlow
    : undefined;
}

export function parseFlow(text: string): ParseResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (!isRecord(root) || root.nodes === undefined) {
    return { ok: false, error: "Not a SAS Studio flow: it has no nodes." };
  }

  const top = nodeEntries(root.nodes);
  const lanes: FlowLane[] = [];
  const loose: Entry[] = [];
  top.forEach((entry, index) => {
    const { node, key } = entry;
    const nested = nestedFlow(node);
    if (nested) {
      lanes.push(
        toLane(
          nested,
          str(node.id) ?? `lane-${index}`,
          str(node.name) ?? "",
          nodeEntries(nested.nodes),
          ["nodes", key, "dataFlowAndBindings", "dataFlow"],
        ),
      );
    } else {
      loose.push(entry);
    }
  });

  const name = str(root.name) ?? "";
  const swimlanes = lanes.length > 0;
  if (loose.length > 0 || lanes.length === 0) {
    // Steps directly in the flow: a flat flow, or steps beside swimlanes.
    lanes.unshift(toLane(root, "flow", name, loose, []));
  }
  return {
    ok: true,
    flow: {
      name,
      version: typeof root.version === "number" ? root.version : undefined,
      swimlanes,
      lanes,
    },
  };
}
