// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  AclEntry,
  Permissions,
  Principal,
  allowedPermissions,
  buildCandidatesUrl,
  buildMembersUpdate,
  buildMembersUrl,
  buildPermissionsUpdate,
  deniedPermissions,
  diffPermissions,
  isSpecialPrincipal,
  parentContextName,
  parseAcl,
  parsePrincipals,
  principalLabel,
  withoutMembers,
} from "../../src/clinical/access";

const ann: Principal = {
  id: "ann",
  typeId: "user",
  name: "ann",
  displayName: "Ann (ann)",
};
const bob: Principal = { id: "bob", typeId: "user", name: "bob" };
const team: Principal = { id: "g1", typeId: "group", name: "Statisticians" };

const permissions = (extra: Partial<Permissions> = {}): Permissions => ({
  read: "UNSET",
  write: "UNSET",
  delete: "UNSET",
  admin: "UNSET",
  ...extra,
});

describe("clinical access", () => {
  describe("principals", () => {
    it("shows the display name, else the name, else the id", () => {
      expect(principalLabel(ann)).to.equal("Ann (ann)");
      expect(principalLabel(bob)).to.equal("bob");
      expect(principalLabel({ id: "x", typeId: "user" })).to.equal("x");
    });

    it("reads a collection or a plain list, and skips what is not a principal", () => {
      const items = [
        { id: "ann", typeId: "user", name: "ann", displayName: "Ann (ann)" },
        { typeId: "user" },
        "text",
        { id: "g1", typeId: "group", name: "Statisticians" },
      ];
      const expected = [
        ann,
        {
          id: "g1",
          typeId: "group",
          name: "Statisticians",
          displayName: undefined,
        },
      ];
      expect(parsePrincipals({ items })).to.deep.equal(expected);
      expect(parsePrincipals(items)).to.deep.equal(expected);
      expect(parsePrincipals(undefined)).to.deep.equal([]);
      expect(parsePrincipals({ items: "no" })).to.deep.equal([]);
    });

    it("leaves current members out of the candidates", () => {
      expect(withoutMembers([ann, bob, team], [bob])).to.deep.equal([
        ann,
        team,
      ]);
    });
  });

  describe("urls", () => {
    it("addresses the members of a context by its id", () => {
      expect(buildMembersUrl("a b")).to.equal(
        "/clinicalRepository/memberships/a%20b/members",
      );
    });

    it("asks for candidates, optionally by name", () => {
      expect(buildCandidatesUrl("c1", undefined, 50)).to.equal(
        "/clinicalRepository/memberships/c1/members/candidates?limit=50",
      );
      expect(buildCandidatesUrl("c1", "  ", 50)).to.equal(
        "/clinicalRepository/memberships/c1/members/candidates?limit=50",
      );
      expect(buildCandidatesUrl("c1", "demo", 20)).to.equal(
        "/clinicalRepository/memberships/c1/members/candidates?limit=20&filter=contains(name%2C'demo')",
      );
    });

    it("cannot be broken out of with a quote in the search", () => {
      expect(buildCandidatesUrl("c1", "o'brien", 5)).to.equal(
        "/clinicalRepository/memberships/c1/members/candidates?limit=5&filter=contains(name%2C'obrien')",
      );
    });
  });

  describe("buildMembersUpdate", () => {
    it("names who to add and who to remove", () => {
      expect(buildMembersUpdate([ann, team], [bob])).to.deep.equal({
        version: 1,
        addMembers: [
          { version: 1, id: "ann", typeId: "user" },
          { version: 1, id: "g1", typeId: "group" },
        ],
        removeMembers: [{ version: 1, id: "bob", typeId: "user" }],
      });
    });

    it("leaves out a side with nobody", () => {
      expect(buildMembersUpdate([ann], [])).to.deep.equal({
        version: 1,
        addMembers: [{ version: 1, id: "ann", typeId: "user" }],
      });
      expect(buildMembersUpdate([], [bob])).to.deep.equal({
        version: 1,
        removeMembers: [{ version: 1, id: "bob", typeId: "user" }],
      });
    });
  });

  describe("parseAcl", () => {
    // The shape of a context's permissions on a server.
    const response = {
      version: 1,
      itemId: "ctx",
      owner: { id: "admin", typeId: "user", name: "admin" },
      entries: [
        {
          principal: { id: "admin", typeId: "aclOwner", name: "Owner" },
          readPermission: "ALLOW",
          writePermission: "ALLOW",
          deletePermission: "ALLOW",
          adminPermission: "ALLOW",
        },
        {
          principal: { id: "ctx", typeId: "aclMembers", name: "Members" },
          readPermission: "ALLOW",
          writePermission: "UNSET",
          deletePermission: "DENY",
          adminPermission: "something else",
        },
        { principal: { typeId: "user" } },
      ],
    };

    it("reads the owner and the entries", () => {
      const acl = parseAcl(response);
      expect(acl?.owner?.id).to.equal("admin");
      expect(acl?.entries).to.have.length(2);
      expect(acl?.entries[0].permissions).to.deep.equal(
        permissions({
          read: "ALLOW",
          write: "ALLOW",
          delete: "ALLOW",
          admin: "ALLOW",
        }),
      );
      // Anything but ALLOW and DENY counts as unset.
      expect(acl?.entries[1].permissions).to.deep.equal(
        permissions({ read: "ALLOW", delete: "DENY" }),
      );
    });

    it("gives up on answers that are not an ACL", () => {
      expect(parseAcl(undefined)).to.be.undefined;
      expect(parseAcl({ entries: "no" })).to.be.undefined;
      expect(parseAcl([])).to.be.undefined;
    });

    it("knows the entries that stand for the owner and the members", () => {
      const acl = parseAcl(response);
      expect(acl && isSpecialPrincipal(acl.entries[0].principal)).to.be.true;
      expect(acl && isSpecialPrincipal(acl.entries[1].principal)).to.be.true;
      expect(isSpecialPrincipal(ann)).to.be.false;
    });
  });

  describe("permissions", () => {
    it("lists what is allowed and what is denied, in display order", () => {
      const p = permissions({ read: "ALLOW", delete: "DENY", admin: "ALLOW" });
      expect(allowedPermissions(p)).to.deep.equal(["read", "admin"]);
      expect(deniedPermissions(p)).to.deep.equal(["delete"]);
    });

    it("shows what a change would do", () => {
      expect(
        diffPermissions(
          permissions({ read: "ALLOW" }),
          permissions({ read: "ALLOW", write: "ALLOW", admin: "DENY" }),
        ),
      ).to.deep.equal([
        { permission: "write", from: "UNSET", to: "ALLOW" },
        { permission: "admin", from: "UNSET", to: "DENY" },
      ]);
      expect(diffPermissions(permissions(), permissions())).to.deep.equal([]);
    });

    const entry = (principal: Principal, p: Permissions): AclEntry => ({
      principal,
      permissions: p,
    });

    it("builds the update: additions, updates and removals", () => {
      expect(
        buildPermissionsUpdate({
          additions: [entry(ann, permissions({ read: "ALLOW" }))],
          updates: [
            entry(
              { id: "ctx", typeId: "aclMembers" },
              permissions({ read: "ALLOW", write: "ALLOW" }),
            ),
          ],
          removals: [team],
        }),
      ).to.deep.equal({
        version: 1,
        additions: [
          {
            version: 1,
            principal: { version: 1, id: "ann", typeId: "user" },
            readPermission: "ALLOW",
            writePermission: "UNSET",
            deletePermission: "UNSET",
            adminPermission: "UNSET",
          },
        ],
        updates: [
          {
            version: 1,
            principal: { version: 1, id: "ctx", typeId: "aclMembers" },
            readPermission: "ALLOW",
            writePermission: "ALLOW",
            deletePermission: "UNSET",
            adminPermission: "UNSET",
          },
        ],
        removals: [{ version: 1, id: "g1", typeId: "group" }],
      });
    });

    it("leaves out lists with nothing in them", () => {
      expect(buildPermissionsUpdate({ removals: [bob] })).to.deep.equal({
        version: 1,
        removals: [{ version: 1, id: "bob", typeId: "user" }],
      });
      expect(buildPermissionsUpdate({})).to.deep.equal({ version: 1 });
    });
  });
});

describe("parentContextName", () => {
  it("names the context a context is in", () => {
    expect(parentContextName("/PositDemo/SAS-Demo")).to.equal("PositDemo");
    expect(parentContextName("/Org/Project/Analysis")).to.equal("Project");
  });

  it("has none at the top level", () => {
    expect(parentContextName("/PositDemo")).to.equal(undefined);
    expect(parentContextName("/")).to.equal(undefined);
  });
});
