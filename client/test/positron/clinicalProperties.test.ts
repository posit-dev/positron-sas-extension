// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  ItemAccess,
  PropertyLabels,
  buildPropertyRows,
  formatBytes,
  formatDate,
} from "../../src/clinical/properties";
import type { RepositoryItem } from "../../src/clinical/types";

// Every label is its own key, which keeps the expectations readable.
const labels: PropertyLabels = {
  name: "name",
  description: "description",
  location: "location",
  type: "type",
  owner: "owner",
  createdBy: "createdBy",
  dateCreated: "dateCreated",
  modifiedBy: "modifiedBy",
  dateModified: "dateModified",
  state: "state",
  size: "size",
  lockStatus: "lockStatus",
  versionStatus: "versionStatus",
  version: "version",
  checkedOut: "checkedOut",
  checkedOutBy: "checkedOutBy",
  checkedOutDate: "checkedOutDate",
  workspaceStatus: "workspaceStatus",
  locked: "locked",
  unlocked: "unlocked",
  versioned: "versioned",
  unversioned: "unversioned",
  checkedOutYes: "checkedOutYes",
  checkedOutNo: "checkedOutNo",
  syncMissing: "syncMissing",
  syncOutOfSync: "syncOutOfSync",
  syncInSync: "syncInSync",
  syncNotSynced: "syncNotSynced",
  syncUnknown: "syncUnknown",
  permissions: "permissions",
  privileges: "privileges",
  noPermissions: "noPermissions",
  privilegeEnable: "privilegeEnable",
  privilegeManage: "privilegeManage",
  privilegeManageState: "privilegeManageState",
  privilegeManageMembership: "privilegeManageMembership",
  privilegeManageRoles: "privilegeManageRoles",
  privilegePermanentlyDelete: "privilegePermanentlyDelete",
  members: "members",
  accessControl: "accessControl",
  andMore: "+{count} more",
  denied: "denied",
  permissionNames: {
    read: "Read",
    write: "Write",
    delete: "Delete",
    admin: "Admin",
  },
  signatures: "signatures",
  signingStatuses: {
    NONE: "signedNone",
    CURRENT: "signedCurrent",
    PREVIOUS: "signedPrevious",
    BOTH: "signedBoth",
  },
};

const file = (extra: Partial<RepositoryItem> = {}): RepositoryItem => ({
  id: "11",
  name: "adsl.sas",
  path: "/Acme/Study1/adam/adsl.sas",
  typeId: "sasprogram",
  primaryType: "FILE",
  size: 2048,
  ...extra,
});

const rows = (item: RepositoryItem, typeName?: string) =>
  Object.fromEntries(
    buildPropertyRows(item, typeName, labels, "en-US").map((row) => [
      row.key,
      row.value,
    ]),
  );

