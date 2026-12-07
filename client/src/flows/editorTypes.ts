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
}

export type ToFlowEditor =
  | { type: "init"; text: string; fileName: string; labels: FlowEditorLabels }
  | { type: "text"; text: string }
  | { type: "stepCode"; nodeId: string; code?: string };

export type FromFlowEditor =
  | { type: "ready" }
  | { type: "run" }
  | { type: "showCode" }
  | { type: "formattedJson" }
  | { type: "openText" }
  | { type: "stepCode"; nodeId: string };
