// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  CodeLens,
  CodeLensProvider,
  Disposable,
  EventEmitter,
  Range,
  TextDocument,
  TextEditor,
  Uri,
  commands,
  extensions,
  l10n,
  languages,
  window,
  workspace,
} from "vscode";

import { profileConfig } from "../commands/profile";
import { editorCodeToRun } from "./consoleDiagnostics";
import { getPositronApi, startSasConsole } from "./index";
import {
  SasChunk,
  chunkIndexAtLine,
  chunksAbove,
  chunksBelow,
  findSasChunks,
  sasCellsHaveOtherLenses,
} from "./quartoSasChunks";

/**
 * Run `{sas}` chunks of a Quarto document in the SAS console.
 *
 * The Quarto extension before 1.140.0 only runs cells for languages it knows
 * (R, Python, Julia, C#), so `{sas}` chunks get no Run Cell lens and its
 * shortcuts do nothing on them. These lenses and commands fill the gap, with
 * the labels Quarto uses. Quarto's shortcuts outrank ours (Positron weighs an
 * extension's keybindings by their index in its list), so the docs give a
 * keybindings.json snippet that uses the SAS.inQuartoSasCell context key.
 *
 * Quarto 1.140.0 runs cells of any language with a Positron runtime
 * (quarto-dev/quarto#1237), and with inline output on, Positron runs them
 * itself. Then the lenses step aside, so a chunk doesn't show two Run Cell
 * lenses. The commands and the context key stay, for keybindings that use them.
 */

const IN_SAS_CELL = "SAS.inQuartoSasCell";

const INLINE_OUTPUT = "quarto.inlineOutput.enabled";
const INLINE_OUTPUT_DEPRECATED = "positron.quarto.inlineOutput.enabled";

/** Quarto's own reading of the setting: the new key wins when it is set. */
function inlineOutputEnabled(): boolean {
  const config = workspace.getConfiguration();
  const isSet = (key: string) => {
    const i = config.inspect<boolean>(key);
    return (
      i?.globalValue !== undefined ||
      i?.workspaceValue !== undefined ||
      i?.workspaceFolderValue !== undefined
    );
  };
  for (const key of [INLINE_OUTPUT, INLINE_OUTPUT_DEPRECATED]) {
    if (isSet(key)) {
      return config.get<boolean>(key, false);
    }
  }
  return false;
}

function otherLensesShown(): boolean {
  const quarto = extensions.getExtension("quarto.quarto");
  return sasCellsHaveOtherLenses(
    quarto?.packageJSON?.version,
    inlineOutputEnabled(),
  );
}

const cache = new WeakMap<
  TextDocument,
  { version: number; chunks: SasChunk[] }
>();

function chunksOf(document: TextDocument): SasChunk[] {
  const cached = cache.get(document);
  if (cached && cached.version === document.version) {
    return cached.chunks;
  }
  const chunks = findSasChunks(document.getText());
  cache.set(document, { version: document.version, chunks });
  return chunks;
}

function quartoEditor(uri?: Uri): TextEditor | undefined {
  const editor = uri
    ? window.visibleTextEditors.find(
        (e) => e.document.uri.toString() === uri.toString(),
      )
    : window.activeTextEditor;
  return editor?.document.languageId === "quarto" ? editor : undefined;
}

async function runInSasConsole(
  document: TextDocument,
  codes: string[],
): Promise<void> {
  const api = getPositronApi();
  if (!api) {
    return;
  }
  if (profileConfig.getActiveProfile() === "") {
    // Lets the user pick a profile, or add one when there is none.
    await commands.executeCommand("SAS.switchProfile");
    if (profileConfig.getActiveProfile() === "") {
      return;
    }
    // Switching starts the profile's console; run in it, not in a second one.
    await startSasConsole();
  }
  for (const code of codes) {
    if (code.trim() === "") {
      continue;
    }
    await api.runtime.executeCode(
      "sas",
      code,
      true,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      document.uri,
    );
  }
}

type Target = (chunks: SasChunk[], line: number) => SasChunk[];

function runChunks(target: Target) {
  return async (uri?: Uri, line?: number) => {
    const editor = quartoEditor(uri);
    if (!editor) {
      return;
    }
    const chunks = chunksOf(editor.document);
    const at = line ?? editor.selection.active.line;
    await runInSasConsole(
      editor.document,
      target(chunks, at).map((chunk) => chunk.code),
    );
  };
}

