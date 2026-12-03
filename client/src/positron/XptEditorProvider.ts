// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  CustomDocument,
  CustomReadonlyEditorProvider,
  ExtensionContext,
  Uri,
  WebviewPanel,
  window,
  workspace,
} from "vscode";

import * as path from "path";

import {
  reopenOutsidePositron,
  sessionForDataFile,
} from "./dataFileEditorFallback";
import { NotTransportFileError, loadTransportFile } from "./dataFiles";
import { positronCanReadTransport } from "./xptFormat";

/** Minimal document representing a .xpt file. */
class XptDocument implements CustomDocument {
  constructor(readonly uri: Uri) {}
  dispose(): void {}
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Custom readonly editor for SAS transport files (.xpt).
 *
 * When a .xpt file is opened from the Explorer, this provider:
 * 1. Detects the format (XPORT v5, XPORT v8/9 or PROC CPORT) from the header
 * 2. Unpacks the file into a library under WORK in the active SAS session
 * 3. Opens the dataset(s) in the Positron Data Explorer
 */
export class XptEditorProvider implements CustomReadonlyEditorProvider<XptDocument> {
  static readonly viewType = "sas.xptViewer";


  static register(context: ExtensionContext): void {
    context.subscriptions.push(
      window.registerCustomEditorProvider(
        XptEditorProvider.viewType,
        new XptEditorProvider(),
        { supportsMultipleEditorsPerDocument: false },
      ),
    );
  }

  async openCustomDocument(uri: Uri): Promise<XptDocument> {
    return new XptDocument(uri);
  }

  async resolveCustomEditor(
    document: XptDocument,
    webviewPanel: WebviewPanel,
  ): Promise<void> {
    const uri = document.uri;
    if (await reopenOutsidePositron(uri, webviewPanel)) {
      return;
    }
    const local = uri.scheme === "file";
    const fileName = path.basename(local ? uri.fsPath : uri.path);
    const webview = webviewPanel.webview;

    webview.html = this.getHtml(
      `<h2>Opening ${escapeHtml(fileName)} in Data Explorer...</h2>`,
    );

    // Positron's own reader can't read PROC CPORT files, and reads only the
    // first dataset of a file with several: those need SAS.
    const session = await sessionForDataFile(
      uri,
      webviewPanel,
      (message) => {
        webview.html = this.getErrorHtml(message);
      },
      async () => positronCanReadTransport(await workspace.fs.readFile(uri)),
    );
    if (!session) {
      return;
    }
    webview.html = this.getHtml(
      `<h2>Opening ${escapeHtml(fileName)} in Data Explorer...</h2>`,
    );

    try {
      // Files from non-local views (Clinical Repository, SAS Content) are
      // read through VS Code and copied into WORK, where SAS can read them.
      let loaded: { libref: string; members: string[] };
      try {
        loaded = await loadTransportFile(session, {
          key: uri.toString(),
          local,
          filePath: local ? uri.fsPath : uri.path,
          read: () => workspace.fs.readFile(uri),
        });
      } catch (error) {
        webview.html = this.getErrorHtml(
          error instanceof NotTransportFileError
            ? error.message
            : `Failed to read ${fileName}:\n${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      const { libref, members } = loaded;
      if (members.length === 0) {
        webview.html = this.getErrorHtml(`${fileName} contains no datasets.`);
        return;
      }

      let selected = members;
      if (members.length > 1) {
        selected =
          (await window.showQuickPick(members, {
            canPickMany: true,
            title: `${fileName} contains ${members.length} datasets`,
            placeHolder: "Select the datasets to open in the Data Explorer",
          })) ?? [];
      }

      const explorerIds = selected.map((member) =>
        session.openDataExplorer(libref, member, `${fileName}: ${member}`),
      );
      webview.html = this.getSuccessHtml(fileName, selected, libref);
      // The tab only bridges the wait. Once every Data Explorer shows data it
      // has nothing left to say; if one can't show its data, it stays.
      const shown = await Promise.all(
        explorerIds.map((id) => session.dataExplorerLoaded(id)),
      );
      if (shown.length > 0 && shown.every(Boolean)) {
        webviewPanel.dispose();
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      webview.html = this.getErrorHtml(`Failed to open ${fileName}: ${msg}`);
    }
  }

  private getHtml(body: string): string {
    return `<!DOCTYPE html>
<html><body style="font-family:sans-serif;padding:20px;color:#ccc;background:#1e1e1e;">
${body}
</body></html>`;
  }

  private getSuccessHtml(
    fileName: string,
    members: string[],
    libref: string,
  ): string {
    const opened =
      members.length > 0
        ? `Opened ${members.map(escapeHtml).join(", ")} in Data Explorer`
        : "No datasets selected";
    return this.getHtml(`<h2>${escapeHtml(fileName)}</h2>
<p style="color:#999;">${opened}</p>
<p style="color:#666;font-size:12px;">Library: ${libref}</p>
<p style="margin-top:20px;color:#999;">You can close this tab — the data is displayed in the Data Explorer pane.</p>`);
  }

  private getErrorHtml(message: string): string {
    return this.getHtml(`<h2 style="color:#f44;">Error</h2>
<p style="white-space:pre-wrap;">${escapeHtml(message)}</p>`);
  }
}
