// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// SAS Studio flow (.flw) viewing: the read-only canvas, and the flow as
// formatted JSON. SAS Studio writes a flow as one long line, which no one can
// read in a text editor.
import {
  Disposable,
  EventEmitter,
  ExtensionContext,
  TextDocumentContentProvider,
  Uri,
  ViewColumn,
  commands,
  window,
  workspace,
} from "vscode";

import { resourceUriOf } from "../backgroundJobs/code";
import {
  FLOW_EDITOR_VIEW_TYPE,
  FlowEditorProvider,
} from "./FlowEditorProvider";
import { FlowMessages } from "./messages";
import { ProgramDocuments } from "./programDocuments";
import { StepDocuments } from "./stepDocuments";

export const FLOW_JSON_SCHEME = "sasFlowJson";

/** The flow's JSON with indentation; text that is not JSON is left as it is. */
export function formatFlowJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2) + "\n";
  } catch {
    return text;
  }
}

/**
 * Read-only documents with a flow's JSON formatted. They follow the source
 * document, and the flow's file is never rewritten.
 */
export class FlowJsonDocuments
  implements TextDocumentContentProvider, Disposable
{
  private readonly changed = new EventEmitter<Uri>();
  readonly onDidChange = this.changed.event;
  private readonly disposables: Disposable[];

  constructor() {
    this.disposables = [
      workspace.registerTextDocumentContentProvider(FLOW_JSON_SCHEME, this),
      workspace.onDidChangeTextDocument((event) => {
        if (!event.contentChanges.length) {
          return;
        }
        const formatted = this.uriFor(event.document.uri).toString();
        if (
          workspace.textDocuments.some((d) => d.uri.toString() === formatted)
        ) {
          this.changed.fire(Uri.parse(formatted));
        }
      }),
      this.changed,
    ];
  }

  /** The formatted document of a flow. The query holds the flow's own URI. */
  uriFor(source: Uri): Uri {
    const name = source.path.split("/").pop() || "flow";
    return Uri.from({
      scheme: FLOW_JSON_SCHEME,
      path: `/${name}.json`,
      query: source.toString(),
    });
  }

  async provideTextDocumentContent(uri: Uri): Promise<string> {
    const source = Uri.parse(uri.query);
    const open = workspace.textDocuments.find(
      (d) => d.uri.toString() === source.toString(),
    );
    if (open) {
      return formatFlowJson(open.getText());
    }
    try {
      const bytes = await workspace.fs.readFile(source);
      return formatFlowJson(new TextDecoder().decode(bytes));
    } catch {
      return FlowMessages.FormattedJsonUnavailable;
    }
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

export function registerFlowViewer(context: ExtensionContext): void {
  const documents = new FlowJsonDocuments();
  const steps = new StepDocuments();
  const programs = new ProgramDocuments();
  context.subscriptions.push(
    documents,
    steps,
    programs,
    commands.registerCommand(
      "SAS.flow.openStepCode",
      async (flow?: unknown, nodeId?: string) => {
        const source = resourceUriOf(flow);
        if (!source || !nodeId) {
          return;
        }
        // A program step is a file whose saving writes the code back into the
        // flow, where the flow can be changed; any other step is read-only.
        const writable =
          workspace.fs.isWritableFileSystem(source.scheme) !== false;
        const uri =
          (writable ? await programs.uriFor(source, nodeId) : undefined) ??
          (await steps.uriFor(source, nodeId));
        if (!uri) {
          window.showInformationMessage(FlowMessages.NoStepCode);
          return;
        }
        // A preview editor, so each step replaces the last one, and the focus
        // stays on the diagram.
        await window.showTextDocument(await workspace.openTextDocument(uri), {
          viewColumn: ViewColumn.Beside,
          preview: true,
          preserveFocus: true,
        });
      },
    ),
    FlowEditorProvider.register(context),
    commands.registerCommand("SAS.flow.openViewer", async (flow?: unknown) => {
      const source =
        resourceUriOf(flow) ?? window.activeTextEditor?.document.uri;
      if (!source) {
        window.showInformationMessage(FlowMessages.NoFlowSelected);
        return;
      }
      // Named explicitly: a flow in SAS Content has no .flw in its URI, so
      // the editor's file pattern would not offer it there.
      await commands.executeCommand(
        "vscode.openWith",
        source,
        FLOW_EDITOR_VIEW_TYPE,
      );
    }),
    commands.registerCommand(
      "SAS.flow.openFormattedJson",
      async (flow?: unknown) => {
        const source =
          resourceUriOf(flow) ?? window.activeTextEditor?.document.uri;
        if (!source) {
          window.showInformationMessage(FlowMessages.NoFlowSelected);
          return;
        }
        const document = await workspace.openTextDocument(
          documents.uriFor(source),
        );
        await window.showTextDocument(document, {
          viewColumn: ViewColumn.Beside,
          preview: true,
          preserveFocus: true,
        });
      },
    ),
  );
}
