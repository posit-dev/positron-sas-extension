// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A canvas for a SAS Studio flow (.flw). It is a custom text editor, so
// Reopen Editor With... > Text Editor shows the same document. The flow is
// drawn from the document's text, and a change made in the text editor shows
// up here. Edits made on the canvas are applied to the document as minimal text
// edits (operations.ts), so the rest of the flow stays byte for byte as SAS
// Studio wrote it, and undo, redo and save work as in any text editor.
import {
  CustomTextEditorProvider,
  Disposable,
  ExtensionContext,
  FilePermission,
  TextDocument,
  Uri,
  WebviewPanel,
  commands,
  window,
  workspace,
} from "vscode";

import { randomBytes } from "crypto";

import { replaceDocumentText } from "./documentEdit";
import type { FromFlowEditor, ToFlowEditor } from "./editorTypes";
import { EditorLabelText, FlowMessages } from "./messages";
import { FlowOperation, performEdit } from "./operations";
import { stepCodeOf } from "./stepCode";

export const FLOW_EDITOR_VIEW_TYPE = "SAS.flow.editor";

export class FlowEditorProvider implements CustomTextEditorProvider {
  static register(context: ExtensionContext): Disposable {
    return window.registerCustomEditorProvider(
      FLOW_EDITOR_VIEW_TYPE,
      new FlowEditorProvider(context.extensionUri),
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      },
    );
  }

  constructor(private readonly extensionUri: Uri) {}

  async resolveCustomTextEditor(
    document: TextDocument,
    panel: WebviewPanel,
  ): Promise<void> {
    const distUri = Uri.joinPath(
      this.extensionUri,
      "client",
      "dist",
      "webview",
    );
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [distUri],
    };
    panel.webview.html = this.html(panel, distUri);

    const post = (message: ToFlowEditor) => panel.webview.postMessage(message);
    // The flow's generated code, once per version of the document.
    let generated: { version: number; code: Promise<string | undefined> };
    const generatedCode = (quiet: boolean) => {
      if (generated?.version !== document.version) {
        generated = {
          version: document.version,
          code: Promise.resolve(
            commands.executeCommand<string | undefined>(
              "SAS.flow.generatedCode",
              document.uri,
              quiet,
            ),
          ).then((code) => {
            // Ask again next time when nothing came back (no connection).
            if (code === undefined) {
              generated = undefined;
            }
            return code;
          }),
        };
      }
      return generated.code;
    };
    // A flow on a read-only file system, or one the file system marks
    // read-only (a Studio flow in SAS Content), can be looked at, not changed.
    const readOnly =
      workspace.fs.isWritableFileSystem(document.uri.scheme) === false ||
      (await workspace.fs.stat(document.uri).then(
        (stat) => stat.permissions === FilePermission.Readonly,
        () => false,
      ));
    const edit = async (operation: FlowOperation) => {
      const result = performEdit(document.getText(), operation);
      if (result.ok === false) {
        void window.showWarningMessage(FlowMessages.EditFailed[result.reason]);
      } else if (!(await replaceDocumentText(document, result.text))) {
        void window.showWarningMessage(FlowMessages.EditNotApplied);
      } else if (result.id !== undefined && operation.type === "add") {
        void post({
          type: "select",
          laneId: operation.laneId,
          nodeId: result.id,
        });
        return;
      }
      // Whatever happened, the canvas shows what the document holds (a step
      // dragged to a place that was not stored goes back).
      void post({ type: "text", text: document.getText() });
    };
    const subscriptions: Disposable[] = [
      workspace.onDidChangeTextDocument((event) => {
        if (
          event.document.uri.toString() === document.uri.toString() &&
          event.contentChanges.length
        ) {
          void post({ type: "text", text: document.getText() });
        }
      }),
      panel.webview.onDidReceiveMessage(async (message: FromFlowEditor) => {
        switch (message.type) {
          case "ready":
            void post({
              type: "init",
              text: document.getText(),
              fileName: document.uri.path.split("/").pop() ?? "",
              labels: EditorLabelText,
              readOnly,
            });
            break;
          case "edit":
            if (!readOnly) {
              await edit(message.operation);
            }
            break;
          case "stepCode": {
            const code = await generatedCode(message.quiet === true);
            void post({
              type: "stepCode",
              nodeId: message.nodeId,
              code:
                code === undefined
                  ? undefined
                  : stepCodeOf(code, message.nodeId),
              unavailable: code === undefined,
            });
            break;
          }
          case "openStepCode":
            await commands.executeCommand(
              "SAS.flow.openStepCode",
              document.uri,
              message.nodeId,
            );
            break;
          case "run":
            await commands.executeCommand(
              "SAS.backgroundJob.submitFlow",
              document.uri,
            );
            break;
          case "showCode":
            await commands.executeCommand("SAS.flow.showCode", document.uri);
            break;
          case "formattedJson":
            await commands.executeCommand(
              "SAS.flow.openFormattedJson",
              document.uri,
            );
            break;
          case "openText":
            await commands.executeCommand(
              "vscode.openWith",
              document.uri,
              "default",
            );
            break;
        }
      }),
    ];
    panel.onDidDispose(() => subscriptions.forEach((d) => d.dispose()));
  }

  private html(panel: WebviewPanel, distUri: Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const webview = panel.webview;
    const script = webview.asWebviewUri(Uri.joinPath(distUri, "FlowEditor.js"));
    const style = webview.asWebviewUri(Uri.joinPath(distUri, "FlowEditor.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
