// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import { candidatesUrl } from "../../src/clinical/access";
import {
  MANAGER_TEMPLATE,
  buildCreateGroupUrl,
  buildCreateRoleUrl,
  buildGroupMembersUrl,
  buildPrivilegesUpdate,
  buildRoleMembersUpdate,
  buildRoleMembersUrl,
  buildRolePrivilegesUrl,
  buildRolesUrl,
  diffPrivileges,
  parseGroups,
  parsePrivilegeList,
  parseRoles,
  withUpdateMembers,
} from "../../src/clinical/roles";

describe("clinical roles and groups", () => {
  describe("parsing", () => {
    // The shape of a role as a server answers it, cut down.
    const role = {
      id: "r1",
      typeId: "roleassignment",
      name: "Manager",
      displayName: "Manager",
      description: "Full access",
      assignedContextId: "c1",
      definedContextId: "c1",
      inherited: false,
    };

    it("reads roles from a collection, and flags inherited ones", () => {
      const roles = parseRoles({
        items: [
          role,
          {
            ...role,
            id: "r2",
            name: "Viewer",
            displayName: undefined,
            inherited: true,
          },
        ],
      });
      expect(roles).to.deep.equal([
        {
          id: "r1",
          name: "Manager",
          description: "Full access",
          definedContextId: "c1",
          inherited: false,
        },
        {
          id: "r2",
          name: "Viewer",
          description: "Full access",
          definedContextId: "c1",
          inherited: true,
        },
      ]);
    });

    it("skips what is not a role, and a missing collection is empty", () => {
      expect(
        parseRoles({ items: [{ name: "no id" }, "text", null] }),
      ).to.deep.equal([]);
      expect(parseRoles(undefined)).to.deep.equal([]);
      // A single role in a list, as a create answers.
      expect(parseRoles([role])).to.have.length(1);
    });

    it("reads groups", () => {
      expect(
        parseGroups({
          items: [
            { id: "g1", name: "Team", description: "d", contextId: "c1" },
          ],
        }),
      ).to.deep.equal([
        { id: "g1", name: "Team", description: "d", contextId: "c1" },
      ]);
    });

    it("reads privileges", () => {
      expect(
        parsePrivilegeList({
          items: [
            {
              id: "PRIVILEGE_MANAGE_STATE",
              name: "Manage State",
              description: "Can manage state",
            },
            { id: "PRIVILEGE_X" },
          ],
        }),
      ).to.deep.equal([
        {
          id: "PRIVILEGE_MANAGE_STATE",
          name: "Manage State",
          description: "Can manage state",
        },
        { id: "PRIVILEGE_X", name: "PRIVILEGE_X", description: undefined },
      ]);
    });
  });

  describe("urls", () => {
    it("addresses roles and groups by context", () => {
      expect(buildRolesUrl("c 1", 500)).to.equal(
        "/clinicalRepository/roles?contextId=c%201&limit=500",
      );
      expect(buildRolePrivilegesUrl("r1")).to.equal(
        "/clinicalRepository/roles/r1/privileges",
      );
      expect(buildGroupMembersUrl("g1")).to.equal(
        "/clinicalRepository/groups/g1/members",
      );
    });

    it("creates with the name and description in the query", () => {
      expect(buildCreateRoleUrl("c1", "Data Manager", "Does things")).to.equal(
        "/clinicalRepository/roles?contextId=c1&name=Data%20Manager&description=Does%20things",
      );
      expect(buildCreateRoleUrl("c1", "Viewer", undefined)).to.equal(
        "/clinicalRepository/roles?contextId=c1&name=Viewer",
      );
      expect(buildCreateGroupUrl("c1", "Stats", "")).to.equal(
        "/clinicalRepository/groups?contextId=c1&name=Stats",
      );
    });

    it("updates members with an action, and finds candidates for roles", () => {
      expect(withUpdateMembers(buildRoleMembersUrl("r1"))).to.equal(
        "/clinicalRepository/roles/r1/members?action=UPDATE_MEMBERS",
      );
      expect(candidatesUrl(buildRoleMembersUrl("r1"), "an", 20)).to.equal(
        "/clinicalRepository/roles/r1/members/candidates?limit=20&filter=contains(name%2C'an')",
      );
    });
  });

  describe("privileges", () => {
    it("builds the update, leaving out an empty side", () => {
      expect(buildPrivilegesUpdate(["A"], ["B"])).to.deep.equal({
        version: 1,
        addPrivileges: ["A"],
        removePrivileges: ["B"],
      });
      expect(buildPrivilegesUpdate(["A"], [])).to.deep.equal({
        version: 1,
        addPrivileges: ["A"],
      });
      expect(buildPrivilegesUpdate([], [])).to.deep.equal({ version: 1 });
    });

    it("works out what to add and what to remove", () => {
      expect(diffPrivileges(["A", "B"], ["B", "C"])).to.deep.equal({
        add: ["C"],
        remove: ["A"],
      });
      expect(diffPrivileges(["A"], ["A"])).to.deep.equal({
        add: [],
        remove: [],
      });
    });

    it("changes the members of a role like those of a context", () => {
      expect(
        buildRoleMembersUpdate([{ id: "ann", typeId: "user" }], []),
      ).to.deep.equal({
        version: 1,
        addMembers: [{ version: 1, id: "ann", typeId: "user" }],
      });
    });

    it("starts a manager with every privilege", () => {
      expect(MANAGER_TEMPLATE.name).to.equal("Manager");
      expect(MANAGER_TEMPLATE.privileges).to.be.undefined;
    });
  });
});
