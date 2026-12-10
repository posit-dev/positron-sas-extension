// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Who has access to a context: its members, the permissions of an item (its
// ACL) and its owner. Nothing here imports `vscode` or talks to the server:
// it reads the server's answers and builds the requests that change them.
// The request shapes were checked against a SAS Clinical Acceleration server.

/** A user or a group. */
export interface Principal {
  id: string;
  /** `user` or `group` for members; `aclOwner` and `aclMembers` in an ACL. */
  typeId: string;
  name?: string;
  displayName?: string;
}

export const principalLabel = (principal: Principal): string =>
  principal.displayName ?? principal.name ?? principal.id;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function parsePrincipal(value: unknown): Principal | undefined {
  if (!isRecord(value) || typeof value.id !== "string") {
    return undefined;
  }
  return {
    id: value.id,
    typeId: typeof value.typeId === "string" ? value.typeId : "user",
    name: typeof value.name === "string" ? value.name : undefined,
    displayName:
      typeof value.displayName === "string" ? value.displayName : undefined,
  };
}

/** The users and groups in a members or candidates collection. */
export function parsePrincipals(data: unknown): Principal[] {
  const items = isRecord(data) ? data.items : data;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.flatMap((item) => parsePrincipal(item) ?? []);
}

/** The members of a context: the membership id is the context's own id. */
export const buildMembersUrl = (contextId: string): string =>
  `/clinicalRepository/memberships/${encodeURIComponent(contextId)}/members`;

export const buildMembershipUrl = (contextId: string): string =>
  `/clinicalRepository/memberships/${encodeURIComponent(contextId)}`;

/** Users and groups that can be added to a context; `search` narrows them. */
export const buildCandidatesUrl = (
  contextId: string,
  search: string | undefined,
  limit: number,
): string => candidatesUrl(buildMembersUrl(contextId), search, limit);

/** The candidates of any members collection (context, role or group). */
export function candidatesUrl(
  membersUrl: string,
  search: string | undefined,
  limit: number,
): string {
  let url = `${membersUrl}/candidates?limit=${limit}`;
  // The filter language has no escape for a quote, and names have none.
  const text = search?.replace(/'/g, "").trim();
  if (text) {
    url += `&filter=${encodeURIComponent(`contains(name,'${text}')`)}`;
  }
  return url;
}

/**
 * The name of the context a context is in, from its repository path, or
 * undefined at the top level. Only that context's members can be added to a
 * context inside it.
 */
export function parentContextName(path: string): string | undefined {
  const segments = path.split("/").filter((segment) => segment !== "");
  return segments.length > 1 ? segments[segments.length - 2] : undefined;
}

/** Candidates that are not members yet, by id. */
export const withoutMembers = (
  candidates: Principal[],
  members: Principal[],
): Principal[] => {
  const known = new Set(members.map((member) => member.id));
  return candidates.filter((candidate) => !known.has(candidate.id));
};

const identity = (principal: Principal) => ({
  version: 1,
  id: principal.id,
  typeId: principal.typeId,
});

/** The body of a members update (`PATCH …/members?action=UPDATE_MEMBERS`). */
export function buildMembersUpdate(
  add: Principal[],
  remove: Principal[],
): {
  version: 1;
  addMembers?: ReturnType<typeof identity>[];
  removeMembers?: ReturnType<typeof identity>[];
} {
  return {
    version: 1,
    ...(add.length > 0 ? { addMembers: add.map(identity) } : {}),
    ...(remove.length > 0 ? { removeMembers: remove.map(identity) } : {}),
  };
}

export const PERMISSION_NAMES = ["read", "write", "delete", "admin"] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];
export type PermissionValue = "ALLOW" | "UNSET" | "DENY";
export const PERMISSION_VALUES: readonly PermissionValue[] = [
  "ALLOW",
  "UNSET",
  "DENY",
];
export type Permissions = Record<PermissionName, PermissionValue>;

/** One line of an item's access control list. */
export interface AclEntry {
  principal: Principal;
  permissions: Permissions;
}

export interface ItemAcl {
  owner?: Principal;
  entries: AclEntry[];
}

const permissionValue = (value: unknown): PermissionValue =>
  value === "ALLOW" || value === "DENY" ? value : "UNSET";

/** The access control list in a permissions response, if recognisable. */
export function parseAcl(data: unknown): ItemAcl | undefined {
  if (!isRecord(data) || !Array.isArray(data.entries)) {
    return undefined;
  }
  const entries: AclEntry[] = [];
  for (const entry of data.entries) {
    const principal = isRecord(entry)
      ? parsePrincipal(entry.principal)
      : undefined;
    if (!isRecord(entry) || !principal) {
      continue;
    }
    entries.push({
      principal,
      permissions: {
        read: permissionValue(entry.readPermission),
        write: permissionValue(entry.writePermission),
        delete: permissionValue(entry.deletePermission),
        admin: permissionValue(entry.adminPermission),
      },
    });
  }
  return { owner: parsePrincipal(data.owner), entries };
}

/** A principal an entry stands for: the owner and the members have no user. */
export const isSpecialPrincipal = (principal: Principal): boolean =>
  principal.typeId === "aclOwner" || principal.typeId === "aclMembers";

/** What changes about one permission. */
export interface PermissionChange {
  permission: PermissionName;
  from: PermissionValue;
  to: PermissionValue;
}

/** The permissions that differ between two sets, in display order. */
export function diffPermissions(
  before: Permissions,
  after: Permissions,
): PermissionChange[] {
  return PERMISSION_NAMES.filter((name) => before[name] !== after[name]).map(
    (permission) => ({
      permission,
      from: before[permission],
      to: after[permission],
    }),
  );
}

const entryBody = (entry: AclEntry) => ({
  version: 1,
  principal: identity(entry.principal),
  readPermission: entry.permissions.read,
  writePermission: entry.permissions.write,
  deletePermission: entry.permissions.delete,
  adminPermission: entry.permissions.admin,
});

/** The body of a permissions update (`PATCH …/permissions?action=UPDATE`). */
export function buildPermissionsUpdate(changes: {
  additions?: AclEntry[];
  updates?: AclEntry[];
  removals?: Principal[];
}): {
  version: 1;
  additions?: ReturnType<typeof entryBody>[];
  updates?: ReturnType<typeof entryBody>[];
  removals?: ReturnType<typeof identity>[];
} {
  const { additions = [], updates = [], removals = [] } = changes;
  return {
    version: 1,
    ...(additions.length > 0 ? { additions: additions.map(entryBody) } : {}),
    ...(updates.length > 0 ? { updates: updates.map(entryBody) } : {}),
    ...(removals.length > 0 ? { removals: removals.map(identity) } : {}),
  };
}

/** The permissions an entry allows, such as `read, write`. */
export const allowedPermissions = (
  permissions: Permissions,
): PermissionName[] =>
  PERMISSION_NAMES.filter((name) => permissions[name] === "ALLOW");

/** The permissions an entry denies. */
export const deniedPermissions = (permissions: Permissions): PermissionName[] =>
  PERMISSION_NAMES.filter((name) => permissions[name] === "DENY");