describe("formatBytes", () => {
  it("scales to the largest fitting unit", () => {
    expect(formatBytes(0)).to.equal("0 Bytes");
    expect(formatBytes(undefined)).to.equal("0 Bytes");
    expect(formatBytes(1)).to.equal("1 Bytes");
    expect(formatBytes(1023)).to.equal("1023 Bytes");
    expect(formatBytes(2048)).to.equal("2 KB");
    expect(formatBytes(1536, 1)).to.equal("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).to.equal("5 GB");
  });
});

describe("formatDate", () => {
  it("leaves out missing dates and keeps unparsable ones as they are", () => {
    expect(formatDate(undefined)).to.equal("");
    expect(formatDate("")).to.equal("");
    expect(formatDate("not a date")).to.equal("not a date");
  });

  it("formats timestamps given as text or as milliseconds", () => {
    const text = formatDate("2026-10-26T12:00:00Z", "en-US");
    expect(text).to.match(/2026/);
    expect(formatDate(Date.parse("2026-10-26T12:00:00Z"), "en-US")).to.equal(
      text,
    );
  });
});

describe("buildPropertyRows", () => {
  it("describes an unversioned file", () => {
    const r = rows(
      file({
        description: "ADSL",
        ownerDisplayName: "Ann",
        modifiedTimeStamp: "2026-10-26T12:00:00Z",
        synchronizationInfo: { workspaceStatus: "IN_SYNC" },
      }),
      "SAS Program",
    );
    expect(r).to.include({
      name: "adsl.sas",
      description: "ADSL",
      location: "/Acme/Study1/adam/adsl.sas",
      type: "SAS Program",
      owner: "Ann",
      size: "2 KB",
      locked: "unlocked",
      versioned: "unversioned",
      checkedOut: "checkedOutNo",
      workspaceStatus: "syncInSync",
    });
    expect(r).to.have.property("dateModified");
    expect(r).to.not.have.any.keys("fileVersion", "checkedOutBy", "state");
  });

  it("adds the version and check-out details when they apply", () => {
    const r = rows(
      file({
        versioned: true,
        fileVersion: "2.0",
        locked: true,
        checkedOut: true,
        checkedOutBy: "u1",
        checkedOutByDisplayName: "Bob",
        checkedOutTimestamp: "2026-10-26T12:00:00Z",
      }),
    );
    expect(r).to.include({
      versioned: "versioned",
      fileVersion: "2.0",
      locked: "locked",
      checkedOut: "checkedOutYes",
      checkedOutBy: "Bob",
    });
    expect(r).to.have.property("checkedOutDate");
  });

  it("says whether the file is signed, as the server reports it", () => {
    const status = (signingStatus?: string) =>
      rows(file({ signingStatus })).signingStatus;
    expect(status("NONE")).to.equal("signedNone");
    expect(status("CURRENT")).to.equal("signedCurrent");
    expect(status("PREVIOUS")).to.equal("signedPrevious");
    expect(status("BOTH")).to.equal("signedBoth");
    expect(status("SOMETHING_NEW")).to.equal("SOMETHING_NEW");
    // Older servers don't report it: no row rather than a wrong "not signed".
    expect(rows(file())).to.not.have.property("signingStatus");
  });

  it("falls back to the type id and the path", () => {
    const r = rows(file({ location: undefined }));
    expect(r.type).to.equal("sasprogram");
    expect(r.location).to.equal("/Acme/Study1/adam/adsl.sas");
  });

  it("maps each workspace status and passes unknown ones through", () => {
    const status = (workspaceStatus?: string) =>
      rows(file({ synchronizationInfo: { workspaceStatus } })).workspaceStatus;
    expect(status("WORKSPACE_FILE_MISSING")).to.equal("syncMissing");
    expect(status("OUT_OF_SYNC")).to.equal("syncOutOfSync");
    expect(status("NOT_SYNCED")).to.equal("syncNotSynced");
    expect(status(undefined)).to.equal("syncUnknown");
    expect(status("SOMETHING_NEW")).to.equal("SOMETHING_NEW");
  });

  it("shows the state of a context and no file rows for it", () => {
    const r = rows({
      id: "2",
      name: "Acme",
      path: "/Acme",
      typeId: "organization",
      primaryType: "CONTEXT",
      state: "ACTIVE",
    });
    expect(r.state).to.equal("Active");
    expect(r).to.not.have.any.keys("size", "versioned", "workspaceStatus");
  });

  it("shows no file rows for a folder", () => {
    const r = rows({
      id: "10",
      name: "adam",
      path: "/Acme/adam",
      typeId: "folder",
      primaryType: "FOLDER",
    });
    expect(r).to.not.have.any.keys("size", "locked", "checkedOut");
  });

  describe("the user's access", () => {
    const access = (item: RepositoryItem, value?: ItemAccess) =>
      Object.fromEntries(
        buildPropertyRows(item, undefined, labels, "en-US", value).map(
          (row) => [row.key, row.value],
        ),
      );

    it("lists the permissions the server grants", () => {
      const r = access(file(), { permissions: ["READ", "WRITE"] });
      expect(r.permissions).to.equal("READ, WRITE");
    });

    it("says None when only read is missing too, and shows folders", () => {
      const folder: RepositoryItem = {
        id: "10",
        name: "programs",
        path: "/Acme/programs",
        typeId: "folder",
        primaryType: "FOLDER",
      };
      expect(access(folder, { permissions: [] }).permissions).to.equal(
        "noPermissions",
      );
    });

    it("lists the versioning privileges, or None", () => {
      expect(
        access(file(), {
          privileges: {
            enableVersioning: true,
            manageVersioning: true,
            signFiles: true,
            manageState: false,
            manageMembership: false,
            manageRoles: false,
            permanentlyDelete: false,
          },
        }).privileges,
      ).to.equal("privilegeEnable, privilegeManage");
      expect(
        access(file(), {
          privileges: {
            enableVersioning: false,
            manageVersioning: false,
            signFiles: true,
            manageState: false,
            manageMembership: false,
            manageRoles: false,
            permanentlyDelete: false,
          },
        }).privileges,
      ).to.equal("noPermissions");
    });

    it("lists the administration privileges too", () => {
      const privileges = {
        enableVersioning: false,
        manageVersioning: false,
        signFiles: false,
        manageState: true,
        manageMembership: true,
        manageRoles: false,
        permanentlyDelete: true,
      };
      expect(access(file(), { privileges }).privileges).to.equal(
        "privilegeManageState, privilegeManageMembership, privilegePermanentlyDelete",
      );
    });

    it("names the members of a context, and counts the rest", () => {
      const member = (id: string) => ({ id, typeId: "user", name: id });
      expect(
        access(file(), { members: [member("ann"), member("bob")] }).members,
      ).to.equal("ann, bob");
      const many = Array.from({ length: 11 }, (_, i) => member(`u${i}`));
      expect(access(file(), { members: many }).members).to.equal(
        "u0, u1, u2, u3, u4, u5, u6, u7 +3 more",
      );
    });

    it("sums up the access control list", () => {
      const principal = (id: string, typeId: string, displayName: string) => ({
        id,
        typeId,
        displayName,
      });
      const permissions = (
        read: "ALLOW" | "UNSET" | "DENY",
        write: "ALLOW" | "UNSET" | "DENY",
        remove: "ALLOW" | "UNSET" | "DENY",
        admin: "ALLOW" | "UNSET" | "DENY",
      ) => ({ read, write, delete: remove, admin });
      const rows = access(file(), {
        acl: [
          {
            principal: principal("o", "aclOwner", "Owner"),
            permissions: permissions("ALLOW", "ALLOW", "ALLOW", "ALLOW"),
          },
          {
            principal: principal("m", "aclMembers", "Members"),
            permissions: permissions("ALLOW", "UNSET", "DENY", "UNSET"),
          },
          {
            principal: principal("n", "user", "nobody"),
            permissions: permissions("UNSET", "UNSET", "UNSET", "UNSET"),
          },
        ],
      });
      expect(rows.accessControl).to.equal(
        "Owner: Read, Write, Delete, Admin; Members: Read (denied: Delete); nobody: noPermissions",
      );
    });

    it("leaves the rows out until the access is known", () => {
      expect(access(file())).to.not.have.any.keys("permissions", "privileges");
    });
  });
});
