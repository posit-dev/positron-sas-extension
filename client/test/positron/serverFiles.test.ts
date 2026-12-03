// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  buildListCode,
  buildReadCode,
  listServerFiles,
  parseContent,
  parseListing,
  readServerFile,
} from "../../src/positron/serverFiles";

const session = (log: string) => {
  const code: string[] = [];
  return {
    code,
    runSilent: async (c: string) => {
      code.push(c);
      return log;
    },
  };
};

describe("listing server files", () => {
  const log = [
    "NOTE: something",
    "_SASFL|N|     4",
    "_SASFL|F|b.csv|1024|01Jan2026:10:00:00",
    "_SASFL|D|data||",
    "_SASFL|F|a|b.txt|.|",
    "_SASFL|D|archive||",
    "12   put '_SASFL|' kind",
  ].join("\n");

  it("lists folders first, then files by name", () => {
    const listing = parseListing("/srv", log);
    expect(listing.entries.map((e) => e.name)).to.deep.equal([
      "archive",
      "data",
      "a|b.txt",
      "b.csv",
    ]);
    expect(listing.entries[3]).to.deep.equal({
      name: "b.csv",
      isDirectory: false,
      size: 1024,
      modified: "01Jan2026:10:00:00",
    });
    expect(listing.entries[2].size).to.equal(undefined);
    expect(listing.total).to.equal(4);
    expect(listing.truncated).to.equal(false);
  });

  it("says when entries were left out", () => {
    const listing = parseListing(
      "/srv",
      "_SASFL|N|900\n_SASFL|F|x|1|t\n_SASFL|F|y|2|t",
    );
    expect(listing.total).to.equal(900);
    expect(listing.truncated).to.equal(true);
  });

  it("reports why a folder cannot be opened", () => {
    expect(() =>
      parseListing(
        "/nope",
        "_SASFL|ERR|Cannot open folder: /nope. No such file",
      ),
    ).to.throw("Cannot open folder: /nope. No such file");
    expect(() =>
      parseListing("/x", "ERROR: Insufficient authorization."),
    ).to.throw("Insufficient authorization");
    expect(() => parseListing("/x", "")).to.throw("did not report");
  });

  it("builds code that quotes the path and caps the entries", async () => {
    const sas = session("_SASFL|N|0");
    const listing = await listServerFiles(sas, "/data/it's", 50);
    expect(listing.entries).to.deep.equal([]);
    expect(sas.code[0]).to.contain("'/data/it''s'");
    expect(sas.code[0]).to.contain("min(total, 50)");
    expect(buildListCode("C:\\data", 5)).to.contain("'C:\\data'");
  });

  it("checks its arguments", async () => {
    const sas = session("");
    for (const bad of [undefined, "", "  ", 3, "a\nb"]) {
      let failed = false;
      await listServerFiles(sas, bad).catch(() => {
        failed = true;
      });
      expect(failed, String(bad)).to.equal(true);
    }
    expect(sas.code).to.deep.equal([]);
    await listServerFiles(session("_SASFL|N|0"), "/x", 99999).then((l) =>
      expect(l.total).to.equal(0),
    );
    const capped = session("_SASFL|N|0");
    await listServerFiles(capped, "/x", 99999);
    expect(capped.code[0]).to.contain("min(total, 5000)");
  });
});

describe("reading server files", () => {
  it("returns the lines SAS logged", () => {
    const content = parseContent(
      "/srv/a.sas",
      [
        "_SASFR|START|",
        "_SASFR|L|data x;  ",
        "_SASFR|L|",
        "_SASFR|L|run;",
        "_SASFR|MORE|1",
      ].join("\n"),
    );
    expect(content.text).to.equal("data x;\n\nrun;");
    expect(content.lines).to.equal(3);
    expect(content.truncated).to.equal(true);
  });

  it("reads an empty file", () => {
    const content = parseContent("/srv/e", "_SASFR|START|");
    expect(content).to.deep.equal({
      path: "/srv/e",
      text: "",
      lines: 0,
      truncated: false,
    });
  });

  it("reports SAS errors and silence", () => {
    expect(() =>
      parseContent(
        "/x",
        "_SASFR|START|\nERROR: Physical file does not exist, /x.",
      ),
    ).to.throw("Physical file does not exist");
    expect(() => parseContent("/x", "")).to.throw("did not report");
  });

  it("limits the lines it asks for", async () => {
    const sas = session("_SASFR|START|");
    await readServerFile(sas, "/srv/a.sas");
    expect(sas.code[0]).to.contain("if n > 200");
    await readServerFile(sas, "/srv/a.sas", 100000);
    expect(sas.code[1]).to.contain("if n > 2000");
    expect(buildReadCode("/it's", 3)).to.contain("infile '/it''s'");
  });
});
