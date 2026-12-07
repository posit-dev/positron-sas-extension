// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The canvas of a SAS Studio flow (client/src/flows/FlowEditorProvider.ts).
// Swimlanes are groups; steps sit where SAS Studio stored them. Selecting a
// step shows its code. Unless the flow is read-only, steps can be moved and
// renamed, and SAS and Python program steps added, connected and deleted: each
// is sent to the provider as an operation on the flow's text, never as a new
// copy of the flow, so what the canvas does not show stays as it was.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  Background,
  Controls,
  Edge,
  Handle,
  Node,
  NodeProps,
  OnNodesChange,
  Position,
  ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type { ProgramKind } from "../flows/edit";
import type {
  FlowEditorLabels,
  FromFlowEditor,
  ToFlowEditor,
} from "../flows/editorTypes";
import { highlightCode } from "../flows/highlight";
import { FlowLane, FlowNode, parseFlow } from "../flows/model";
import type { FlowOperation } from "../flows/operations";

import "./FlowEditor.css";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const vscode = acquireVsCodeApi();
const send = (message: FromFlowEditor) => vscode.postMessage(message);

const NODE_WIDTH = 170;
const NODE_HEIGHT = 46;
const PADDING = 30;
const LANE_HEADER = 34;
const LANE_GAP = 40;
// SAS Studio draws a step as a small icon about 127 px from the next; a card
// with a name needs more room, so positions are spread by these factors.
const SPREAD_X = 1.6;
const SPREAD_Y = 1.3;
// Room left in a lane beyond its steps, to drag them into and add steps to.
const ROOM_X = 260;
const ROOM_Y = 100;
// SAS Studio's distance between steps, in its own units, for a step added.
const ADD_DISTANCE = 130;
const PROGRAM_KINDS = ["sas", "python"];

type Point = { x: number; y: number };
/** What is selected: a step, or a connection by its place in its lane. */
type Selection =
  | { kind: "step"; laneId: string; nodeId: string }
  | { kind: "edge"; laneId: string; index: number };

type StepData = {
  laneId: string;
  nodeId: string;
  title: string;
  kind: string;
  name: string;
  code?: string;
  hasCode: boolean;
  /** A SAS or Python program step, on a flow that can be changed. */
  program: boolean;
};
type EdgeData = { laneId: string; index: number; deletable: boolean };
type LaneData = { title: string };
type NoteData = { text: string };
type StepNodeType = Node<StepData, "step">;
type LaneNodeType = Node<LaneData, "lane">;
type NoteNodeType = Node<NoteData, "note">;
type CanvasNode = StepNodeType | LaneNodeType | NoteNodeType;

