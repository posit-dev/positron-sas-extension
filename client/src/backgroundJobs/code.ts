// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What a background job or a saved SAS job runs, taken from the editor.
import { Selection, TextDocument, Uri, window, workspace } from "vscode";

import { SASCodeDocument } from "../components/utils/SASCodeDocument";
import { getCodeDocumentConstructionParameters } from "../components/utils/SASCodeDocumentHelper";
import { isOutputHtmlEnabled } from "../components/utils/settings";
import { isDuration } from "./utils";

const LOG_START_INDICATOR = /^\/\*\* LOG_START_INDICATOR \*\*\/\r?\n/;
const DEFAULT_KEEP_RESULTS_FOR = "P7D";

/**
 * The file a command was invoked on: a Uri (the Explorer, an editor title),
 * or an item of the SAS Content or SAS Server view, which carries its Uri as
 * `vscUri`. Anything else, such as a command from the Command Palette, is
 * undefined.
 */
export function resourceUriOf(arg: unknown): Uri | undefined {
  if (arg instanceof Uri) {
    return arg;
  }
  if (arg && typeof arg === "object" && "vscUri" in arg) {
    return arg.vscUri instanceof Uri ? arg.vscUri : undefined;
  }
  return undefined;
}

/** The document a command acts on: the one it was invoked on, or the active one. */
export async function documentFor(
  uri?: Uri,
): Promise<TextDocument | undefined> {
  if (uri instanceof Uri) {
    return (
      workspace.textDocuments.find(
        (d) => d.uri.toString() === uri.toString(),
      ) ?? workspace.openTextDocument(uri)
    );
  }
  return window.activeTextEditor?.document;
}

/** The non-empty selections of the document's editor, if it is visible. */
export function selectionsOf(document: TextDocument): Selection[] {
  const editor = window.visibleTextEditors.find((e) => e.document === document);
  return (editor?.selections ?? []).filter((s) => !s.isEmpty);
}

/**
 * The code to run: the program or the selection, with the same language
 * wrapping and _SASPROGRAMFILE as an interactive run. With `html` it is
 * wrapped in ODS HTML5 as an interactive run is, and the job must also send
 * HTML_RESULT_ARGUMENTS, or the server drops the HTML (see below). Without
 * it the job shows the plain listing.
 */
export function codeFor(
  document: TextDocument,
  selections: readonly Selection[],
  html = false,
): string {
  const parameters = getCodeDocumentConstructionParameters(document, {
    selections,
  });
  const wrapped = new SASCodeDocument({
    ...parameters,
    outputHtml: html,
    uuid: undefined,
  }).getWrappedCode();
  return wrapped.replace(LOG_START_INDICATOR, "");
}

/**
 * Whether a job of the Viya server should produce HTML: the setting an
 * interactive run follows (SAS.results.html.enabled).
 */
export function htmlResults(): boolean {
  return isOutputHtmlEnabled();
}

/**
 * Since SAS Viya 2025.02 the Compute provider of the Job Execution service
 * saves no results unless the job asks for them, so a job's ODS HTML (and
 * the images of its plots) is lost: only the log and the listing come back.
 * Checked against a live server (2026-12): with this argument a job returns
 * `sashtml.htm` with inline SVG, and earlier releases, which save results
 * by default, ignore it.
 */
export const HTML_RESULT_ARGUMENTS: Readonly<Record<string, string>> = {
  _omitSessionResults: "false",
};

/** How long the server keeps a finished job (SAS.backgroundJobs.keepResultsFor). */
export function keepResultsFor(): string {
  const value = workspace
    .getConfiguration("SAS.backgroundJobs")
    .get<string>("keepResultsFor", DEFAULT_KEEP_RESULTS_FOR)
    .trim();
  return isDuration(value) ? value : DEFAULT_KEEP_RESULTS_FOR;
}
