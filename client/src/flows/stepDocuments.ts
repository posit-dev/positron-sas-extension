// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A step of a flow as a read-only document in a real editor, on the
// `sasFlowStep:` scheme. The editor colours it as any SAS, Python or R file,
// with the language server's tokens and the user's theme, which the flow
// viewer's own panel cannot.
import {
  Disposable,
  EventEmitter,
  TextDocumentContentProvider,
  Uri,
  commands,
  workspace,
} from "vscode";

import { FlowMessages } from "./messages";
import { stepCodeOf } from "./stepCode";
import {
  parseStepQuery,
  programLanguage,
  stepFileName,
  stepQuery,
  stepSource,
} from "./stepSource";

export const STEP_SCHEME = "sasFlowStep";

/** The text of a flow: the open document's, saved or not, else the file's. */
async function flowText(flow: Uri): Promise<string | undefined> {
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

export class StepDocuments implements TextDocumentContentProvider, Disposable {
  private readonly changed = new EventEmitter<Uri>();
  readonly onDidChange = this.changed.event;
  private readonly disposables: Disposable[];
  /** The flow's generated code, per flow, for as long as its text is the same. */
  private readonly generated = new Map<
    string,
    { text: string; code: Promise<string | undefined> }
  >();

  constructor() {
    this.disposables = [
      workspace.registerTextDocumentContentProvider(STEP_SCHEME, this),
      // A step document follows its flow.
      workspace.onDidChangeTextDocument((event) => {
        if (!event.contentChanges.length) {
          return;
        }
        const flow = event.document.uri.toString();
        for (const document of workspace.textDocuments) {
          if (
            document.uri.scheme === STEP_SCHEME &&
            parseStepQuery(document.uri.query)?.flowUri === flow
          ) {
            this.changed.fire(document.uri);
          }
        }
      }),
      workspace.onDidCloseTextDocument((document) => {
        if (document.uri.scheme === STEP_SCHEME) {
          const flow = parseStepQuery(document.uri.query)?.flowUri;
          const stillOpen = workspace.textDocuments.some(
            (d) =>
              d !== document &&
              d.uri.scheme === STEP_SCHEME &&
              parseStepQuery(d.uri.query)?.flowUri === flow,
          );
          if (flow && !stillOpen) {
            this.generated.delete(flow);
          }
        }
      }),
      this.changed,
    ];
  }

  /** The URI to open for a step, or undefined when it has no code. */
  async uriFor(flow: Uri, nodeId: string): Promise<Uri | undefined> {
    const text = await flowText(flow);
    const source = text === undefined ? undefined : stepSource(text, nodeId);
    if (!source || source.type === "none" || !source.node) {
      return undefined;
    }
    const language =
      source.type === "program"
        ? programLanguage(source.node, source.code)
        : "sas";
    return Uri.from({
      scheme: STEP_SCHEME,
      path: `/${stepFileName(source.node.name, language)}`,
      query: stepQuery(flow.toString(), nodeId),
    });
  }

  async provideTextDocumentContent(uri: Uri): Promise<string> {
    const target = parseStepQuery(uri.query);
    if (!target) {
      return "";
    }
    const flow = Uri.parse(target.flowUri);
    const text = await flowText(flow);
    const source =
      text === undefined ? undefined : stepSource(text, target.nodeId);
    if (!source || source.type === "none") {
      return FlowMessages.NoStepCode;
    }
    if (source.type === "program") {
      return source.code;
    }
    const code = await this.generatedCode(flow, text);
    if (code === undefined) {
      return FlowMessages.StepNeedsViya;
    }
    return stepCodeOf(code, target.nodeId) ?? FlowMessages.StepNoGeneratedCode;
  }

  private generatedCode(flow: Uri, text: string): Promise<string | undefined> {
    const key = flow.toString();
    const known = this.generated.get(key);
    if (known?.text === text) {
      return known.code;
    }
    const code = Promise.resolve(
      commands.executeCommand<string | undefined>(
        "SAS.flow.generatedCode",
        flow,
        true,
      ),
    ).then((generated) => {
      // Ask again next time when nothing came back (no connection).
      if (generated === undefined && this.generated.get(key)?.code === code) {
        this.generated.delete(key);
      }
      return generated;
    });
    this.generated.set(key, { text, code });
    return code;
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
