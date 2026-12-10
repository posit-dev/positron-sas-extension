// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  AccessReportContext,
  AccessReportLabels,
  accessCsv,
  accessReportTitle,
  renderAccessReport,
} from "../../src/clinical/accessReportRender";

// Every label is its own key, which keeps the expectations readable.
const labels: AccessReportLabels = {
  title: "title",
  context: "context",
  location: "location",
  type: "type",
  state: "state",
  owner: "owner",
  members: "members",
  roles: "roles",
  groups: "groups",
  privileges: "privileges",
  permissions: "permissions",
  allowed: "allowed",
  denied: "denied",
  inherited: "inherited",
  name: "name",
  who: "who",
  kind: "kind",
  subject: "subject",
  detail: "detail",
  none: "none",
  notAvailable: "notAvailable",
  truncated: "left out {count} of at most {max}",
  generated: "generated",
};

const org: AccessReportContext = {
  name: "Acme <Corp>",
  path: "/Acme",
  typeName: "Organization",
  state: "ACTIVE",
  owner: "admin",
  members: ["ann", "bob"],
  roles: [
    {
      name: "Manager",
      inherited: false,
      privileges: ["Manage State", "Manage Roles"],
      members: ["ann"],
    },
    { name: "Viewer", inherited: true, privileges: [], members: undefined },
  ],
  groups: [{ name: "Stats", members: ["bob"] }],
  permissions: [
    { who: "Owner", allowed: ["Read", "Write"], denied: [] },
    { who: "Members", allowed: ["Read"], denied: ["Delete"] },
  ],
};
const project: AccessReportContext = {
  name: "Trial",
  path: "/Acme/Trial",
  members: [],
  roles: [],
  groups: [],
  permissions: [],
};
const generatedAt = new Date("2026-12-09T10:00:00Z");

describe("clinical access report", () => {
  it("titles the report after the first context", () => {
    expect(accessReportTitle([org], labels)).to.equal("title: Acme <Corp>");
    expect(accessReportTitle([], labels)).to.equal("title: ");
  });

  it("shows members, roles with privileges, groups and permissions", () => {
    const html = renderAccessReport([org], labels, { generatedAt });
    expect(html).to.include("<h2>Acme &lt;Corp&gt;</h2>");
    expect(html).to.include("<code>/Acme</code>");
    expect(html).to.include("ann, bob");
    expect(html).to.include("Manage State, Manage Roles");
    expect(html).to.include("Stats");
    expect(html).to.include("Members");
    // The permissions: who is allowed and who is denied what.
    expect(html).to.include("Read, Write");
    expect(html).to.include("Delete");
  });

  it("marks inherited roles and what cannot be read", () => {
    const html = renderAccessReport([org], labels, { generatedAt });
    expect(html).to.include("(inherited)");
    // The Viewer role's members were not readable.
    expect(html).to.include('<span class="muted">notAvailable</span>');
    // A role with no privileges says none, not nothing.
    expect(html).to.include('<span class="muted">none</span>');
  });

  it("says so when a whole section is not available", () => {
    const html = renderAccessReport(
      [{ ...org, roles: undefined, groups: undefined, permissions: undefined }],
      labels,
      { generatedAt },
    );
    expect(html.match(/<p class="muted">notAvailable<\/p>/g)).to.have.length(3);
  });

  it("shows contexts inside one level deeper, in the order given", () => {
    const html = renderAccessReport([org, project], labels, { generatedAt });
    expect(html.indexOf("<h2>Acme")).to.be.lessThan(html.indexOf("<h3>Trial"));
  });

  it("notes the contexts left out", () => {
    expect(
      renderAccessReport([org], labels, { generatedAt, leftOut: 4, max: 30 }),
    ).to.include("left out 4 of at most 30");
    expect(renderAccessReport([org], labels, { generatedAt })).to.not.include(
      "left out",
    );
  });

  it("escapes what the server says", () => {
    const html = renderAccessReport(
      [{ ...org, members: ["<script>alert(1)</script>"] }],
      labels,
      { generatedAt },
    );
    expect(html).to.not.include("<script>alert");
    expect(html).to.include("&lt;script&gt;");
  });

  describe("accessCsv", () => {
    it("has one row per fact, under the label headings", () => {
      const lines = accessCsv([org], labels).trimEnd().split("\r\n");
      expect(lines[0]).to.equal("context,kind,subject,detail");
      expect(lines).to.include("/Acme,members,ann,");
      expect(lines).to.include(
        "/Acme,roles,Manager,Manage State; Manage Roles",
      );
      expect(lines).to.include("/Acme,roles: members,Manager,ann");
      expect(lines).to.include("/Acme,roles,Viewer (inherited),");
      expect(lines).to.include("/Acme,groups,Stats,bob");
      // A detail with a comma is quoted.
      expect(lines).to.include(
        '/Acme,permissions,Owner,"allowed: Read, Write"',
      );
    });

    it("covers every context, and joins allowed and denied", () => {
      const csv = accessCsv([org, project], labels);
      expect(csv).to.include(
        "/Acme,permissions,Members,allowed: Read; denied: Delete",
      );
      // The second context has nothing to list, so it adds no rows.
      expect(csv).to.not.include("/Acme/Trial");
    });

    it("leaves out what could not be read", () => {
      const csv = accessCsv(
        [{ ...org, members: undefined, roles: undefined, groups: undefined }],
        labels,
      );
      expect(csv).to.not.include(",members,");
      expect(csv).to.not.include(",roles,");
    });
  });
});
