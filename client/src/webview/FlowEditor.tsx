// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The read-only canvas of a SAS Studio flow (client/src/flows/
// FlowEditorProvider.ts). Swimlanes are groups; steps sit where SAS Studio
// stored them. Selecting a step shows its program code.
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  Background,
  Controls,
  Edge,
  Handle,
  Node,
  NodeProps,
  Position,
  ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type {
  FlowEditorLabels,
  FromFlowEditor,
  ToFlowEditor,
} from "../flows/editorTypes";
import { highlightCode } from "../flows/highlight";
import { FlowLane, FlowNode, parseFlow } from "../flows/model";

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

type StepData = {
  nodeId: string;
  title: string;
  kind: string;
  name: string;
  code?: string;
  hasCode: boolean;
};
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
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="flow-step-kind">{data.title}</div>
      <div className="flow-step-name" title={data.name}>
        {data.name}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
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

/** Where a lane's contents start, so everything sits inside its group. */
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

function layout(
  lanes: FlowLane[],
  showLaneTitles: boolean,
  labels: FlowEditorLabels,
): { nodes: CanvasNode[]; edges: Edge[] } {
  const nodes: CanvasNode[] = [];
  const edges: Edge[] = [];
  const header = showLaneTitles ? LANE_HEADER : 0;
  let top = 0;
  lanes.forEach((stored, laneIndex) => {
    const lane = spread(stored);
    const { minX, minY, maxX, maxY } = bounds(lane);
    const width = maxX - minX + PADDING * 2;
    const height = maxY - minY + PADDING * 2 + header;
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
    const place = (x: number, y: number) => ({
      x: x - minX + PADDING,
      y: y - minY + PADDING + header + (showLaneTitles ? 0 : top),
    });
    const parent = showLaneTitles ? { parentId: laneId } : {};
    for (const note of lane.notes) {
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
    for (const node of lane.nodes) {
      nodes.push({
        id: `${laneIndex}:${node.id}`,
        type: "step",
        position: place(node.x, node.y),
        data: {
          nodeId: node.id,
          title: stepTitle(node, labels),
          kind: node.kind,
          name: node.name,
          code: node.code,
          hasCode: node.code !== undefined,
        },
        draggable: false,
        ...parent,
      });
    }
    for (const edge of lane.edges) {
      edges.push({
        id: `${laneIndex}:${edge.id}`,
        source: `${laneIndex}:${edge.source}`,
        target: `${laneIndex}:${edge.target}`,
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

function App() {
  const [stepCodes, setStepCodes] = useState<Record<string, StepCodeState>>({});
  const [text, setText] = useState<string>();
  const [fileName, setFileName] = useState("");
  const [labels, setLabels] = useState<FlowEditorLabels>();
  const [selected, setSelected] = useState<StepData>();

  const askForCode = (nodeId: string, quiet: boolean) => {
    setStepCodes((codes) => ({ ...codes, [nodeId]: { loading: true } }));
    send({ type: "stepCode", nodeId, quiet });
  };

  // A step without a program gets its generated SAS as soon as it is selected,
  // when the server can give it; otherwise the panel offers a button.
  const select = (data: StepData | undefined) => {
    setSelected(data);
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
      } else if (message.type === "text") {
        setText(message.text);
        setSelected(undefined);
        setStepCodes({});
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
  const canvas = useMemo(
    () =>
      result?.ok && labels
        ? layout(result.flow.lanes, result.flow.swimlanes, labels)
        : undefined,
    [result, labels],
  );

  if (!labels || !result) {
    return <div className="flow-message" />;
  }
  const empty =
    result.ok === true && result.flow.lanes.every((l) => !l.nodes.length);

  return (
    <div className="flow-editor">
      <div className="flow-toolbar">
        <span className="flow-file">{fileName}</span>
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
              nodes={canvas?.nodes ?? []}
              edges={canvas?.edges ?? []}
              nodeTypes={nodeTypes}
              nodesDraggable={false}
              nodesConnectable={false}
              zoomOnDoubleClick={false}
              fitView
              minZoom={0.1}
              proOptions={{ hideAttribution: true }}
              onNodeClick={(_, node) =>
                select(isStepData(node.data) ? node.data : undefined)
              }
              onNodeDoubleClick={(_, node) => {
                if (isStepData(node.data) && hasEditorCode(node.data)) {
                  send({ type: "openStepCode", nodeId: node.data.nodeId });
                }
              }}
              onPaneClick={() => setSelected(undefined)}
            >
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <aside className="flow-panel">
            {selected ? (
              <>
                <h3>{selected.name}</h3>
                <div className="flow-panel-kind">{selected.title}</div>
                {hasEditorCode(selected) && (
                  <button
                    className="flow-panel-button flow-panel-open"
                    onClick={() =>
                      send({ type: "openStepCode", nodeId: selected.nodeId })
                    }
                  >
                    {labels.openInEditor}
                  </button>
                )}
                {selected.hasCode ? (
                  <>
                    <h4>{labels.programCode}</h4>
                    <Code
                      code={selected.code}
                      language={
                        selected.kind === "python" ? "python-or-r" : "sas"
                      }
                    />
                  </>
                ) : selected.kind === "table" ||
                  selected.kind === "outputTable" ? (
                  <p>{labels.noTableCode}</p>
                ) : (
                  <GeneratedCode
                    labels={labels}
                    state={stepCodes[selected.nodeId]}
                    onAsk={() => askForCode(selected.nodeId, false)}
                  />
                )}
              </>
            ) : (
              <p>{labels.noSelection}</p>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
