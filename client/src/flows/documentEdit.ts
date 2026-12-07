// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Reading and changing a flow's text in the editor, for the diagram and for
// the step documents.
import { Range, TextDocument, Uri, WorkspaceEdit, workspace } from "vscode";

import { replacement } from "./edit";

/** The text of a flow: the open document's, saved or not, else the file's. */
export async function flowText(flow: Uri): Promise<string | undefined> {
  const open = workspace.textDocuments.find(
    (d) => d.uri.toString() === flow.toString(),
  );
  if (open) {
    return open.getText();
  }
  try {
    return new TextDecoder().decode(await workspace.fs.readFile(flow));
  } catch {
    return undefined;
  }
}

/**
 * Make a document's text `next` with the smallest single edit, so the undo
 * stack and the document's dirty state behave as for any typing, and the rest
 * of the text is left alone. Returns whether the edit was applied.
 */
export async function replaceDocumentText(
  document: TextDocument,
  next: string,
): Promise<boolean> {
  const change = replacement(document.getText(), next);
  if (!change) {
    return true;
  }
  const edit = new WorkspaceEdit();
  edit.replace(
    document.uri,
    new Range(
      document.positionAt(change.offset),
      document.positionAt(change.offset + change.length),
    ),
    change.content,
  );
  return workspace.applyEdit(edit);
}
