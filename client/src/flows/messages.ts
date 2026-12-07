// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { l10n } from "vscode";

import type { EditFailure } from "./edit";
import type { FlowEditorLabels } from "./editorTypes";

export const FlowMessages = {
  FormattedJsonUnavailable: l10n.t("Could not read the flow to format it."),
  StepNeedsViya: l10n.t(
    "/* Connect to SAS Viya to generate the SAS code of this step. */",
  ),
  StepNoGeneratedCode: l10n.t(
    "/* SAS Studio's generated code has nothing for this step. */",
  ),
  NoStepCode: l10n.t("This step has no code to open."),
  EditFailed: {
    unsupported: l10n.t("This step cannot be connected here."),
    notProgram: l10n.t(
      "Only SAS and Python program steps can be connected or deleted here. Use SAS Studio for other steps.",
    ),
    sameStep: l10n.t("A step cannot be connected to itself."),
    exists: l10n.t("These steps are already connected."),
    inputInUse: l10n.t("The input of that step is already connected."),
    cycle: l10n.t("That connection would make the flow loop back on itself."),
    missing: l10n.t("The flow has changed. Try again."),
  } satisfies Record<EditFailure, string>,
  EditNotApplied: l10n.t("The flow could not be changed."),
  NoFlowSelected: l10n.t("Open a SAS Studio flow (.flw) first."),
};

export const EditorLabelText: FlowEditorLabels = {
  run: l10n.t("Run as Background Job"),
  showCode: l10n.t("Show Generated SAS Code"),
  formattedJson: l10n.t("Formatted JSON"),
  openText: l10n.t("Open as Text"),
  programCode: l10n.t("Program code"),
  noCode: l10n.t(
    "This step has no program of its own. SAS Studio generates its SAS code from the step's settings.",
  ),
  noTableCode: l10n.t("A table has no code."),
  noSelection: l10n.t("Select a step to see its code."),
  invalidFlow: l10n.t("This file is not a flow this view can read."),
  emptyFlow: l10n.t("This flow has no steps."),
  swimlane: l10n.t("Swimlane"),
  dataNode: l10n.t("Table"),
  outputNode: l10n.t("Output table"),
  unknownStep: l10n.t("Other step"),
  generateStepCode: l10n.t("Show generated SAS"),
  generatingStepCode: l10n.t("Generating SAS..."),
  generatedCode: l10n.t("Generated SAS code"),
  openInEditor: l10n.t("Open in editor"),
  addSas: l10n.t("Add SAS Program"),
  addPython: l10n.t("Add Python Program"),
  stepName: l10n.t("Name"),
  deleteStep: l10n.t("Delete step"),
  deleteConnection: l10n.t("Delete connection"),
  editHint: l10n.t(
    "Drag a step to move it, and drag from its right handle to another program step to connect them. Delete removes the selection. Only SAS and Python program steps can be added, connected and deleted here; edit other steps in SAS Studio.",
  ),
  readOnlyHint: l10n.t("This flow is read-only."),
  noGeneratedCode: l10n.t(
    "The generated code has nothing for this step, or it could not be generated.",
  ),
};
