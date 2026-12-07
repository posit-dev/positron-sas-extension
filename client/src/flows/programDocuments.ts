// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A program step's code as a file in a real editor, on the `sasFlowProgram:`
// scheme. Reading gives the code in the flow; saving the file writes the code
// back into the flow's open document (the flow itself is saved by the user,
// as after any other edit). The editor colours it as any SAS, Python or R
// file. Steps whose code SAS Studio generates stay read-only, in
// stepDocuments.ts.
import {
  Disposable,
  EventEmitter,
  FileChangeEvent,
  FileChangeType,
  FileStat,
  FileSystemError,
  FileSystemProvider,
  FileType,
  Uri,
  workspace,
} from "vscode";

import { flowText, replaceDocumentText } from "./documentEdit";
import { setProgramCode } from "./edit";
import { parseFlow } from "./model";
import {
  parseStepQuery,
  programLanguage,
  stepFileName,
  stepQuery,
  stepSource,
} from "./stepSource";

export const PROGRAM_SCHEME = "sasFlowProgram";

export class ProgramDocuments implements FileSystemProvider, Disposable {
  private readonly changed = new EventEmitter<FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  private readonly disposables: Disposable[];
  /**
   * What each step file last held, and its modification time: a counter that
   * moves only when the step's own code does, so moving a step in the diagram
   * does not make an open step file look changed behind the editor's back.
   */
  private readonly known = new Map<string, { code: string; mtime: number }>();

  constructor() {
    this.disposables = [
      workspace.registerFileSystemProvider(PROGRAM_SCHEME, this, {
        isCaseSensitive: true,
      }),
      workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length) {
          void this.followFlow(event.document.uri.toString());
        }
      }),
      this.changed,
    ];
  }

  /** The file to open for a program step, or undefined for any other step. */
  async uriFor(flow: Uri, nodeId: string): Promise<Uri | undefined> {
    const text = await flowText(flow);
    const source = text === undefined ? undefined : stepSource(text, nodeId);
    if (source?.type !== "program") {
      return undefined;
    }
    return Uri.from({
      scheme: PROGRAM_SCHEME,
      path: `/${stepFileName(
        source.node.name,
        programLanguage(source.node, source.code),
      )}`,
      query: stepQuery(flow.toString(), nodeId),
    });
  }

  private target(uri: Uri): { flow: Uri; nodeId: string } {
    const target = parseStepQuery(uri.query);
    if (!target) {
      throw FileSystemError.FileNotFound(uri);
    }
    return { flow: Uri.parse(target.flowUri), nodeId: target.nodeId };
  }

  /** The step's code now, and the time to report for it. */
  private async current(uri: Uri): Promise<{ code: string; mtime: number }> {
    const { flow, nodeId } = this.target(uri);
    const text = await flowText(flow);
    const source = text === undefined ? undefined : stepSource(text, nodeId);
    if (source?.type !== "program") {
      throw FileSystemError.FileNotFound(uri);
    }
    return this.remember(uri, source.code);
  }

  private remember(uri: Uri, code: string): { code: string; mtime: number } {
    const key = uri.toString();
    const known = this.known.get(key);
    if (known?.code === code) {
      return known;
    }
    const next = { code, mtime: known ? known.mtime + 1 : Date.now() };
    this.known.set(key, next);
    return next;
  }

  /** Tell the editors of the flow's step files that a step's code changed. */
  private async followFlow(flow: string): Promise<void> {
    const events: FileChangeEvent[] = [];
    for (const [key, known] of [...this.known]) {
      const uri = Uri.parse(key);
      if (parseStepQuery(uri.query)?.flowUri !== flow) {
        continue;
      }
      try {
        const now = await this.current(uri);
        if (now !== known) {
          events.push({ type: FileChangeType.Changed, uri });
        }
      } catch {
        // The step is gone; the editor finds out when it reads the file.
        events.push({ type: FileChangeType.Deleted, uri });
        this.known.delete(key);
      }
    }
    if (events.length) {
      this.changed.fire(events);
    }
  }

  watch(): Disposable {
    // Changes are announced by followFlow, for the step files that are known.
    return new Disposable(() => undefined);
  }

  async stat(uri: Uri): Promise<FileStat> {
    const { code, mtime } = await this.current(uri);
    return {
      type: FileType.File,
      ctime: mtime,
      mtime,
      size: new TextEncoder().encode(code).length,
    };
  }

  readDirectory(): [string, FileType][] {
    return [];
  }

  async readFile(uri: Uri): Promise<Uint8Array> {
    return new TextEncoder().encode((await this.current(uri)).code);
  }

  async writeFile(uri: Uri, content: Uint8Array): Promise<void> {
    const { flow, nodeId } = this.target(uri);
    const document = await workspace.openTextDocument(flow);
    const parsed = parseFlow(document.getText());
    const node =
      parsed.ok === true
        ? parsed.flow.lanes
            .flatMap((lane) => lane.nodes)
            .find((n) => n.id === nodeId)
        : undefined;
    if (!node) {
      throw FileSystemError.FileNotFound(uri);
    }
    const code = new TextDecoder().decode(content);
    const next = setProgramCode(document.getText(), node, code);
    if (next === undefined) {
      throw FileSystemError.FileNotFound(uri);
    }
    if (!(await replaceDocumentText(document, next))) {
      throw FileSystemError.Unavailable(uri);
    }
    this.remember(uri, code);
  }

  createDirectory(uri: Uri): void {
    throw FileSystemError.NoPermissions(uri);
  }

  delete(uri: Uri): void {
    throw FileSystemError.NoPermissions(uri);
  }

  rename(oldUri: Uri): void {
    throw FileSystemError.NoPermissions(oldUri);
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
