// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { authentication } from "vscode";

import axios, {
  AxiosError,
  AxiosHeaders,
  AxiosInstance,
  HeadersDefaults,
} from "axios";
import { expect } from "chai";
import * as sinon from "sinon";
import { StubbedInstance, stubInterface } from "ts-sinon";

import { RepositoryModel } from "../../src/clinical/RepositoryModel";
import { adminErrorKind } from "../../src/clinical/admin";
import { buildAuditEntriesUrl } from "../../src/clinical/auditQuery";
import type { RepositoryItem } from "../../src/clinical/types";
import { profileConfig } from "../../src/commands/profile";
import { ConnectionType } from "../../src/components/profile";

const folder: RepositoryItem = {
  id: "10",
  name: "adam",
  path: "/Acme/Study1/adam",
  typeId: "folder",
  primaryType: "FOLDER",
};
const file: RepositoryItem = {
  id: "11",
  name: "adsl.sas",
  path: "/Acme/Study1/adam/adsl.sas",
  typeId: "sasprogram",
  primaryType: "FILE",
};

describe("Clinical RepositoryModel", () => {
  let sandbox: sinon.SinonSandbox;
  let connection: StubbedInstance<AxiosInstance>;
  let model: RepositoryModel;
  let getSession: sinon.SinonStub;
  let createConnection: sinon.SinonStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    getSession = sandbox.stub(authentication, "getSession").resolves({
      accessToken: "token-1",
      account: { id: "me", label: "Me" },
      id: "session",
      scopes: [],
    });
    sandbox.stub(profileConfig, "getActiveProfileDetail").returns({
      name: "Viya",
      profile: {
        connectionType: ConnectionType.Rest,
        endpoint: "https://viya.example.com",
      },
    });
    connection = stubInterface<AxiosInstance>();
    connection.interceptors.response = {
      use: () => 0,
      eject: () => undefined,
      clear: () => undefined,
    };
    const headers: HeadersDefaults = {
      common: { Authorization: "" },
      put: {},
      post: {},
      patch: {},
      delete: {},
      head: {},
      get: {},
    };
    connection.defaults = {
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      headers: headers as AxiosInstance["defaults"]["headers"],
    };
    createConnection = sandbox.stub(axios, "create").returns(connection);
    model = new RepositoryModel();
  });

  afterEach(() => sandbox.restore());

  it("authenticates with the SAS Viya sign-in", async () => {
    expect(await model.getCurrentUserId()).to.equal("me");
    expect(connection.defaults.headers.common.Authorization).to.equal(
      "Bearer token-1",
    );
  });

  it("replays a 401 request with the refreshed token", async () => {
    // Capture the response interceptor that the model installs on its connection.
    let onRejected: ((error: AxiosError) => Promise<unknown>) | undefined;
    const replay = sandbox.stub().resolves({ status: 200 });
    const replayConnection = Object.assign(replay, {
      defaults: connection.defaults,
      interceptors: {
        response: {
          use: (
            _onFulfilled: unknown,
            rejected: (error: AxiosError) => Promise<unknown>,
          ) => {
            onRejected = rejected;
            return 0;
          },
          eject: () => undefined,
          clear: () => undefined,
        },
      },
    });
    createConnection.returns(replayConnection);
    getSession.onSecondCall().resolves({
      accessToken: "token-2",
      account: { id: "me", label: "Me" },
      id: "session",
      scopes: [],
    });

    await model.getCurrentUserId();
    expect(connection.defaults.headers.common.Authorization).to.equal(
      "Bearer token-1",
    );

    // The failed request already carries the old token in its own headers.
    const config = {
      headers: AxiosHeaders.from({ Authorization: "Bearer token-1" }),
    };
    const failure = new AxiosError("Unauthorized", "ERR_BAD_REQUEST", config);
    failure.response = {
      status: 401,
      statusText: "Unauthorized",
      data: "",
      headers: {},
      config,
    };
    await onRejected?.(failure);

    expect(connection.defaults.headers.common.Authorization).to.equal(
      "Bearer token-2",
    );
    expect(replay.calledOnce).to.equal(true);
    expect(replay.firstCall.args[0].headers.Authorization).to.equal(
      "Bearer token-2",
    );
  });

  it("lists the root by path and follows next links", async () => {
    connection.get
      .withArgs("/clinicalRepository/repository/paths?path=%2F")
      .resolves({ data: { id: "1" } });
    connection.get
      .withArgs(
        "/clinicalRepository/repository/items/1/children?start=0&limit=500&includeSynchronizationInfo=true",
      )
      .resolves({
        data: {
          count: 1,
          items: [folder],
          links: [{ rel: "next", href: "/next-page" }],
        },
      });
    connection.get.withArgs("/next-page").resolves({
      data: { count: 1, items: [file], links: [] },
    });

    const children = await model.getChildren(undefined);
    expect(children.map((c) => c.id)).to.deep.equal(["10", "11"]);
  });

  it("creates folders without a request body", async () => {
    connection.post.resolves({ data: { ...folder, id: "12", name: "new" } });
    await model.createFolder(folder, "new folder");
    const [url, body, config] = connection.post.firstCall.args;
    expect(url).to.equal(
      "/clinicalRepository/repository/items/10/children?name=new%20folder&type=FOLDER",
    );
    expect(body).to.be.undefined;
    // The children endpoint answers the item media type with 406 (#121).
    expect(config?.headers?.Accept).to.equal("application/json");
  });

  it("renames with the item's current ETag", async () => {
    connection.get.resolves({ data: file, headers: { etag: '"v7"' } });
    connection.patch.resolves({ data: { ...file, name: "adsl2.sas" } });
    await model.rename(file, "adsl2.sas");
    const [url, body, config] = connection.patch.firstCall.args;
    expect(url).to.equal("/clinicalRepository/repository/items/11");
    expect(body).to.deep.equal({ name: "adsl2.sas" });
    expect(config?.headers?.["If-Match"]).to.equal('"v7"');
  });

  it("uploads with expand, comment and version", async () => {
    connection.put.resolves({ data: file });
    await model.upload(
      folder,
      "a b.zip",
      new Uint8Array([1]),
      true,
      "first load",
      "1.0",
    );
    const [url, body, config] = connection.put.firstCall.args;
    expect(url).to.equal(
      "/clinicalRepository/repository/items/10/content?name=a%20b.zip&expand=true&comment=first%20load&fileVersion=1.0",
    );
    // multipart/form-data with one `file` part named after the upload; axios
    // adds the Content-Type and boundary itself, so none is set here.
    expect(body).to.be.instanceOf(FormData);
    const form = body instanceof FormData ? body : new FormData();
    const part = form.get("file");
    expect(part).to.be.instanceOf(File);
    expect(part).to.have.property("name", "a b.zip");
    expect(part).to.have.property("size", 1);
    expect([...form.keys()]).to.deep.equal(["file"]);
    expect(config?.headers?.["Content-Type"]).to.be.undefined;
  });

  it("does not version an upload unless asked to", async () => {
    connection.put.resolves({ data: file });
    await model.upload(folder, "a.sas", new Uint8Array([1]), false);
    expect(connection.put.firstCall.args[0]).to.equal(
      "/clinicalRepository/repository/items/10/content?name=a.sas&expand=false",
    );
    await model.upload(folder, "a.sas", new Uint8Array([1]), false, "", "");
    expect(connection.put.secondCall.args[0]).to.not.include("fileVersion");
  });

  it("sends version keywords in upper case", async () => {
    connection.put.resolves({ data: file });
    await model.upload(
      folder,
      "a.sas",
      new Uint8Array([1]),
      false,
      "",
      "major",
    );
    expect(connection.put.firstCall.args[0]).to.include("&fileVersion=MAJOR");
  });

  it("downloads one item or several by id filter", async () => {
    connection.post.resolves({ data: new Uint8Array([7]).buffer });
    expect(await model.download([file])).to.deep.equal(new Uint8Array([7]));
    expect(connection.post.firstCall.args[0]).to.equal(
      "/clinicalRepository/repository/items/11/content",
    );
    await model.download([file, folder]);
    expect(connection.post.secondCall.args[0]).to.equal(
      "/clinicalRepository/repository/files/content",
    );
    expect(connection.post.secondCall.args[1]).to.deep.equal({
      filter: "in(id,'11','10')",
    });
  });

  it("checks out through the workspace batch API and polls the status", async () => {
    connection.post.resolves({
      headers: { location: "/clinicalActionStatus/actionstatus/act-1" },
    });
    connection.get
      .withArgs("/clinicalActionStatus/actionstatus/act-1")
      .resolves({
        data: {
          summary: {
            endTimeStamp: "2026-10-26T12:00:00Z",
            completionStatus: "INFO",
          },
        },
      });

    const status = await model.runCheckoutAction(
      "REPOSITORY_CHECK_OUT",
      [file],
      true,
      () => false,
    );
    expect(status.summary.completionStatus).to.equal("INFO");
    const [url, body] = connection.post.firstCall.args;
    expect(url).to.match(
      /^\/clinicalRepository\/workspaces\/@currentUser\/items\/batch\?action=REPOSITORY_CHECK_OUT&clientId=[0-9a-f-]{36}$/,
    );
    expect(body).to.deep.equal({ paths: [file.path], copyContent: true });
  });

  it("runs any batch action on the endpoint it is given", async () => {
    connection.post.resolves({
      headers: { location: "/clinicalActionStatus/actionstatus/act-3" },
    });
    connection.get
      .withArgs("/clinicalActionStatus/actionstatus/act-3")
      .resolves({
        data: { summary: { endTimeStamp: "2026-10-26T12:00:00Z" } },
      });
    await model.runBatchAction(
      "/clinicalRepository/repository/items/batch",
      "ENABLE_VERSIONING",
      { comment: "c" },
      () => false,
    );
    const [url, body] = connection.post.firstCall.args;
    expect(url).to.match(
      /^\/clinicalRepository\/repository\/items\/batch\?action=ENABLE_VERSIONING&clientId=[0-9a-f-]{36}$/,
    );
    expect(body).to.deep.equal({ comment: "c" });
  });

  it("fails when a batch action returns no status to poll", async () => {
    connection.post.resolves({ headers: {} });
    let message = "";
    try {
      await model.runBatchAction("/b", "X", [], () => false);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).to.equal("The server did not return an action status.");
  });

  it("sends a plain path list to undo a check out", async () => {
    connection.post.resolves({
      headers: { location: "/clinicalActionStatus/actionstatus/act-2" },
    });
    connection.get.resolves({
      data: { summary: { endTimeStamp: "x", completionStatus: "INFO" } },
    });
    await model.runCheckoutAction("UNDO_CHECKOUT", [file], false, () => false);
    expect(connection.post.firstCall.args[0]).to.include(
      "action=UNDO_CHECKOUT",
    );
    expect(connection.post.firstCall.args[1]).to.deep.equal([file.path]);
  });

  it("generates a signature key and returns its QR code", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ";
    connection.post.resolves({ data: png });
    expect(await model.generateSignatureKey()).to.equal(png);
    const [url, body, config] = connection.post.firstCall.args;
    expect(url).to.equal("/clinicalRepository/repository/signatureKeys");
    expect(body).to.equal(undefined);
    expect(config?.responseType).to.equal("text");
  });

  it("deletes softly, to the recycle bin", async () => {
    connection.delete.resolves({});
    await model.delete(file);
    expect(connection.delete.firstCall.args[0]).to.equal(
      "/clinicalRepository/repository/items/11?permanent=false",
    );
  });

  describe("contexts", () => {
    const org: RepositoryItem = {
      id: "2",
      name: "Acme",
      path: "/Acme",
      typeId: "organization",
      primaryType: "CONTEXT",
    };
    const project: RepositoryItem = {
      id: "3",
      name: "Trial",
      path: "/Acme/Trial",
      typeId: "project",
      primaryType: "CONTEXT",
    };
    const adminHeader = "X-SAS-Clinical-Authorization";

    beforeEach(() => {
      connection.get.withArgs("/clinicalRepository/types").resolves({
        data: {
          items: [
            {
              id: "tenant",
              name: "Tenant",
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
              allowableChildTypes: ["folder", "file"],
            },
            {
              id: "project",
              name: "Project",
              contextType: true,
              capabilities: ["MEMBERSHIP", "STATE", "FILES"],
              allowableChildTypes: ["folder", "file"],
            },
          ],
        },
      });
      connection.get
        .withArgs("/clinicalRepository/repository/paths?path=%2F")
        .resolves({ data: { id: "1" } });
    });

    it("lists the context types the server allows, at the top and inside", async () => {
      expect(
        (await model.getContextTypes(undefined)).map((type) => type.id),
      ).to.deep.equal(["organization", "businessunit"]);
      expect(
        (await model.getContextTypes(org)).map((type) => type.id),
      ).to.deep.equal(["project"]);
      expect(await model.getContextTypes(project)).to.deep.equal([]);
    });

    it("creates a top-level context in administrator mode", async () => {
      connection.post.resolves({ data: org });
      await model.createContext(undefined, "Acme Corp", "organization");
      const [url, body, config] = connection.post.firstCall.args;
      expect(url).to.equal(
        "/clinicalRepository/repository/items/1/children?name=Acme%20Corp&type=CONTEXT&typeId=organization",
      );
      expect(body).to.be.undefined;
      expect(config?.headers?.Accept).to.equal("application/json");
      expect(config?.headers?.[adminHeader]).to.equal("ADMIN");
    });

    it("creates a context inside another without administrator mode", async () => {
      connection.post.resolves({ data: project });
      await model.createContext(org, "Trial", "project");
      const [url, , config] = connection.post.firstCall.args;
      expect(url).to.equal(
        "/clinicalRepository/repository/items/2/children?name=Trial&type=CONTEXT&typeId=project",
      );
      // The server refuses the header inside a context (error 145022).
      expect(config?.headers).to.not.have.property(adminHeader);
    });

    it("renames a top-level context in administrator mode only", async () => {
      connection.get
        .withArgs(
          "/clinicalRepository/repository/items/2?includeSynchronizationInfo=true",
        )
        .resolves({ data: org, headers: { etag: '"o1"' } });
      connection.get
        .withArgs(
          "/clinicalRepository/repository/items/3?includeSynchronizationInfo=true",
        )
        .resolves({ data: project, headers: { etag: '"p1"' } });
      connection.patch.resolves({ data: org });
      await model.rename(org, "Acme Corp");
      expect(
        connection.patch.firstCall.args[2]?.headers?.[adminHeader],
      ).to.equal("ADMIN");
      await model.rename(project, "Trial 2");
      expect(connection.patch.secondCall.args[2]?.headers).to.not.have.property(
        adminHeader,
      );
    });

    it("deletes a context for good with its ETag", async () => {
      connection.get
        .withArgs(
          "/clinicalRepository/repository/items/3?includeSynchronizationInfo=true",
        )
        .resolves({ data: project, headers: { etag: '"p1"' } });
      connection.delete.resolves({});
      await model.deleteContext(project);
      const [url, config] = connection.delete.firstCall.args;
      // A context cannot be deleted softly (error 145020).
      expect(url).to.equal(
        "/clinicalRepository/repository/items/3?permanent=true",
      );
      expect(config?.headers?.["If-Match"]).to.equal('"p1"');
      expect(config?.headers).to.not.have.property(adminHeader);
    });

    it("deletes a top-level context in administrator mode", async () => {
      connection.get
        .withArgs(
          "/clinicalRepository/repository/items/2?includeSynchronizationInfo=true",
        )
        .resolves({ data: org, headers: { etag: '"o1"' } });
      connection.delete.resolves({});
      await model.deleteContext(org);
      expect(
        connection.delete.firstCall.args[1]?.headers?.[adminHeader],
      ).to.equal("ADMIN");
    });

    it("opens and closes contexts with the STATE batch action", async () => {
      connection.post.resolves({
        headers: { location: "/clinicalActionStatus/actionstatus/act-9" },
      });
      connection.get
        .withArgs("/clinicalActionStatus/actionstatus/act-9")
        .resolves({
          data: { summary: { endTimeStamp: "2026-12-09T12:00:00Z" } },
        });
      await model.runStateAction(
        [project],
        "ACTIVE",
        "again",
        true,
        () => false,
      );
      const [url, body, config] = connection.post.firstCall.args;
      expect(url).to.match(
        /^\/clinicalRepository\/repository\/items\/batch\?action=STATE&clientId=[0-9a-f-]{36}$/,
      );
      expect(body).to.deep.equal({
        paths: ["/Acme/Trial"],
        comment: "again",
        cascade: true,
        state: "ACTIVE",
      });
      expect(config).to.be.undefined;
    });

    it("tells administrators from the groups in the access token", async () => {
      const jwt = (authorities: string[]) =>
        [
          Buffer.from("{}").toString("base64url"),
          Buffer.from(JSON.stringify({ authorities })).toString("base64url"),
          "sig",
        ].join(".");
      const session = (accessToken: string) => ({
        accessToken,
        account: { id: "me", label: "Me" },
        id: "session",
        scopes: [],
      });
      getSession.resolves(session(jwt(["ClinicalAdministrators"])));
      expect(await model.isAdmin()).to.be.true;
      getSession.resolves(session(jwt(["SASAdministrators"])));
      expect(await model.isAdmin()).to.be.false;
    });
  });

  describe("access", () => {
    const adminHeader = "X-SAS-Clinical-Authorization";
    const ann = { id: "ann", typeId: "user", name: "ann" };
    const team = { id: "g1", typeId: "group", name: "Team" };
    const jwt = (authorities: string[]) =>
      [
        Buffer.from("{}").toString("base64url"),
        Buffer.from(JSON.stringify({ authorities })).toString("base64url"),
        "sig",
      ].join(".");
    const refusal = (errorCode: number) =>
      new AxiosError(
        "Request failed",
        "ERR_BAD_REQUEST",
        undefined,
        undefined,
        {
          status: 403,
          statusText: "",
          data: { errorCode },
          headers: {},
          config: { headers: new AxiosHeaders() },
        },
      );

    it("lists the members of a context, following next links", async () => {
      connection.get
        .withArgs("/clinicalRepository/memberships/2/members?limit=500")
        .resolves({
          data: {
            items: [ann],
            links: [{ rel: "next", href: "/clinicalRepository/next" }],
          },
        });
      connection.get.withArgs("/clinicalRepository/next").resolves({
        data: { items: [team] },
      });
      const members = await model.getMembers("2");
      expect(members.map((member) => member.id)).to.deep.equal(["ann", "g1"]);
      expect(connection.get.firstCall.args[1]?.headers?.Accept).to.equal(
        "application/vnd.sas.collection+json",
      );
    });

    it("searches the candidates by name on the server", async () => {
      connection.get.resolves({ data: { items: [ann] } });
      await model.getMemberCandidates("2", "an", 20);
      expect(connection.get.firstCall.args[0]).to.equal(
        "/clinicalRepository/memberships/2/members/candidates?limit=20&filter=contains(name%2C'an')",
      );
    });

    it("updates members with the membership's current ETag", async () => {
      connection.get
        .withArgs("/clinicalRepository/memberships/2")
        .resolves({ data: {}, headers: { etag: '"m1"' } });
      connection.patch.resolves({ data: {} });
      await model.updateMembers("2", [ann], [team]);
      const [url, body, config] = connection.patch.firstCall.args;
      expect(url).to.equal(
        "/clinicalRepository/memberships/2/members?action=UPDATE_MEMBERS",
      );
      expect(body).to.deep.equal({
        version: 1,
        addMembers: [{ version: 1, id: "ann", typeId: "user" }],
        removeMembers: [{ version: 1, id: "g1", typeId: "group" }],
      });
      // The API's vendor media type for this body is refused (415).
      expect(config?.headers?.Accept).to.equal("application/json");
      expect(config?.headers?.["If-Match"]).to.equal('"m1"');
      expect(config?.headers).to.not.have.property(adminHeader);
    });

    it("asks for administrator mode only when the server says so", async () => {
      getSession.resolves({
        accessToken: jwt(["ClinicalAdministrators"]),
        account: { id: "me", label: "Me" },
        id: "session",
        scopes: [],
      });
      connection.get.resolves({ data: {}, headers: { etag: '"m1"' } });
      connection.patch.onFirstCall().rejects(refusal(145021));
      connection.patch.onSecondCall().resolves({ data: {} });
      await model.updateMembers("2", [ann], []);
      expect(connection.patch.callCount).to.equal(2);
      expect(connection.patch.firstCall.args[2]?.headers).to.not.have.property(
        adminHeader,
      );
      expect(
        connection.patch.secondCall.args[2]?.headers?.[adminHeader],
      ).to.equal("ADMIN");
    });

    it("does not retry for users who are not administrators", async () => {
      connection.get.resolves({ data: {}, headers: { etag: '"m1"' } });
      connection.patch.rejects(refusal(145021));
      let failed = false;
      try {
        await model.updateMembers("2", [ann], []);
      } catch {
        failed = true;
      }
      expect(failed).to.be.true;
      expect(connection.patch.callCount).to.equal(1);
    });

    it("does not retry a refusal that administrator mode cannot fix", async () => {
      getSession.resolves({
        accessToken: jwt(["ClinicalAdministrators"]),
        account: { id: "me", label: "Me" },
        id: "session",
        scopes: [],
      });
      connection.get.resolves({ data: {}, headers: { etag: '"m1"' } });
      // 145111: an item is closed. A repeat would not change that.
      connection.patch.rejects(refusal(145111));
      let failed = false;
      try {
        await model.updateMembers("2", [ann], []);
      } catch {
        failed = true;
      }
      expect(failed).to.be.true;
      expect(connection.patch.callCount).to.equal(1);
    });

    it("repeats a missing privilege or administrative permission once, for an administrator", async () => {
      getSession.resolves({
        accessToken: jwt(["ClinicalAdministrators"]),
        account: { id: "me", label: "Me" },
        id: "session",
        scopes: [],
      });
      connection.get.resolves({ data: {}, headers: { etag: '"m1"' } });
      for (const code of [145200, 145193]) {
        connection.patch.reset();
        connection.patch.onFirstCall().rejects(refusal(code));
        connection.patch.onSecondCall().resolves({ data: {} });
        await model.updateMembers("2", [ann], []);
        expect(connection.patch.callCount, String(code)).to.equal(2);
        expect(
          connection.patch.secondCall.args[2]?.headers?.[adminHeader],
        ).to.equal("ADMIN");
      }
    });

    it("reports the first refusal when the repeat fails too", async () => {
      getSession.resolves({
        accessToken: jwt(["ClinicalAdministrators"]),
        account: { id: "me", label: "Me" },
        id: "session",
        scopes: [],
      });
      connection.get.resolves({ data: {}, headers: { etag: '"m1"' } });
      // Inside a context the header is refused (145022): that is not the
      // news; the missing privilege is.
      connection.patch.onFirstCall().rejects(refusal(145200));
      connection.patch.onSecondCall().rejects(refusal(145022));
      let kind: string | undefined;
      try {
        await model.updateMembers("2", [ann], []);
      } catch (error) {
        kind = adminErrorKind(error);
      }
      expect(kind).to.equal("privilegeMissing");
      expect(connection.patch.callCount).to.equal(2);
    });

    it("reads an item's access control list", async () => {
      connection.get.resolves({
        data: {
          owner: { id: "admin", typeId: "user" },
          entries: [
            {
              principal: { id: "admin", typeId: "aclOwner", name: "Owner" },
              readPermission: "ALLOW",
              writePermission: "ALLOW",
              deletePermission: "ALLOW",
              adminPermission: "ALLOW",
            },
          ],
        },
      });
      const acl = await model.getAcl("2");
      expect(connection.get.firstCall.args[0]).to.equal(
        "/clinicalRepository/repository/items/2/permissions",
      );
      expect(acl?.entries[0].permissions.admin).to.equal("ALLOW");
    });

    it("updates permissions without an ETag", async () => {
      connection.patch.resolves({ data: {} });
      await model.updatePermissions("2", { removals: [team] });
      const [url, body, config] = connection.patch.firstCall.args;
      expect(url).to.equal(
        "/clinicalRepository/repository/items/2/permissions?action=UPDATE",
      );
      expect(body).to.deep.equal({
        version: 1,
        removals: [{ version: 1, id: "g1", typeId: "group" }],
      });
      expect(config?.headers).to.not.have.property("If-Match");
    });

    it("changes the owner with the owner query parameter", async () => {
      connection.put.resolves({ data: {} });
      await model.setOwner("2", "ann");
      const [url, body] = connection.put.firstCall.args;
      // The API documents ownerId, but the server wants owner.
      expect(url).to.equal(
        "/clinicalRepository/repository/items/2/owner?owner=ann",
      );
      expect(body).to.be.undefined;
    });
  });

  describe("roles and groups", () => {
    const ann = { id: "ann", typeId: "user", name: "ann" };

    it("lists the roles of a context", async () => {
      connection.get.resolves({
        data: {
          items: [
            {
              id: "r1",
              name: "Manager",
              displayName: "Manager",
              inherited: false,
            },
          ],
        },
      });
      const roles = await model.getRoles("c1");
      expect(connection.get.firstCall.args[0]).to.equal(
        "/clinicalRepository/roles?contextId=c1&limit=500",
      );
      expect(roles.map((role) => role.name)).to.deep.equal(["Manager"]);
    });

    it("creates a role from the query, without a body", async () => {
      connection.post.resolves({
        data: { id: "r9", name: "Manager", displayName: "Manager" },
      });
      const role = await model.createRole("c1", "Manager", "Full");
      const [url, body, config] = connection.post.firstCall.args;
      expect(url).to.equal(
        "/clinicalRepository/roles?contextId=c1&name=Manager&description=Full",
      );
      expect(body).to.be.undefined;
      expect(config?.headers?.["Content-Type"]).to.equal("application/json");
      expect(role.id).to.equal("r9");
    });

    it("creates a group with a Content-Type, which the server insists on", async () => {
      connection.post.resolves({
        data: { id: "g9", name: "Team", contextId: "c1" },
      });
      const group = await model.createGroup("c1", "Team");
      const [url, body, config] = connection.post.firstCall.args;
      expect(url).to.equal("/clinicalRepository/groups?contextId=c1&name=Team");
      expect(body).to.be.undefined;
      expect(config?.headers?.["Content-Type"]).to.equal("application/json");
      expect(group.id).to.equal("g9");
    });

    it("fails when a create does not describe what it made", async () => {
      connection.post.resolves({ data: {} });
      let failed = false;
      try {
        await model.createRole("c1", "Manager");
      } catch {
        failed = true;
      }
      expect(failed).to.be.true;
    });

    it("changes a role's privileges with the role's ETag", async () => {
      connection.get
        .withArgs("/clinicalRepository/roles/r1")
        .resolves({ data: {}, headers: { etag: '"r1v"' } });
      connection.patch.resolves({ data: {} });
      await model.updateRolePrivileges("r1", ["PRIVILEGE_MANAGE_STATE"], []);
      const [url, body, config] = connection.patch.firstCall.args;
      expect(url).to.equal("/clinicalRepository/roles/r1/privileges");
      expect(body).to.deep.equal({
        version: 1,
        addPrivileges: ["PRIVILEGE_MANAGE_STATE"],
      });
      expect(config?.headers?.["If-Match"]).to.equal('"r1v"');
    });

    it("changes the members of a role and of a group", async () => {
      connection.get
        .withArgs("/clinicalRepository/roles/r1")
        .resolves({ data: {}, headers: { etag: '"r1v"' } });
      connection.get
        .withArgs("/clinicalRepository/groups/g1")
        .resolves({ data: {}, headers: { etag: '"g1v"' } });
      connection.patch.resolves({ data: {} });
      await model.updateRoleMembers("r1", [ann], []);
      await model.updateGroupMembers("g1", [], [ann]);
      const [roleUrl, roleBody, roleConfig] = connection.patch.firstCall.args;
      expect(roleUrl).to.equal(
        "/clinicalRepository/roles/r1/members?action=UPDATE_MEMBERS",
      );
      expect(roleBody).to.deep.equal({
        version: 1,
        addMembers: [{ version: 1, id: "ann", typeId: "user" }],
      });
      expect(roleConfig?.headers?.["If-Match"]).to.equal('"r1v"');
      const [groupUrl, groupBody, groupConfig] =
        connection.patch.secondCall.args;
      expect(groupUrl).to.equal(
        "/clinicalRepository/groups/g1/members?action=UPDATE_MEMBERS",
      );
      expect(groupBody).to.deep.equal({
        version: 1,
        removeMembers: [{ version: 1, id: "ann", typeId: "user" }],
      });
      expect(groupConfig?.headers?.["If-Match"]).to.equal('"g1v"');
    });

    it("deletes a role and a group with their ETags", async () => {
      connection.get
        .withArgs("/clinicalRepository/roles/r1")
        .resolves({ data: {}, headers: { etag: '"r1v"' } });
      connection.get
        .withArgs("/clinicalRepository/groups/g1")
        .resolves({ data: {}, headers: { etag: '"g1v"' } });
      connection.delete.resolves({});
      await model.deleteRole("r1");
      await model.deleteGroup("g1");
      expect(connection.delete.firstCall.args[0]).to.equal(
        "/clinicalRepository/roles/r1",
      );
      expect(
        connection.delete.firstCall.args[1]?.headers?.["If-Match"],
      ).to.equal('"r1v"');
      expect(connection.delete.secondCall.args[0]).to.equal(
        "/clinicalRepository/groups/g1",
      );
      expect(
        connection.delete.secondCall.args[1]?.headers?.["If-Match"],
      ).to.equal('"g1v"');
    });

    it("finds who can be given a role: members of the context", async () => {
      connection.get.resolves({ data: { items: [ann] } });
      const found = await model.getRoleMemberCandidates("r1", "an", 10);
      expect(connection.get.firstCall.args[0]).to.equal(
        "/clinicalRepository/roles/r1/members/candidates?limit=10&filter=contains(name%2C'an')",
      );
      expect(found.map((member) => member.id)).to.deep.equal(["ann"]);
    });

    it("lists every privilege a role can hold", async () => {
      connection.get.resolves({
        data: {
          items: [{ id: "PRIVILEGE_MANAGE_STATE", name: "Manage State" }],
        },
      });
      const all = await model.getAllPrivileges();
      expect(connection.get.firstCall.args[0]).to.equal(
        "/clinicalRepository/roles/privileges",
      );
      expect(all[0].name).to.equal("Manage State");
    });
  });

  describe("versions", () => {
    const versionsUrl = "/clinicalRepository/repository/items/11/versions";

    it("lists every version, following next links", async () => {
      connection.get.withArgs(versionsUrl).resolves({
        data: {
          items: [{ fileId: "11", fileVersion: "1.0" }],
          links: [{ rel: "next", href: "/versions-2" }],
        },
      });
      connection.get.withArgs("/versions-2").resolves({
        data: { items: [{ fileId: "11", fileVersion: "2.0" }] },
      });
      const versions = await model.getVersions(file);
      expect(versions.map((v) => v.fileVersion)).to.deep.equal(["1.0", "2.0"]);
    });

    it("reads the details of one version as a repository file", async () => {
      connection.get.resolves({
        data: { fileId: "11", fileVersion: "2.0", fileSize: 7 },
      });
      const version = await model.getVersion("11", "2.0");
      expect(version.fileSize).to.equal(7);
      const [url, config] = connection.get.firstCall.args;
      expect(url).to.equal(`${versionsUrl}/2.0`);
      expect(config?.headers?.Accept).to.equal(
        "application/vnd.sas.clinical.repository.file+json",
      );
    });

    it("reads the content of a version as bytes", async () => {
      connection.get.resolves({ data: new Uint8Array([1, 2, 255]).buffer });
      expect(await model.getVersionContent("11", "2.0")).to.deep.equal(
        new Uint8Array([1, 2, 255]),
      );
      const [url, config] = connection.get.firstCall.args;
      expect(url).to.equal(`${versionsUrl}/2.0/content`);
      expect(config?.responseType).to.equal("arraybuffer");
    });
  });

  describe("versioning", () => {
    const batchUrl =
      /^\/clinicalRepository\/repository\/items\/batch\?action=(\w+)&clientId=[0-9a-f-]{36}$/;
    const finish = () => {
      connection.post.resolves({
        headers: { location: "/clinicalActionStatus/actionstatus/act-v" },
      });
      connection.get
        .withArgs("/clinicalActionStatus/actionstatus/act-v")
        .resolves({
          data: { summary: { endTimeStamp: "2026-10-26T12:00:00Z" } },
        });
    };

    it("enables versioning with the file's path and first version", async () => {
      finish();
      await model.runVersioningAction(
        "ENABLE_VERSIONING",
        file,
        "start",
        "1.0",
        () => false,
      );
      const [url, body] = connection.post.firstCall.args;
      expect(url).to.match(batchUrl);
      expect(String(url)).to.include("action=ENABLE_VERSIONING");
      expect(body).to.deep.equal({
        comment: "start",
        fileSpecifications: [{ path: file.path, fileVersion: "1.0" }],
      });
    });

    it("leaves the version out when none was entered", async () => {
      finish();
      await model.runVersioningAction(
        "ENABLE_VERSIONING",
        file,
        "",
        undefined,
        () => false,
      );
      expect(connection.post.firstCall.args[1]).to.deep.equal({
        comment: "",
        fileSpecifications: [{ path: file.path }],
      });
    });

    it("disables versioning with a path list", async () => {
      finish();
      await model.runVersioningAction(
        "DISABLE_VERSIONING",
        file,
        "done",
        undefined,
        () => false,
      );
      const [url, body] = connection.post.firstCall.args;
      expect(String(url)).to.include("action=DISABLE_VERSIONING");
      expect(body).to.deep.equal({ comment: "done", paths: [file.path] });
    });

    it("signs files with the SIGN batch action", async () => {
      finish();
      const request = {
        pin: "123456",
        role: "Reviewer",
        reason: "Approve",
        comment: "QC",
        paths: [file.path],
      };
      await model.runSignAction(request, () => false);
      const [url, body] = connection.post.firstCall.args;
      expect(String(url)).to.match(
        /^\/clinicalRepository\/repository\/items\/batch\?action=SIGN&clientId=/,
      );
      expect(body).to.deep.equal(request);
    });

    it("reads audit entries newest first, up to the maximum", async () => {
      const entry = (id: string) => ({ id, action: "checkedIn" });
      connection.get
        .withArgs(
          buildAuditEntriesUrl(
            "/clinicalRepository/audit/entries",
            "eq(sourceId,'f1')",
            3,
          ),
        )
        .resolves({
          data: {
            count: 5,
            items: [entry("a"), entry("b")],
            links: [{ rel: "next", href: "/next" }],
          },
        });
      connection.get.withArgs("/next").resolves({
        data: { count: 5, items: [entry("c"), entry("d")] },
      });
      const { entries, total } = await model.getAuditEntries(
        "eq(sourceId,'f1')",
        3,
      );
      expect(entries.map((e) => e.id)).to.deep.equal(["a", "b", "c"]);
      expect(total).to.equal(5);
      const url = String(connection.get.firstCall.args[0]);
      expect(url).to.include("sortBy=timestamp%3Adescending");
      expect(new URLSearchParams(url.split("?")[1]).get("filter")).to.equal(
        "eq(sourceId,'f1')",
      );
    });

    it("adds the details of the first entries and keeps the rest", async () => {
      connection.get.withArgs("/clinicalRepository/audit/entries/a").resolves({
        data: { id: "a", auditEntryDetails: [{ newValue: "x" }] },
      });
      connection.get
        .withArgs("/clinicalRepository/audit/entries/b")
        .rejects(new Error("gone"));
      const entries = await model.loadAuditDetails(
        [{ id: "a" }, { id: "b" }, { id: "c" }],
        2,
      );
      expect(entries[0].auditEntryDetails).to.deep.equal([{ newValue: "x" }]);
      expect(entries[1]).to.deep.equal({ id: "b" });
      expect(entries[2]).to.deep.equal({ id: "c" });
      expect(
        connection.get.calledWith("/clinicalRepository/audit/entries/c"),
      ).to.equal(false);
    });

    it("searches items and reports the total and limit", async () => {
      connection.get.resolves({
        data: {
          count: 12,
          limitReached: true,
          items: [{ id: "a", name: "a.sas", path: "/a.sas" }],
        },
      });
      const found = await model.searchItems("like(name,'a*')", "data", 1);
      expect(found.items.map((i) => i.id)).to.deep.equal(["a"]);
      expect(found.total).to.equal(12);
      expect(found.limitReached).to.equal(true);
      expect(String(connection.get.firstCall.args[0])).to.match(
        /^\/clinicalRepository\/repository\/files\?start=0&limit=1&filter=.*&text=data$/,
      );
    });

    it("finds an item by its path", async () => {
      connection.get
        .withArgs("/clinicalRepository/repository/paths?path=%2FAcme%2Fa%20b")
        .resolves({ data: { id: "x" } });
      expect((await model.getItemByPath("/Acme/a b")).id).to.equal("x");
    });

    it("lists each audit action once", async () => {
      connection.get
        .withArgs("/clinicalRepository/audit/actions?start=0&limit=500")
        .resolves({
          data: {
            items: [
              { action: "created", displayName: "Created", typeId: "file" },
              { action: "created", displayName: "Created", typeId: "folder" },
              { action: "deleted", displayName: "Deleted", typeId: "file" },
            ],
          },
        });
      expect(
        (await model.getAuditActions()).map((a) => a.action),
      ).to.deep.equal(["created", "deleted"]);
    });

    it("reads the signature reasons and roles", async () => {
      connection.get
        .withArgs("/clinicalRepository/repository/signatureReasons")
        .resolves({ data: ["Approve", "Reject"] });
      connection.get
        .withArgs("/clinicalRepository/repository/signatureRoles")
        .resolves({ data: ["Reviewer"] });
      expect(await model.getSignatureReasons()).to.deep.equal([
        "Approve",
        "Reject",
      ]);
      expect(await model.getSignatureRoles()).to.deep.equal(["Reviewer"]);
    });

    it("reads the versioning privileges of the user", async () => {
      connection.get
        .withArgs("/clinicalRepository/authorizations/11/privileges")
        .resolves({ data: ["PRIVILEGE_MANAGE_VERSIONING"] });
      expect(await model.getPrivileges("11")).to.deep.equal({
        enableVersioning: false,
        manageVersioning: true,
        signFiles: false,
        manageState: false,
        manageMembership: false,
        manageRoles: false,
        permanentlyDelete: false,
      });
    });

    it("can't tell the privileges if the lookup fails, and does not throw", async () => {
      const log = sinon.stub();
      model = new RepositoryModel(log);
      connection.get.rejects(
        Object.assign(new Error("404"), {
          isAxiosError: true,
          response: { status: 404 },
        }),
      );
      expect(await model.getPrivileges("11")).to.be.undefined;
      expect(log.calledOnce).to.be.true;
      connection.get.resolves({ data: 42 });
      expect(await model.getPrivileges("11")).to.be.undefined;
    });
  });

  describe("permissions", () => {
    const permissionsUrl = (id: string) =>
      `/clinicalRepository/authorizations/${id}/permissions`;

    it("looks up effective permissions once per item", async () => {
      connection.get.withArgs(permissionsUrl("11")).resolves({
        data: ["READ", "WRITE"],
      });
      connection.get.withArgs(permissionsUrl("12")).resolves({
        data: ["READ"],
      });
      expect(model.getKnownPermission("11")).to.be.undefined;
      expect(await model.loadPermission("11")).to.equal("write");
      expect(await model.loadPermission("12")).to.equal("read");
      expect(await model.loadPermission("11")).to.equal("write");
      expect(model.getKnownPermission("12")).to.equal("read");
      expect(
        connection.get
          .getCalls()
          .filter((c) => c.args[0] === permissionsUrl("11")),
      ).to.have.length(1);
    });

    it("treats a 403 on the lookup as read-only", async () => {
      connection.get.withArgs(permissionsUrl("11")).rejects(
        Object.assign(new Error("403"), {
          isAxiosError: true,
          response: { status: 403 },
        }),
      );
      expect(await model.loadPermission("11")).to.equal("read");
    });

    it("fails open when the endpoint is unavailable, and stops asking", async () => {
      const log = sinon.stub();
      model = new RepositoryModel(log);
      connection.get.withArgs(permissionsUrl("11")).rejects(
        Object.assign(new Error("404"), {
          isAxiosError: true,
          response: { status: 404 },
        }),
      );
      expect(await model.loadPermission("11")).to.equal("write");
      expect(await model.loadPermission("12")).to.equal("write");
      expect(model.getKnownPermission("99")).to.equal("write");
      expect(log.calledOnce).to.be.true;
      expect(
        connection.get
          .getCalls()
          .filter((c) => String(c.args[0]).includes("/authorizations/")),
      ).to.have.length(1);
      // Refresh (reset) tries again.
      model.reset();
      expect(model.getKnownPermission("99")).to.be.undefined;
    });

    it("limits concurrent lookups", async () => {
      let running = 0;
      let peak = 0;
      connection.get.callsFake(async (url: string) => {
        if (!url.includes("/authorizations/")) {
          return { data: {} };
        }
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return { data: ["READ"] };
      });
      await Promise.all(
        Array.from({ length: 30 }, (_, i) => model.loadPermission(`i${i}`)),
      );
      expect(peak).to.be.at.most(8);
    });

    it("retries after a failure that isn't about permissions", async () => {
      sandbox.restore();
      sandbox = sinon.createSandbox();
      const profile = sandbox
        .stub(profileConfig, "getActiveProfileDetail")
        .returns(undefined);
      for (let attempt = 0; attempt < 2; attempt++) {
        let error: unknown;
        try {
          await model.loadPermission("11");
        } catch (e) {
          error = e;
        }
        expect(error).to.be.instanceOf(Error);
      }
      // Each call tried again instead of reusing the failed lookup.
      expect(profile.callCount).to.equal(2);
      expect(model.getKnownPermission("11")).to.be.undefined;
    });
  });

  it("refuses non-Viya profiles", async () => {
    sandbox.restore();
    sandbox = sinon.createSandbox();
    sandbox.stub(profileConfig, "getActiveProfileDetail").returns({
      name: "SSH",
      profile: {
        connectionType: ConnectionType.SSH,
        host: "h",
        saspath: "/sas",
        port: 22,
        username: "u",
      },
    });
    let error: unknown;
    try {
      await new RepositoryModel().getChildren(undefined);
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(Error);
  });
});
