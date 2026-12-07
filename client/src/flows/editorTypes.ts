// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Messages between the flow viewer (FlowEditorProvider.ts) and its webview
// (webview/FlowEditor.tsx). No vscode import: the webview bundles this file.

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
}

export type ToFlowEditor =
  | { type: "init"; text: string; fileName: string; labels: FlowEditorLabels }
  | { type: "text"; text: string }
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
  | { type: "openStepCode"; nodeId: string }
  | {
      type: "stepCode";
      nodeId: string;
      /** Ask without telling the user about a missing connection. */
      quiet?: boolean;
    };
