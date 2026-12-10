// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  BASIC_TEMPLATE,
  folderName,
  parentPath,
  parseTemplates,
  planFolders,
} from "../../src/clinical/studyTemplate";

describe("clinical context templates", () => {
  describe("parseTemplates", () => {
    it("reads names, descriptions and folders", () => {
      expect(
        parseTemplates([
          { name: " Standard ", description: "d", folders: ["a", "b/c"] },
        ]),
      ).to.deep.equal([
        { name: "Standard", description: "d", folders: ["a", "b/c"] },
      ]);
    });

    it("leaves out entries that are not a name with folders", () => {
      expect(
        parseTemplates([
          { name: "ok", folders: ["a"] },
          { name: "", folders: ["a"] },
          { name: "no folders" },
          { folders: ["a"] },
          "text",
          null,
        ]).map((template) => template.name),
      ).to.deep.equal(["ok"]);
    });

    it("keeps only the folders that are text", () => {
      expect(
        parseTemplates([{ name: "t", folders: ["a", 3, null, "b"] }])[0]
          .folders,
      ).to.deep.equal(["a", "b"]);
    });

    it("gives nothing for a setting that is not a list", () => {
      expect(parseTemplates(undefined)).to.deep.equal([]);
      expect(parseTemplates({ name: "t", folders: [] })).to.deep.equal([]);
    });
  });

  describe("planFolders", () => {
    it("puts every folder after the one it is in", () => {
      expect(planFolders(["data/sdtm", "programs", "data/adam"])).to.deep.equal(
        { folders: ["data", "programs", "data/sdtm", "data/adam"] },
      );
    });

    it("creates a parent that is only implied, and each folder once", () => {
      expect(planFolders(["a/b/c", "a", "a/b"]).folders).to.deep.equal([
        "a",
        "a/b",
        "a/b/c",
      ]);
    });

    it("ignores stray slashes", () => {
      expect(planFolders(["/a//b/"]).folders).to.deep.equal(["a", "a/b"]);
    });

    it("stops at a name the repository would refuse", () => {
      expect(planFolders(["ok", ".hidden"])).to.deep.equal({
        folders: [],
        invalid: ".hidden",
      });
      expect(planFolders(["a/ b"]).invalid).to.equal("a/ b");
      expect(planFolders([""]).invalid).to.equal("");
      expect(planFolders(["//"]).invalid).to.equal("//");
    });

    it("plans nothing for a layout with no folders", () => {
      expect(planFolders([])).to.deep.equal({ folders: [] });
    });

    it("plans the built-in layout without trouble", () => {
      const plan = planFolders(BASIC_TEMPLATE.folders);
      expect(plan.invalid).to.be.undefined;
      expect(plan.folders).to.include.members([
        "data",
        "data/sdtm",
        "data/adam",
        "programs",
        "outputs",
        "documentation",
      ]);
    });
  });

  it("splits a planned path into its parent and its name", () => {
    expect(parentPath("a/b/c")).to.equal("a/b");
    expect(parentPath("a")).to.equal("");
    expect(folderName("a/b/c")).to.equal("c");
    expect(folderName("a")).to.equal("a");
  });
});