const currentChunk: Target = (chunks, line) => {
  const index = chunkIndexAtLine(chunks, line);
  return index === -1 ? [] : [chunks[index]];
};

const nextChunk: Target = (chunks, line) =>
  chunksBelow(chunks, line).slice(0, 1);

/** Cmd+Enter: the selection when there is one, otherwise the whole chunk. */
async function runCurrent(): Promise<void> {
  const editor = quartoEditor();
  if (!editor) {
    return;
  }
  const document = editor.document;
  const selected = editor.selections.map((s) => document.getText(s));
  const chunk = currentChunk(chunksOf(document), editor.selection.active.line);
  if (chunk.length === 0) {
    return;
  }
  await runInSasConsole(document, [editorCodeToRun(chunk[0].code, selected)]);
}

class SasChunkCodeLensProvider implements CodeLensProvider, Disposable {
  private readonly changed = new EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private hidden = otherLensesShown();
  private readonly listeners = [
    extensions.onDidChange(() => this.refresh()),
    workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(INLINE_OUTPUT) ||
        e.affectsConfiguration(INLINE_OUTPUT_DEPRECATED)
      ) {
        this.refresh();
      }
    }),
  ];

  private refresh(): void {
    const hidden = otherLensesShown();
    if (hidden !== this.hidden) {
      this.hidden = hidden;
      this.changed.fire();
    }
  }

  dispose(): void {
    this.listeners.forEach((l) => l.dispose());
    this.changed.dispose();
  }

  provideCodeLenses(document: TextDocument): CodeLens[] {
    if (this.hidden) {
      return [];
    }
    const chunks = chunksOf(document);
    const lenses: CodeLens[] = [];
    chunks.forEach((chunk, index) => {
      const range = new Range(chunk.fenceLine, 0, chunk.fenceLine, 0);
      const args = [document.uri, chunk.fenceLine];
      lenses.push(
        new CodeLens(range, {
          title: l10n.t("Run Cell"),
          tooltip: l10n.t("Run this SAS cell in the SAS console"),
          command: "SAS.quarto.runCell",
          arguments: args,
        }),
      );
      if (index < chunks.length - 1) {
        lenses.push(
          new CodeLens(range, {
            title: l10n.t("Run Next Cell"),
            tooltip: l10n.t("Run the next SAS cell in the SAS console"),
            command: "SAS.quarto.runNextCell",
            arguments: [document.uri, chunk.endLine],
          }),
        );
      }
      if (index > 0) {
        lenses.push(
          new CodeLens(range, {
            title: l10n.t("Run Above"),
            tooltip: l10n.t(
              "Run the SAS cells above this one in the SAS console",
            ),
            command: "SAS.quarto.runCellsAbove",
            arguments: args,
          }),
        );
      }
    });
    return lenses;
  }
}

function updateContextKey(editor: TextEditor | undefined): void {
  const inCell =
    editor?.document.languageId === "quarto" &&
    chunkIndexAtLine(
      chunksOf(editor.document),
      editor.selection.active.line,
    ) !== -1;
  void commands.executeCommand("setContext", IN_SAS_CELL, inCell);
}

export function registerQuartoSasCells(): Disposable {
  updateContextKey(window.activeTextEditor);
  const lenses = new SasChunkCodeLensProvider();
  return Disposable.from(
    lenses,
    languages.registerCodeLensProvider({ language: "quarto" }, lenses),
    commands.registerCommand("SAS.quarto.runCell", runChunks(currentChunk)),
    commands.registerCommand("SAS.quarto.runNextCell", runChunks(nextChunk)),
    commands.registerCommand(
      "SAS.quarto.runCellsAbove",
      runChunks(chunksAbove),
    ),
    commands.registerCommand(
      "SAS.quarto.runCellsBelow",
      runChunks(chunksBelow),
    ),
    commands.registerCommand("SAS.quarto.runCurrent", runCurrent),
    window.onDidChangeActiveTextEditor(updateContextKey),
    window.onDidChangeTextEditorSelection((e) =>
      updateContextKey(e.textEditor),
    ),
    workspace.onDidChangeTextDocument((e) => {
      if (e.document === window.activeTextEditor?.document) {
        updateContextKey(window.activeTextEditor);
      }
    }),
  );
}
