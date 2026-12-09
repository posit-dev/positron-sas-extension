// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  allowedContextTypes,
  buildStateRequest,
  canContainContexts,
  hasStateCapability,
  isClosed,
} from "../../src/clinical/contexts";
import type { ObjectType, RepositoryItem } from "../../src/clinical/types";

// The shape of the server's /types answer, cut down to what matters.
const types: ObjectType[] = [
  {
    id: "tenant",
    name: "Tenant",
    capabilities: ["MEMBERSHIP"],
    allowableChildTypes: ["organization", "businessunit"],
  },
  {
    id: "organization",
    name: "Organization",
    contextType: true,
    capabilities: ["TOP", "MEMBERSHIP", "FILES"],
    allowableChildTypes: ["project", "folder", "file"],
  },
  {
    id: "businessunit",
    name: "Business Unit",
    contextType: true,
    capabilities: ["TOP", "MEMBERSHIP", "FILES"],
    allowableChildTypes: ["therapeuticarea", "drug", "folder", "file"],
  },
  {
    id: "project",
    name: "Project",
    contextType: true,
    capabilities: ["MEMBERSHIP", "STATE", "FILES"],
    allowableChildTypes: ["analysis", "folder", "file"],
  },
  {
    id: "analysis",
    name: "Analysis",
    contextType: true,
    capabilities: ["MEMBERSHIP", "STATE", "FILES"],
    allowableChildTypes: ["folder", "file"],
  },
  { id: "therapeuticarea", name: "Therapeutic Area", contextType: true },
  { id: "drug", name: "Drug", contextType: true },
  { id: "folder", name: "Folder", capabilities: ["FILES"] },
  { id: "file", name: "File" },
];
const byId = (id: string): ObjectType | undefined =>
  types.find((type) => type.id === id);

const item = (extra: Partial<RepositoryItem> = {}): RepositoryItem => ({
  id: "1",
  name: "Acme",
  path: "/Acme",
  typeId: "organization",
  primaryType: "CONTEXT",
  ...extra,
});

describe("clinical contexts", () => {
  describe("allowedContextTypes", () => {
    it("offers organizations and business units at the top", () => {
      expect(
        allowedContextTypes(byId("tenant"), types).map((type) => type.id),
      ).to.deep.equal(["organization", "businessunit"]);
    });

    it("leaves out folders and files, and keeps the server's order", () => {
      expect(
        allowedContextTypes(byId("businessunit"), types).map((type) => type.id),
      ).to.deep.equal(["therapeuticarea", "drug"]);
      expect(
        allowedContextTypes(byId("organization"), types).map((type) => type.id),
      ).to.deep.equal(["project"]);
    });

    it("offers nothing where only folders and files fit", () => {
      expect(allowedContextTypes(byId("analysis"), types)).to.deep.equal([]);
    });

    it("offers nothing for unknown parents or unknown child types", () => {
      expect(allowedContextTypes(undefined, types)).to.deep.equal([]);
      expect(
        allowedContextTypes(
          { id: "x", name: "X", allowableChildTypes: ["missing"] },
          types,
        ),
      ).to.deep.equal([]);
    });
  });

  describe("canContainContexts", () => {
    it("is true when a type allows a context inside", () => {
      expect(canContainContexts(byId("organization"))).to.be.true;
      expect(canContainContexts(byId("tenant"))).to.be.true;
    });

    it("is false for folders, files and unknown types", () => {
      expect(canContainContexts(byId("analysis"))).to.be.false;
      expect(canContainContexts(byId("folder"))).to.be.false;
      expect(canContainContexts(undefined)).to.be.false;
    });
  });

  describe("state", () => {
    it("only some types can be opened and closed", () => {
      expect(hasStateCapability(byId("project"))).to.be.true;
      expect(hasStateCapability(byId("organization"))).to.be.false;
      expect(hasStateCapability(undefined)).to.be.false;
    });

    it("reads the state of an item", () => {
      expect(isClosed(item({ state: "CLOSED" }))).to.be.true;
      expect(isClosed(item({ state: "ACTIVE" }))).to.be.false;
      expect(isClosed(item())).to.be.false;
    });
  });

  describe("buildStateRequest", () => {
    const projects = [
      item({ path: "/Acme/p1" }),
      item({ id: "2", path: "/Acme/p2" }),
    ];

    it("names the paths and the state", () => {
      expect(
        buildStateRequest(projects, "CLOSED", "done", false),
      ).to.deep.equal({
        paths: ["/Acme/p1", "/Acme/p2"],
        comment: "done",
        cascade: false,
        state: "CLOSED",
      });
    });

    it("cascades only when reopening and asked to", () => {
      expect(buildStateRequest(projects, "ACTIVE", "", true).cascade).to.be
        .true;
      expect(buildStateRequest(projects, "ACTIVE", "", false).cascade).to.be
        .false;
      // The server closes everything inside on its own; the flag is not sent.
      expect(buildStateRequest(projects, "CLOSED", "", true).cascade).to.be
        .false;
    });
  });
});