function StepNode({ data, selected }: NodeProps<StepNodeType>) {
  return (
    <div
      className={`flow-step flow-${data.kind}${selected ? " selected" : ""}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={data.program}
      />
      <div className="flow-step-kind">{data.title}</div>
      <div className="flow-step-name" title={data.name}>
        {data.name}
      </div>
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={data.program}
      />
    </div>
  );
}

function LaneNode({ data }: NodeProps<LaneNodeType>) {
  return <div className="flow-lane-title">{data.title}</div>;
}

function NoteNode({ data }: NodeProps<NoteNodeType>) {
  return <div className="flow-note">{data.text}</div>;
}

/** Tables have no code; every other step has some, its own or generated. */
const hasEditorCode = (data: StepData) =>
  data.kind !== "table" && data.kind !== "outputTable";

function isStepData(data: unknown): data is StepData {
  return typeof data === "object" && data !== null && "hasCode" in data;
}

const nodeTypes = { step: StepNode, lane: LaneNode, note: NoteNode };

function stepTitle(node: FlowNode, labels: FlowEditorLabels): string {
  switch (node.kind) {
    case "table":
      return labels.dataNode;
    case "outputTable":
      return labels.outputNode;
    default:
      return node.stepLabel ?? labels.unknownStep;
  }
}

function spread(lane: FlowLane): FlowLane {
  const move = <T extends { x: number; y: number }>(item: T): T => ({
    ...item,
    x: item.x * SPREAD_X,
    y: item.y * SPREAD_Y,
  });
  return { ...lane, nodes: lane.nodes.map(move), notes: lane.notes.map(move) };
}

/** The top left and bottom right of a lane's contents, in stored units. */
function bounds(lane: FlowLane) {
  const xs = [...lane.nodes.map((n) => n.x), ...lane.notes.map((n) => n.x)];
  const ys = [...lane.nodes.map((n) => n.y), ...lane.notes.map((n) => n.y)];
  const minX = xs.length ? Math.min(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxX = Math.max(
    minX,
    ...lane.nodes.map((n) => n.x + NODE_WIDTH),
    ...lane.notes.map((n) => n.x + n.width),
  );
  const maxY = Math.max(
    minY,
    ...lane.nodes.map((n) => n.y + NODE_HEIGHT),
    ...lane.notes.map((n) => n.y + n.height),
  );
  return { minX, minY, maxX, maxY };
}

/**
 * Where each lane's contents start, so that they sit inside the lane's group.
 * Taken once, when the flow is loaded, and kept: otherwise dragging the
 * leftmost step would move all the others.
 */
function originsOf(lanes: FlowLane[]): Record<string, Point> {
  const origins: Record<string, Point> = {};
  for (const lane of lanes) {
    const { minX, minY } = bounds(spread(lane));
    origins[lane.id] = { x: minX, y: minY };
  }
  return origins;
}

type Geometry = {
  origins: Record<string, Point>;
  /** Space above the steps of a lane: its title, when lanes have titles. */
  header: number;
};

/** A step's position inside its lane's group, from the position stored. */
const toCanvas = (stored: Point, origin: Point, header: number): Point => ({
  x: stored.x * SPREAD_X - origin.x + PADDING,
  y: stored.y * SPREAD_Y - origin.y + PADDING + header,
});

/** The position to store, from a step's position inside its lane's group. */
const toStored = (canvas: Point, origin: Point, header: number): Point => ({
  x: (canvas.x - PADDING + origin.x) / SPREAD_X,
  y: (canvas.y - PADDING - header + origin.y) / SPREAD_Y,
});

function layout(
  lanes: FlowLane[],
  showLaneTitles: boolean,
  labels: FlowEditorLabels,
  geometry: Geometry,
  editable: boolean,
): { nodes: CanvasNode[]; edges: Edge<EdgeData>[] } {
  const nodes: CanvasNode[] = [];
  const edges: Edge<EdgeData>[] = [];
  const header = showLaneTitles ? LANE_HEADER : 0;
  let top = 0;
  lanes.forEach((stored, laneIndex) => {
    const lane = spread(stored);
    const found = bounds(lane);
    const origin = geometry.origins[stored.id] ?? {
      x: found.minX,
      y: found.minY,
    };
    const width =
      Math.max(found.maxX, origin.x) -
      origin.x +
      PADDING * 2 +
      (editable ? ROOM_X : 0);
    const height =
      Math.max(found.maxY, origin.y) -
      origin.y +
      PADDING * 2 +
      header +
      (editable ? ROOM_Y : 0);
    const laneId = `lane:${laneIndex}`;
    if (showLaneTitles) {
      nodes.push({
        id: laneId,
        type: "lane",
        position: { x: 0, y: top },
        data: { title: lane.name || labels.swimlane },
        style: { width, height },
        draggable: false,
        selectable: false,
        className: "flow-lane",
      });
    }
    const place = (x: number, y: number) => {
      const at = toCanvas({ x, y }, origin, header);
      return { x: at.x, y: at.y + (showLaneTitles ? 0 : top) };
    };
    const parent = showLaneTitles ? { parentId: laneId } : {};
    for (const note of stored.notes) {
      nodes.push({
        id: `${laneIndex}:${note.id}`,
        type: "note",
        position: place(note.x, note.y),
        data: { text: note.text },
        style: { width: note.width, height: note.height },
        draggable: false,
        selectable: false,
        ...parent,
      });
    }
    for (const node of stored.nodes) {
      const program = editable && PROGRAM_KINDS.includes(node.kind);
      nodes.push({
        id: `${laneIndex}:${node.id}`,
        type: "step",
        position: place(node.x, node.y),
        data: {
          laneId: stored.id,
          nodeId: node.id,
          title: stepTitle(node, labels),
          kind: node.kind,
          name: node.name,
          code: node.code,
          hasCode: node.code !== undefined,
          program,
        },
        draggable: editable,
        ...(showLaneTitles
          ? { parentId: laneId, extent: "parent" as const }
          : {}),
      });
    }
    const programs = new Set(
      lane.nodes.filter((n) => PROGRAM_KINDS.includes(n.kind)).map((n) => n.id),
    );
    for (const edge of lane.edges) {
      edges.push({
        id: `${laneIndex}:${edge.id}`,
        source: `${laneIndex}:${edge.source}`,
        target: `${laneIndex}:${edge.target}`,
        data: {
          laneId: stored.id,
          index: edge.index,
          deletable:
            editable && programs.has(edge.source) && programs.has(edge.target),
        },
      });
    }
    top += height + LANE_GAP;
  });
  return { nodes, edges };
}

/** Generated SAS of a step: asked for, then arrived (without code if none). */
type StepCodeState = { loading: boolean; code?: string };

/** Code in the panel, coloured by the editor's theme colours (see the CSS). */
function Code(props: { code: string; language: "sas" | "python-or-r" }) {
  const html = useMemo(
    () => highlightCode(props.code, props.language),
    [props.code, props.language],
  );
  // The HTML is highlight.js output, in which all of the code is escaped.
  return (
    <pre>
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}

function GeneratedCode(props: {
  labels: FlowEditorLabels;
  state?: StepCodeState;
  onAsk: () => void;
}) {
  const { labels, state, onAsk } = props;
  if (!state) {
    return (
      <>
        <p>{labels.noCode}</p>
        <button className="flow-panel-button" onClick={onAsk}>
          {labels.generateStepCode}
        </button>
      </>
    );
  }
  if (state.loading) {
    return <p>{labels.generatingStepCode}</p>;
  }
  if (state.code === undefined) {
    return <p>{labels.noGeneratedCode}</p>;
  }
  return (
    <>
      <h4>{labels.generatedCode}</h4>
      <Code code={state.code} language="sas" />
    </>
  );
}

/** Positions say nothing of a step's generated code, so moving one keeps it. */
const codeKey = (text: string) =>
  text.replace(/"UI_PROP_(?:LOCATION|XPOS|YPOS)"\s*:\s*"[^"]*"/g, "");

function App() {
  const [stepCodes, setStepCodes] = useState<Record<string, StepCodeState>>({});
  const [text, setText] = useState<string>();
  const [fileName, setFileName] = useState("");
  const [labels, setLabels] = useState<FlowEditorLabels>();
  const [readOnly, setReadOnly] = useState(true);
  const [selection, setSelection] = useState<Selection>();
  const [origins, setOrigins] = useState<Record<string, Point>>({});
  // Where steps being dragged are, until the flow's text has their new place.
  const [dragged, setDragged] = useState<Record<string, Point>>({});
  const generatedFor = useRef("");

  const askForCode = (nodeId: string, quiet: boolean) => {
    setStepCodes((codes) => ({ ...codes, [nodeId]: { loading: true } }));
    send({ type: "stepCode", nodeId, quiet });
  };

  // A step without a program gets its generated SAS as soon as it is selected,
  // when the server can give it; otherwise the panel offers a button.
  const select = (data: StepData | undefined) => {
    setSelection(
      data
        ? { kind: "step", laneId: data.laneId, nodeId: data.nodeId }
        : undefined,
    );
    if (
      data &&
      !data.hasCode &&
      data.kind !== "table" &&
      data.kind !== "outputTable" &&
      !stepCodes[data.nodeId]
    ) {
      askForCode(data.nodeId, true);
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToFlowEditor>) => {
      const message = event.data;
      if (message.type === "init") {
        setText(message.text);
        setFileName(message.fileName);
        setLabels(message.labels);
        setReadOnly(message.readOnly);
        generatedFor.current = codeKey(message.text);
        const parsed = parseFlow(message.text);
        setOrigins(parsed.ok ? originsOf(parsed.flow.lanes) : {});
      } else if (message.type === "text") {
        setText(message.text);
        setDragged({});
        // A connection is named by its place, which a change may have moved.
        setSelection((now) => (now?.kind === "edge" ? undefined : now));
        const key = codeKey(message.text);
        if (key !== generatedFor.current) {
          generatedFor.current = key;
          setStepCodes({});
        }
      } else if (message.type === "select") {
        setSelection({
          kind: "step",
          laneId: message.laneId,
          nodeId: message.nodeId,
        });
      } else if (message.type === "stepCode") {
        setStepCodes((codes) => {
          // No code could be generated: back to the button, which asks again.
          if (message.unavailable) {
            const rest = { ...codes };
            delete rest[message.nodeId];
            return rest;
          }
          return {
            ...codes,
            [message.nodeId]: { loading: false, code: message.code },
          };
        });
      }
    };
    window.addEventListener("message", onMessage);
    send({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const result = useMemo(
    () => (text === undefined ? undefined : parseFlow(text)),
    [text],
  );
  const editable = !readOnly;
  const canvas = useMemo(
    () =>
      result?.ok && labels
        ? layout(
            result.flow.lanes,
            result.flow.swimlanes,
            labels,
            { origins, header: result.flow.swimlanes ? LANE_HEADER : 0 },
            editable,
          )
        : undefined,
    [result, labels, origins, editable],
  );
  const view = useMemo(
    () => ({
      nodes: (canvas?.nodes ?? []).map((node) => {
        const moved = dragged[node.id];
        const chosen =
          isStepData(node.data) &&
          selection?.kind === "step" &&
          selection.laneId === node.data.laneId &&
          selection.nodeId === node.data.nodeId;
        return moved || chosen !== (node.selected ?? false)
          ? { ...node, position: moved ?? node.position, selected: chosen }
          : node;
      }),
      edges: (canvas?.edges ?? []).map((edge) => ({
        ...edge,
        selected:
          selection?.kind === "edge" &&
          selection.laneId === edge.data?.laneId &&
          selection.index === edge.data?.index,
      })),
    }),
    [canvas, dragged, selection],
  );
  const selectedStep = useMemo(() => {
    if (selection?.kind !== "step") {
      return undefined;
    }
    for (const node of canvas?.nodes ?? []) {
      if (
        isStepData(node.data) &&
        node.data.laneId === selection.laneId &&
        node.data.nodeId === selection.nodeId
      ) {
        return node.data;
      }
    }
    return undefined;
  }, [canvas, selection]);
  const selectedEdge = useMemo(
    () =>
      selection?.kind === "edge"
        ? canvas?.edges.find(
            (e) =>
              e.data?.laneId === selection.laneId &&
              e.data?.index === selection.index,
          )
        : undefined,
    [canvas, selection],
  );

  const edit = (operation: FlowOperation) => send({ type: "edit", operation });
  const remove = useCallback(() => {
    if (selectedStep?.program) {
      send({
        type: "edit",
        operation: {
          type: "remove",
          laneId: selectedStep.laneId,
          nodeIds: [selectedStep.nodeId],
          edgeIndexes: [],
        },
      });
    } else if (selectedEdge?.data?.deletable) {
      send({
        type: "edit",
        operation: {
          type: "remove",
          laneId: selectedEdge.data.laneId,
          nodeIds: [],
          edgeIndexes: [selectedEdge.data.index],
        },
      });
    }
  }, [selectedStep, selectedEdge]);

  // Delete removes the selection, except while typing in a field.
  useEffect(() => {
    if (!editable) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement)
      ) {
        event.preventDefault();
        remove();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, remove]);

  /** Add a program step to the selected step's lane, after its last step. */
  const add = (kind: ProgramKind) => {
    const lanes = result?.ok ? result.flow.lanes : [];
    const lane = lanes.find((l) => l.id === selectedStep?.laneId) ?? lanes[0];
    if (!lane) {
      return;
    }
    const last = lane.nodes.reduce<FlowNode | undefined>(
      (a, n) => (!a || n.x > a.x ? n : a),
      undefined,
    );
    edit({
      type: "add",
      laneId: lane.id,
      kind,
      x: last ? last.x + ADD_DISTANCE : 40,
      y: last ? last.y : 40,
    });
  };

  const onNodesChange: OnNodesChange<CanvasNode> = (changes) => {
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        const position = change.position;
        setDragged((now) => ({ ...now, [change.id]: position }));
      }
    }
  };

  const onNodeDragStop = (node: Node) => {
    const original = canvas?.nodes.find((n) => n.id === node.id);
    if (!isStepData(node.data) || !original) {
      return;
    }
    const origin = origins[node.data.laneId] ?? { x: 0, y: 0 };
    const header = result?.ok && result.flow.swimlanes ? LANE_HEADER : 0;
    const at = node.position;
    // A click is not a move.
    if (
      Math.hypot(at.x - original.position.x, at.y - original.position.y) < 3
    ) {
      setDragged({});
      return;
    }
    // Without lane groups there is one lane at the top, so positions agree.
    const stored = toStored(at, origin, header);
    edit({
      type: "move",
      laneId: node.data.laneId,
      nodeId: node.data.nodeId,
      x: stored.x,
      y: stored.y,
    });
  };

  const dataOf = (id: string): StepData | undefined => {
    const data = canvas?.nodes.find((n) => n.id === id)?.data;
    return isStepData(data) ? data : undefined;
  };
  const sameLaneProgram = (source: string, target: string) => {
    const a = dataOf(source);
    const b = dataOf(target);
    return !!a && !!b && a.program && b.program && a.laneId === b.laneId;
  };

  if (!labels || !result) {
    return <div className="flow-message" />;
  }
  const empty =
    result.ok === true && result.flow.lanes.every((l) => !l.nodes.length);
  const hasLanes = result.ok === true && result.flow.lanes.length > 0;

  return (
    <div className="flow-editor">
      <div className="flow-toolbar">
        <span className="flow-file">{fileName}</span>
        {editable && (
          <>
            <button onClick={() => add("sas")} disabled={!hasLanes}>
              {labels.addSas}
            </button>
            <button onClick={() => add("python")} disabled={!hasLanes}>
              {labels.addPython}
            </button>
          </>
        )}
        <button onClick={() => send({ type: "run" })} disabled={!result.ok}>
          {labels.run}
        </button>
        <button
          onClick={() => send({ type: "showCode" })}
          disabled={!result.ok}
        >
          {labels.showCode}
        </button>
        <button onClick={() => send({ type: "formattedJson" })}>
          {labels.formattedJson}
        </button>
        <button onClick={() => send({ type: "openText" })}>
          {labels.openText}
        </button>
      </div>
      {result.ok === false ? (
        <div className="flow-message">
          <p>{labels.invalidFlow}</p>
          <pre>{result.error}</pre>
        </div>
      ) : empty ? (
        <div className="flow-message">{labels.emptyFlow}</div>
      ) : (
        <div className="flow-main">
          <div className="flow-canvas">
            <ReactFlow
              nodes={view.nodes}
              edges={view.edges}
              nodeTypes={nodeTypes}
              nodesDraggable={editable}
              nodesConnectable={editable}
              deleteKeyCode={null}
              zoomOnDoubleClick={false}
              fitView
              minZoom={0.1}
              proOptions={{ hideAttribution: true }}
              onNodesChange={onNodesChange}
              onNodeClick={(_, node) =>
                select(isStepData(node.data) ? node.data : undefined)
              }
              onNodeDragStart={(_, node) =>
                select(isStepData(node.data) ? node.data : undefined)
              }
              onNodeDragStop={(_, node) => onNodeDragStop(node)}
              isValidConnection={(c) =>
                c.source !== c.target && sameLaneProgram(c.source, c.target)
              }
              onConnect={(c) => {
                const source = dataOf(c.source);
                const target = dataOf(c.target);
                if (source && target && source.laneId === target.laneId) {
                  edit({
                    type: "connect",
                    laneId: source.laneId,
                    source: source.nodeId,
                    target: target.nodeId,
                  });
                }
              }}
              onEdgeClick={(_, edge) =>
                setSelection(
                  edge.data
                    ? {
                        kind: "edge",
                        laneId: edge.data.laneId,
                        index: edge.data.index,
                      }
                    : undefined,
                )
              }
              onNodeDoubleClick={(_, node) => {
                if (isStepData(node.data) && hasEditorCode(node.data)) {
                  send({ type: "openStepCode", nodeId: node.data.nodeId });
                }
              }}
              onPaneClick={() => setSelection(undefined)}
            >
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <aside className="flow-panel">
            {selectedEdge ? (
              editable && selectedEdge.data?.deletable ? (
                <button className="flow-panel-button" onClick={remove}>
                  {labels.deleteConnection}
                </button>
              ) : null
            ) : selectedStep ? (
              <>
                {editable ? (
                  <label className="flow-panel-name">
                    {labels.stepName}
                    <input
                      key={`${selectedStep.laneId}/${selectedStep.nodeId}/${selectedStep.name}`}
                      defaultValue={selectedStep.name}
                      onBlur={(event) => {
                        const name = event.currentTarget.value.trim();
                        if (name && name !== selectedStep.name) {
                          edit({
                            type: "rename",
                            laneId: selectedStep.laneId,
                            nodeId: selectedStep.nodeId,
                            name,
                          });
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.currentTarget.blur();
                        }
                      }}
                    />
                  </label>
                ) : (
                  <h3>{selectedStep.name}</h3>
                )}
                <div className="flow-panel-kind">{selectedStep.title}</div>
                <div className="flow-panel-buttons">
                  {hasEditorCode(selectedStep) && (
                    <button
                      className="flow-panel-button"
                      onClick={() =>
                        send({
                          type: "openStepCode",
                          nodeId: selectedStep.nodeId,
                        })
                      }
                    >
                      {labels.openInEditor}
                    </button>
                  )}
                  {selectedStep.program && (
                    <button className="flow-panel-button" onClick={remove}>
                      {labels.deleteStep}
                    </button>
                  )}
                </div>
                {selectedStep.hasCode ? (
                  <>
                    <h4>{labels.programCode}</h4>
                    <Code
                      code={selectedStep.code}
                      language={
                        selectedStep.kind === "python" ? "python-or-r" : "sas"
                      }
                    />
                  </>
                ) : selectedStep.kind === "table" ||
                  selectedStep.kind === "outputTable" ? (
                  <p>{labels.noTableCode}</p>
                ) : (
                  <GeneratedCode
                    labels={labels}
                    state={stepCodes[selectedStep.nodeId]}
                    onAsk={() => askForCode(selectedStep.nodeId, false)}
                  />
                )}
              </>
            ) : (
              <>
                <p>{labels.noSelection}</p>
                <p className="flow-panel-hint">
                  {editable ? labels.editHint : labels.readOnlyHint}
                </p>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
