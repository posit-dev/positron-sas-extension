// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import type { Uri } from "vscode";

import { expect } from "chai";

import { jobOutput } from "../../src/backgroundJobs/output";
import type { ExecutionJob } from "../../src/backgroundJobs/types";
import type { ContentItem } from "../../src/components/ContentNavigator/types";
import { writeBesideContent } from "../../src/components/programOutput/content";
import type { OutputModel } from "../../src/components/programOutput/content";
import {
  canSaveBeside,
  logText,
  outputFiles,
  outputNames,
  writeFiles,
} from "../../src/components/programOutput/core";

describe("programOutput", () => {
  describe("canSaveBeside", () => {
    it("accepts saved files in the workspace", () => {
      expect(canSaveBeside("file:///home/me/etl/load.sas")).to.equal(true);
      expect(
        canSaveBeside("vscode-remote://ssh-remote%2Bhost/home/me/load.sas"),
      ).to.equal(true);
    });

    it("refuses untitled editors and files outside the workspace", () => {
      expect(canSaveBeside("untitled:Untitled-1")).to.equal(false);
      expect(canSaveBeside("file:///x/y.sas", true)).to.equal(false);
      expect(canSaveBeside("sasContent:/folders/folders/abc")).to.equal(false);
      expect(canSaveBeside("sasServer:/home/me/load.sas")).to.equal(false);
    });
  });

  describe("outputFiles", () => {
    it("names the files after the program, in its folder", () => {
      const files = outputFiles("file:///home/me/etl/load.sas", {
        log: "NOTE: hi\n",
        listing: "The SAS System",
        html: "<html></html>",
      });
      expect(files.map((f) => f.uri)).to.deep.equal([
        "file:///home/me/etl/load.log",
        "file:///home/me/etl/load.lst",
        "file:///home/me/etl/load.html",
      ]);
      expect(files[0].text).to.equal("NOTE: hi\n");
    });

    it("keeps encoded characters in the folder and name", () => {
      const [log] = outputFiles("file:///home/me/My%20Study/a%20b.sas", {
        log: "x",
      });
      expect(log.uri).to.equal("file:///home/me/My%20Study/a%20b.log");
    });

    it("leaves out parts that are missing or blank", () => {
      const files = outputFiles("file:///a/b.sas", {
        log: "x",
        listing: "  \n",
        html: undefined,
      });
      expect(files.map((f) => f.uri)).to.deep.equal(["file:///a/b.log"]);
    });

    it("handles a program with no extension, or dots in its name", () => {
      expect(outputFiles("file:///a/prog", { log: "x" })[0].uri).to.equal(
        "file:///a/prog.log",
      );
      expect(outputFiles("file:///a/v1.2.sas", { log: "x" })[0].uri).to.equal(
        "file:///a/v1.2.log",
      );
    });

    it("never overwrites the program itself", () => {
      expect(outputFiles("file:///a/run.log", { log: "x" })).to.deep.equal([]);
      const files = outputFiles("file:///a/run.html", { log: "x", html: "y" });
      expect(files.map((f) => f.uri)).to.deep.equal(["file:///a/run.log"]);
    });

    it("ignores a query or fragment", () => {
      const [log] = outputFiles("file:///a/b.sas?x=1#top", { log: "x" });
      expect(log.uri).to.equal("file:///a/b.log");
    });
  });

  describe("outputNames", () => {
    it("names the files after the program", () => {
      expect(
        outputNames("test.sas", { log: "x", html: "y", listing: " " }),
      ).to.deep.equal([
        { name: "test.log", text: "x" },
        { name: "test.html", text: "y" },
      ]);
    });

    it("never names the program itself", () => {
      expect(outputNames("run.log", { log: "x" })).to.deep.equal([]);
    });
  });

  describe("writeBesideContent", () => {
    // SAS Content and SAS Server URIs name a resource by ID.
    const uriOf = (name: string) =>
      `sasContent:/${name}?id=/files/${name}` as unknown as Uri;
    const item = (name: string) =>
      ({ name, vscUri: uriOf(name) }) as unknown as ContentItem;

    function fakeModel(
      files: Record<string, string>,
      { refuseUpdate = false, refuseCreate = false, noFolder = false } = {},
    ) {
      const nameOf = (uri: Uri) => String(uri).split("?id=/files/")[1];
      const model: OutputModel = {
        getResourceByUri: async (uri) => item(nameOf(uri)),
        getParent: async () => (noFolder ? undefined : item("study")),
        getChildren: async () => Object.keys(files).map(item),
        createFile: async (_folder, name, buffer) => {
          if (refuseCreate) {
            return undefined;
          }
          files[name] = Buffer.from(buffer!).toString();
          return item(name);
        },
        saveContentToUri: async (uri, content) => {
          if (!refuseUpdate) {
            files[nameOf(uri)] = Buffer.from(content).toString();
          }
        },
        getContentByUri: async (uri) =>
          new TextEncoder().encode(files[nameOf(uri)]),
      };
      return model;
    }

    const output = { log: "new log", html: "<html></html>" };

    it("creates new files and replaces old ones", async () => {
      const files = { "test.sas": "data a; run;", "test.log": "old" };
      const result = await writeBesideContent(
        fakeModel(files),
        uriOf("test.sas"),
        output,
      );
      expect(result).to.deep.equal({
        written: ["test.log", "test.html"],
        failed: [],
      });
      expect(files).to.deep.equal({
        "test.sas": "data a; run;",
        "test.log": "new log",
        "test.html": "<html></html>",
      });
    });

    it("reports an update and a create that did nothing", async () => {
      const result = await writeBesideContent(
        fakeModel(
          { "test.sas": "", "test.log": "old" },
          { refuseUpdate: true, refuseCreate: true },
        ),
        uriOf("test.sas"),
        output,
      );
      expect(result.written).to.deep.equal([]);
      expect(result.failed.map((f) => f.uri)).to.deep.equal([
        "test.log",
        "test.html",
      ]);
    });

    it("throws when the program's folder is not found", async () => {
      let message = "";
      await writeBesideContent(
        fakeModel({ "test.sas": "" }, { noFolder: true }),
        uriOf("test.sas"),
        output,
      ).catch((error: Error) => (message = error.message));
      expect(message).to.contain("test.sas");
    });
  });

  describe("logText", () => {
    it("joins lines and ends with a newline", () => {
      expect(logText([{ line: "a" }, { line: "b" }])).to.equal("a\nb\n");
      expect(logText([])).to.equal("");
    });
  });

  describe("writeFiles", () => {
    it("goes on after a file fails", async () => {
      const written: string[] = [];
      const result = await writeFiles(
        [
          { uri: "file:///a/1.log", text: "1" },
          { uri: "file:///a/1.lst", text: "2" },
          { uri: "file:///a/1.html", text: "3" },
        ],
        async (file) => {
          if (file.uri.endsWith(".lst")) {
            throw new Error("read-only");
          }
          written.push(file.uri);
        },
      );
      expect(written).to.deep.equal(["file:///a/1.log", "file:///a/1.html"]);
      expect(result.failed).to.deep.equal([
        { uri: "file:///a/1.lst", message: "read-only" },
      ]);
    });
  });

  describe("jobOutput", () => {
    const job = (results: Record<string, string>): ExecutionJob => ({
      id: "j1",
      state: "completed",
      results,
    });
    const reader = (files: Record<string, string>) => ({
      getFileText: async (id: string) => {
        if (!(id in files)) {
          throw new Error(`no ${id}`);
        }
        return files[id];
      },
      getLogLines: async (id: string) =>
        (files[id] ?? "").split("\n").map((line) => ({ type: "note", line })),
    });

    it("reads the log, listing and report of a Viya job", async () => {
      const output = await jobOutput(
        job({
          "A.log": "/files/files/logjson",
          "A.log.txt": "/files/files/logtxt",
          "A.listing.txt": "/files/files/lst",
          "results.html": "/files/files/html",
        }),
        reader({
          logtxt: "NOTE: ok",
          lst: "listing",
          html: "<html></html>",
          logjson: "ignored",
        }),
      );
      expect(output).to.deep.equal({
        log: "NOTE: ok",
        listing: "listing",
        html: "<html></html>",
      });
    });

    it("builds the log from the structured one when there is no text log", async () => {
      const output = await jobOutput(
        job({ "A.log": "/files/files/logjson" }),
        reader({ logjson: "one\ntwo" }),
      );
      expect(output.log).to.equal("one\ntwo\n");
      expect(output.listing).to.equal(undefined);
      expect(output.html).to.equal(undefined);
    });

    it("keeps the other parts when one can't be read", async () => {
      const errors: string[] = [];
      const output = await jobOutput(
        job({
          "A.log.txt": "/files/files/logtxt",
          "A.listing.txt": "/files/files/gone",
        }),
        reader({ logtxt: "NOTE: ok" }),
        (part) => errors.push(part),
      );
      expect(output.log).to.equal("NOTE: ok");
      expect(output.listing).to.equal(undefined);
      expect(errors).to.deep.equal(["listing"]);
    });

    it("reads the files of a process job", async () => {
      const output = await jobOutput(
        job({
          "job.log": "/files/files/l",
          "job.lst": "/files/files/s",
          "results.html": "/files/files/h",
        }),
        reader({ l: "log", s: "lst", h: "<p>x</p>" }),
      );
      expect(output.log).to.not.equal(undefined);
      expect(output.listing).to.equal("lst");
      expect(output.html).to.equal("<p>x</p>");
    });
  });
});
