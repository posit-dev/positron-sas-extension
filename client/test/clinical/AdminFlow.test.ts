// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The administration requests of the extension, sent by the real
// RepositoryModel over real HTTP to a local stand-in for the Clinical
// Repository (client/test/clinical-mock). The stand-in enforces the rules
// found on a real server, so these tests catch a request that is shaped
// wrong, a header sent in the wrong mode, or a missing ETag. They do not
// prove the stand-in is right: see its header comment.
import { authentication } from "vscode";

import { expect } from "chai";
import * as sinon from "sinon";

import { RepositoryModel } from "../../src/clinical/RepositoryModel";
import { adminErrorKind } from "../../src/clinical/admin";
import { Messages, errorMessage } from "../../src/clinical/messages";
import type { RepositoryItem } from "../../src/clinical/types";
import { profileConfig } from "../../src/commands/profile";
import { ConnectionType } from "../../src/components/profile";
import { ClinicalMock, startClinicalMock } from "../clinical-mock/server";

const adminHeader = "x-sas-clinical-authorization";

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("The request was expected to fail.");
}

describe("Clinical administration against the stand-in server", () => {
  let sandbox: sinon.SinonSandbox;
  let mock: ClinicalMock;
  let getSession: sinon.SinonStub;

  /** A model that signs in as `user`: tokens are read once per model. */
  async function modelFor(user: string): Promise<RepositoryModel> {
    getSession.resolves({
      accessToken: mock.tokenFor(user),
      account: { id: user, label: user },
      id: "session",
      scopes: [],
    });
    return new RepositoryModel();
  }

  const start = async (
    options?: Parameters<typeof startClinicalMock>[0],
  ): Promise<void> => {
    mock = await startClinicalMock(options);
    sandbox.stub(profileConfig, "getActiveProfileDetail").returns({
      name: "Viya",
      profile: { connectionType: ConnectionType.Rest, endpoint: mock.url },
    });
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    getSession = sandbox.stub(authentication, "getSession");
  });

  afterEach(async () => {
    sandbox.restore();
    await mock?.close();
  });

  /** The requests the stand-in saw, by method and path. */
  const seen = (method: string, pattern: RegExp) =>
    mock.requests.filter(
      (request) => request.method === method && pattern.test(request.url),
    );

  async function newOrg(model: RepositoryModel, name = "Acme") {
    return model.createContext(undefined, name, "organization");
  }

  /** A Manager role with every privilege, held by `user`. */
  async function giveManager(
    model: RepositoryModel,
    context: RepositoryItem,
    user: string,
  ) {
    const all = await model.getAllPrivileges();
    const role = await model.createRole(context.id, "Manager");
    await model.updateRolePrivileges(
      role.id,
      all.map((privilege) => privilege.id),
      [],
    );
    await model.updateRoleMembers(role.id, [{ id: user, typeId: "user" }], []);
    return role;
  }

  describe("administrator and normal mode", () => {
    beforeEach(() => start());

    it("recognizes an administrator by the groups in the token", async () => {
      expect(await (await modelFor("admin")).isAdmin()).to.be.true;
      expect(await (await modelFor("ann")).isAdmin()).to.be.false;
    });

    it("creates an organization in administrator mode and a project without it", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      expect(org.typeId).to.equal("organization");
      const project = await model.createContext(org, "Trial", "project");
      expect(project.path).to.equal("/Acme/Trial");
      const [first, second] = seen("POST", /\/children\?/);
      expect(first.headers[adminHeader]).to.equal("ADMIN");
      // The server refuses the header inside a context (145022).
      expect(second.headers).to.not.have.property(adminHeader);
    });

    it("offers only the kinds the server allows, where it allows them", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      expect(
        (await model.getContextTypes(undefined)).map((t) => t.id),
      ).to.deep.equal(["organization", "businessunit"]);
      expect((await model.getContextTypes(org)).map((t) => t.id)).to.deep.equal(
        ["project"],
      );
      // A study straight under an organization is refused by the server.
      const error = await failure(model.createContext(org, "Study", "study"));
      expect(adminErrorKind(error)).to.be.undefined;
      expect(errorMessage(error)).to.contain("could not be added");
    });

    it("tells a user who is not an administrator, in plain words", async () => {
      const model = await modelFor("ann");
      const error = await failure(newOrg(model));
      expect(adminErrorKind(error)).to.equal("adminRequired");
      expect(errorMessage(error)).to.equal(Messages.AdminOnly);
    });

    it("renames and deletes an organization in administrator mode", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const renamed = await model.rename(org, "Acme Corp");
      expect(renamed.name).to.equal("Acme Corp");
      await model.deleteContext({
        ...org,
        name: "Acme Corp",
        path: "/Acme Corp",
      });
      const [patch] = seen("PATCH", /\/repository\/items\//);
      const [del] = seen("DELETE", /\/repository\/items\//);
      expect(patch.headers[adminHeader]).to.equal("ADMIN");
      expect(del.headers[adminHeader]).to.equal("ADMIN");
      expect(del.url).to.contain("permanent=true");
      expect(await model.getChildren(undefined)).to.deep.equal([]);
    });
  });

  describe("a context's life", () => {
    beforeEach(() => start());

    it("cannot be closed until a role gives the privilege", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const project = await model.createContext(org, "Trial", "project");
      const status = await model.runStateAction(
        [project],
        "CLOSED",
        "done",
        false,
        () => false,
      );
      expect(status.summary.completionStatus).to.equal("ERROR");
      expect(status.details?.[0].message).to.contain("Manage State");
      // The privileges the extension reads agree.
      expect((await model.getPrivileges(project.id))?.manageState).to.be.false;
    });

    it("closes with its contents, reopens only as asked, and then deletes", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const project = await model.createContext(org, "Trial", "project");
      const analysis = await model.createContext(
        project,
        "Primary",
        "analysis",
      );
      await giveManager(model, org, "admin");
      expect((await model.getPrivileges(project.id))?.manageState).to.be.true;

      const closed = await model.runStateAction(
        [project],
        "CLOSED",
        "",
        false,
        () => false,
      );
      expect(closed.summary.completionStatus).to.equal("INFO");
      expect((await model.getItem(project.id)).state).to.equal("CLOSED");
      // Closing closed what is inside, whatever the flag says.
      expect((await model.getItem(analysis.id)).state).to.equal("CLOSED");

      await model.runStateAction([project], "ACTIVE", "", false, () => false);
      expect((await model.getItem(project.id)).state).to.equal("ACTIVE");
      // Reopening only the project left the analysis closed...
      expect((await model.getItem(analysis.id)).state).to.equal("CLOSED");
      // ...and a closed context inside blocks deleting the project.
      const error = await failure(model.deleteContext(project));
      expect(adminErrorKind(error)).to.equal("closedItem");
      expect(errorMessage(error)).to.equal(Messages.ClosedItem);

      await model.runStateAction([project], "ACTIVE", "", true, () => false);
      expect((await model.getItem(analysis.id)).state).to.equal("ACTIVE");
      await model.deleteContext(project);
      expect(await model.getChildren(org)).to.deep.equal([]);
    });

    it("needs the Permanently Delete privilege to delete inside an organization", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const project = await model.createContext(org, "Trial", "project");
      const error = await failure(model.deleteContext(project));
      expect(adminErrorKind(error)).to.equal("privilegeMissing");
    });

    it("takes the roles and groups of a deleted organization with it", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      await giveManager(model, org, "admin");
      await model.createGroup(org.id, "Team");
      await model.deleteContext(org);
      const other = await newOrg(model, "Other");
      expect(await model.getRoles(other.id)).to.deep.equal([]);
      expect(await model.getGroups(other.id)).to.deep.equal([]);
    });
  });

  describe("members, permissions and owner", () => {
    beforeEach(() => start());

    it("adds and removes members with the membership's ETag", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      expect((await model.getMembers(org.id)).map((m) => m.id)).to.deep.equal([
        "admin",
      ]);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      expect((await model.getMembers(org.id)).map((m) => m.id)).to.deep.equal([
        "admin",
        "ann",
      ]);
      await model.updateMembers(org.id, [], [{ id: "admin", typeId: "user" }]);
      expect((await model.getMembers(org.id)).map((m) => m.id)).to.deep.equal([
        "ann",
      ]);
      const [patch] = seen("PATCH", /\/members\?action=UPDATE_MEMBERS/);
      expect(patch.headers["if-match"]).to.match(/^"v\d+"$/);
    });

    it("searches the candidates on the server", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const found = await model.getMemberCandidates(org.id, "an");
      expect(found.map((c) => c.id)).to.deep.equal(["ann"]);
      expect(
        (await model.getMemberCandidates(org.id, undefined)).length,
      ).to.equal(3);
    });

    it("reads and changes the permissions and the owner", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const acl = await model.getAcl(org.id);
      expect(acl?.entries.map((e) => e.principal.typeId)).to.deep.equal([
        "aclOwner",
        "aclMembers",
      ]);
      await model.updatePermissions(org.id, {
        updates: [
          {
            principal: { id: org.id, typeId: "aclMembers" },
            permissions: {
              read: "ALLOW",
              write: "ALLOW",
              delete: "DENY",
              admin: "UNSET",
            },
          },
        ],
        additions: [
          {
            principal: { id: "ann", typeId: "user" },
            permissions: {
              read: "ALLOW",
              write: "UNSET",
              delete: "UNSET",
              admin: "UNSET",
            },
          },
        ],
      });
      const changed = await model.getAcl(org.id);
      expect(changed?.entries).to.have.length(3);
      expect(changed?.entries[1].permissions.write).to.equal("ALLOW");
      expect(changed?.entries[1].permissions.delete).to.equal("DENY");
      // The owner must be a member of the context.
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      await model.setOwner(org.id, "ann");
      expect((await model.getAcl(org.id))?.owner?.id).to.equal("ann");
      // The query parameter is `owner`, not `ownerId`.
      expect(seen("PUT", /\/owner\?owner=ann$/)).to.have.length(1);
    });

    it("cannot make someone who is not a member the owner", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      // The server answers with a 500 that explains itself only in details.
      const error = await failure(model.setOwner(org.id, "ann"));
      expect(errorMessage(error)).to.contain("server has encountered an error");
      expect(await model.getAcl(org.id).then((acl) => acl?.owner?.id)).to.equal(
        "admin",
      );
    });

    it("sends no administrator header for these when the server does not ask", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      await model.setOwner(org.id, "ann");
      // Creating the organization needed the header; changing who has access
      // to it did not, so it was not sent.
      const changes = mock.requests.filter(
        (request) => request.method === "PATCH" || request.method === "PUT",
      );
      expect(changes).to.have.length(2);
      for (const request of changes) {
        expect(request.headers).to.not.have.property(adminHeader);
      }
    });
  });

  describe("when the server wants administrator mode for a top-level context", () => {
    beforeEach(() => start({ requireAdminModeForTopLevelAccess: true }));

    it("repeats a refused change in administrator mode, for an administrator", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      const patches = seen("PATCH", /\/members\?action=UPDATE_MEMBERS/);
      expect(patches).to.have.length(2);
      expect(patches[0].headers).to.not.have.property(adminHeader);
      expect(patches[1].headers[adminHeader]).to.equal("ADMIN");
      expect((await model.getMembers(org.id)).map((m) => m.id)).to.include(
        "ann",
      );
    });

    it("does the same for permissions, the owner and roles", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      await model.setOwner(org.id, "ann");
      await model.updatePermissions(org.id, {
        removals: [{ id: org.id, typeId: "aclMembers" }],
      });
      await model.createRole(org.id, "Reader");
      for (const pattern of [
        /\/owner\?/,
        /\/permissions\?/,
        /\/roles\?contextId/,
      ]) {
        const requests = mock.requests.filter(
          (r) => pattern.test(r.url) && r.method !== "GET",
        );
        expect(requests, String(pattern)).to.have.length(2);
        expect(requests[1].headers[adminHeader]).to.equal("ADMIN");
      }
    });

    it("lets the refusal stand for a user who is not an administrator", async () => {
      const admin = await modelFor("admin");
      const org = await newOrg(admin);
      const model = await modelFor("ann");
      const error = await failure(
        model.updateMembers(org.id, [{ id: "bob", typeId: "user" }], []),
      );
      expect(adminErrorKind(error)).to.equal("adminRequired");
      expect(seen("PATCH", /\/members\?action=UPDATE_MEMBERS/)).to.have.length(
        1,
      );
    });
  });

  describe("an administrator who does not own a top-level context", () => {
    beforeEach(() => start());

    /** An organization the administrator created and then gave to ann. */
    async function givenAway(model: RepositoryModel) {
      const org = await newOrg(model);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      await model.setOwner(org.id, "ann");
      mock.requests.length = 0;
      return org;
    }

    it("changes members in administrator mode, after the server asks for a privilege", async () => {
      const model = await modelFor("admin");
      const org = await givenAway(model);
      await model.updateMembers(org.id, [{ id: "bob", typeId: "user" }], []);
      // Without a role the server refuses the change (145200); an
      // administrator is repeated in administrator mode, which it accepts.
      const patches = seen("PATCH", /\/members\?action=UPDATE_MEMBERS/);
      expect(patches).to.have.length(2);
      expect(patches[0].headers).to.not.have.property(adminHeader);
      expect(patches[1].headers[adminHeader]).to.equal("ADMIN");
      expect((await model.getMembers(org.id)).map((m) => m.id)).to.include(
        "bob",
      );
    });

    it("takes the ownership back the same way (145193, then administrator mode)", async () => {
      const model = await modelFor("admin");
      const org = await givenAway(model);
      await model.setOwner(org.id, "admin");
      const puts = seen("PUT", /\/owner\?owner=admin$/);
      expect(puts).to.have.length(2);
      expect(puts[1].headers[adminHeader]).to.equal("ADMIN");
      expect((await model.getAcl(org.id))?.owner?.id).to.equal("admin");
    });

    it("may act on it in administrator mode, which the extension knows before it asks", async () => {
      const model = await modelFor("admin");
      const org = await givenAway(model);
      expect(await model.canUseAdminMode(org)).to.be.true;
      // ...but not inside it, where the header is refused.
      const project = await model.createContext(org, "Trial", "project");
      expect(await model.canUseAdminMode(project)).to.be.false;
      expect(await (await modelFor("ann")).canUseAdminMode(org)).to.be.false;
    });

    it("is refused inside a context, and the first refusal is the one reported", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const project = await model.createContext(org, "Trial", "project");
      await model.updateMembers(
        project.id,
        [{ id: "ann", typeId: "user" }],
        [],
      );
      await model.setOwner(project.id, "ann");
      mock.requests.length = 0;
      const error = await failure(
        model.updateMembers(project.id, [{ id: "bob", typeId: "user" }], []),
      );
      expect(adminErrorKind(error)).to.equal("privilegeMissing");
      const patches = seen("PATCH", /\/members\?action=UPDATE_MEMBERS/);
      expect(patches).to.have.length(2);
      expect(patches[1].headers[adminHeader]).to.equal("ADMIN");
    });

    it("is not repeated for a user who is not an administrator", async () => {
      const admin = await modelFor("admin");
      const org = await newOrg(admin);
      await admin.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      const model = await modelFor("ann");
      mock.requests.length = 0;
      const error = await failure(
        model.updateMembers(org.id, [{ id: "bob", typeId: "user" }], []),
      );
      expect(adminErrorKind(error)).to.equal("privilegeMissing");
      expect(seen("PATCH", /\/members\?action=UPDATE_MEMBERS/)).to.have.length(
        1,
      );
    });
  });

  describe("roles and groups", () => {
    beforeEach(() => start());

    it("creates a role, sets its privileges and members, and deletes it", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const role = await model.createRole(org.id, "Reviewer", "Reads things");
      await model.updateRolePrivileges(
        role.id,
        ["PRIVILEGE_MANAGE_STATE", "PRIVILEGE_SIGN_FILE"],
        [],
      );
      await model.updateRolePrivileges(role.id, [], ["PRIVILEGE_SIGN_FILE"]);
      expect(
        (await model.getRolePrivileges(role.id)).map((p) => p.id),
      ).to.deep.equal(["PRIVILEGE_MANAGE_STATE"]);
      await model.updateRoleMembers(
        role.id,
        [{ id: "admin", typeId: "user" }],
        [],
      );
      expect(
        (await model.getRoleMembers(role.id)).map((m) => m.id),
      ).to.deep.equal(["admin"]);
      expect((await model.getRoles(org.id)).map((r) => r.name)).to.deep.equal([
        "Reviewer",
      ]);
      await model.deleteRole(role.id);
      expect(await model.getRoles(org.id)).to.deep.equal([]);
    });

    it("lets only members of the context hold a role", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const role = await model.createRole(org.id, "Reviewer");
      // Only the creator is a member of a new context.
      expect(
        (await model.getRoleMemberCandidates(role.id, undefined)).map(
          (c) => c.id,
        ),
      ).to.deep.equal(["admin"]);
      await model.updateMembers(org.id, [{ id: "ann", typeId: "user" }], []);
      expect(
        (await model.getRoleMemberCandidates(role.id, undefined)).map(
          (c) => c.id,
        ),
      ).to.deep.equal(["admin", "ann"]);
      await model.updateRoleMembers(
        role.id,
        [{ id: "ann", typeId: "user" }],
        [],
      );
      expect(
        (await model.getRoleMemberCandidates(role.id, undefined)).map(
          (c) => c.id,
        ),
      ).to.deep.equal(["admin"]);
    });

    it("lists a role only where it was created, but its privileges apply below", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const project = await model.createContext(org, "Trial", "project");
      await giveManager(model, org, "admin");
      // Checked on a server: the project's own list is empty...
      expect(await model.getRoles(project.id)).to.deep.equal([]);
      expect((await model.getRoles(org.id)).map((r) => r.name)).to.deep.equal([
        "Manager",
      ]);
      // ...although the role gives its members privileges in the project.
      expect((await model.getPrivileges(project.id))?.manageState).to.be.true;
    });

    it("creates a group, adds and removes its members, and deletes it", async () => {
      const model = await modelFor("admin");
      const org = await newOrg(model);
      const group = await model.createGroup(org.id, "Statisticians");
      await model.updateGroupMembers(
        group.id,
        [{ id: "admin", typeId: "user" }],
        [],
      );
      expect(
        (await model.getGroupMembers(group.id)).map((m) => m.id),
      ).to.deep.equal(["admin"]);
      await model.updateGroupMembers(
        group.id,
        [],
        [{ id: "admin", typeId: "user" }],
      );
      expect(await model.getGroupMembers(group.id)).to.deep.equal([]);
      await model.deleteGroup(group.id);
      expect(await model.getGroups(org.id)).to.deep.equal([]);
      // The server insists on a Content-Type even though there is no body.
      const [create] = seen("POST", /\/groups\?/);
      expect(create.headers["content-type"]).to.contain("application/json");
    });
  });

  describe("the stand-in itself", () => {
    beforeEach(() => start());

    it("refuses what the real server refuses", async () => {
      const token = mock.tokenFor("admin");
      const call = (
        method: string,
        path: string,
        headers: Record<string, string> = {},
      ) =>
        fetch(`${mock.url}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...headers },
        });
      // No token.
      expect(
        (await fetch(`${mock.url}/clinicalRepository/types`)).status,
      ).to.equal(401);
      // A group without a Content-Type: 415.
      const model = await modelFor("admin");
      const org = await newOrg(model);
      expect(
        (
          await call(
            "POST",
            `/clinicalRepository/groups?contextId=${org.id}&name=x`,
          )
        ).status,
      ).to.equal(415);
      // A members update without If-Match: 428.
      expect(
        (
          await call(
            "PATCH",
            `/clinicalRepository/memberships/${org.id}/members?action=UPDATE_MEMBERS`,
            { "content-type": "application/json" },
          )
        ).status,
      ).to.equal(428);
      // A context cannot be deleted softly.
      expect(
        (
          await call(
            "DELETE",
            `/clinicalRepository/repository/items/${org.id}?permanent=false`,
            { "x-sas-clinical-authorization": "ADMIN" },
          )
        ).status,
      ).to.equal(400);
    });
  });
});
