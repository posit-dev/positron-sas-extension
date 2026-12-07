// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Messages between the flow viewer (FlowEditorProvider.ts) and its webview
// (webview/FlowEditor.tsx). No vscode import: the webview bundles this file.
import type { FlowOperation } from "./operations";

export interface FlowEditorLabels {
  run: string;
  showCode: string;
  formattedJson: string;
  openText: string;
  programCode: string;
  noCode: string;
  noTableCode: string;
  noSelection: string;
  invalidFlow: string;
  emptyFlow: string;
  swimlane: string;
  dataNode: string;
  outputNode: string;
  unknownStep: string;
  generateStepCode: string;
  generatingStepCode: string;
  generatedCode: string;
  noGeneratedCode: string;
  openInEditor: string;
  addSas: string;
  addPython: string;
  stepName: string;
  deleteStep: string;
  deleteConnection: string;
  editHint: string;
  readOnlyHint: string;
}

export type ToFlowEditor =
  | {
      type: "init";
      text: string;
      fileName: string;
      labels: FlowEditorLabels;
      /** The flow cannot be saved (a read-only file system): view only. */
      readOnly: boolean;
    }
  | { type: "text"; text: string }
  /** Select a step, such as the one just added. */
  | { type: "select"; laneId: string; nodeId: string }
  | {
      type: "stepCode";
      nodeId: string;
      code?: string;
      /** The code could not be generated (no connection, or an error). */
      unavailable?: boolean;
    };

export type FromFlowEditor =
  | { type: "ready" }
  | { type: "run" }
  | { type: "showCode" }
  | { type: "formattedJson" }
  | { type: "openText" }
  | { type: "edit"; operation: FlowOperation }
  | { type: "openStepCode"; nodeId: string }
  | {
      type: "stepCode";
      nodeId: string;
      /** Ask without telling the user about a missing connection. */
      quiet?: boolean;
    };
