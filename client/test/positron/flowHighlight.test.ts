// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import { escapeHtml, highlightCode } from "../../src/flows/highlight";

describe("highlightCode", () => {
  it("marks up SAS keywords, strings and comments", () => {
    const html = highlightCode(
      "/* note */\nproc sql;\n  select name from work.a where x = 'y';\nquit;\n",
      "sas",
    );
    expect(html).to.contain("hljs-");
    expect(html).to.contain("hljs-comment");
    expect(html).to.contain("hljs-string");
  });

  it("escapes the code, so it cannot become markup", () => {
    const html = highlightCode(
      "data a; x = '<script>alert(1)</script>'; run;",
      "sas",
    );
    expect(html).to.not.contain("<script>");
    expect(html).to.contain("&lt;script&gt;");
  });

  it("detects Python among Python and R", () => {
    const html = highlightCode(
      "import pandas as pd\ndef load():\n    return pd.read_csv('a.csv')\n",
      "python-or-r",
    );
    expect(html).to.contain("hljs-keyword");
  });

  it("keeps the text of plain code intact", () => {
    const code = "proc print data=sashelp.class; run;";
    const html = highlightCode(code, "sas");
    expect(html.replace(/<[^>]+>/g, "")).to.equal(code);
  });
});

describe("escapeHtml", () => {
  it("escapes the characters that matter in markup", () => {
    expect(escapeHtml(`<a href="x">&'`)).to.equal(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#x27;",
    );
  });
});
