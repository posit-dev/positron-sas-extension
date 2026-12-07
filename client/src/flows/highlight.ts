// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Syntax highlighting of the code in the flow viewer's panel. It uses
// highlight.js, as the notebook export does, and returns HTML in which every
// piece of the text is escaped. No vscode import: the webview bundles this.
import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import sas from "highlight.js/lib/languages/sas";
import sql from "highlight.js/lib/languages/sql";

hljs.registerLanguage("sas", sas);
hljs.registerLanguage("python", python);
hljs.registerLanguage("r", r);
hljs.registerLanguage("sql", sql);

/**
 * The code as highlighted HTML. SAS code, and the generated code of any step,
 * is SAS. A program step of the Python/R kind could be either, so the
 * language is detected between the two.
 */
export function highlightCode(
  code: string,
  language: "sas" | "python-or-r",
): string {
  try {
    return language === "sas"
      ? hljs.highlight(code, { language: "sas", ignoreIllegals: true }).value
      : hljs.highlightAuto(code, ["python", "r"]).value;
  } catch {
    return escapeHtml(code);
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}
