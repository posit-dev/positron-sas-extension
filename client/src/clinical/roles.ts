// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Roles and groups of a context. A role gives its members privileges in the
// context (manage state, manage membership, ...); a group collects users so
// they can be given roles and permissions together. Both belong to one
// context, and only members of that context can hold a role. Nothing here
// imports `vscode` or talks to the server. The request shapes were checked
// against a SAS Clinical Acceleration server.
import { buildMembersUpdate } from "./access";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A role in a context, assigned there or inherited from a context above. */
export interface Role {
  id: string;
  name: string;
  description?: string;
  /** The context the role was created in. */
  definedContextId?: string;
  /** True when the role comes from a context above this one. */
  inherited: boolean;
}

export interface Group {
  id: string;
  name: string;
  description?: string;
  contextId?: string;
}

/** A privilege a role can hold, such as Manage State. */
export interface Privilege {
  id: string;
  name: string;
  description?: string;
}

function items(data: unknown): unknown[] {
  const list = isRecord(data) ? data.items : data;
  return Array.isArray(list) ? list : [];
}

export function parseRoles(data: unknown): Role[] {
  return items(data).flatMap((entry) => {
    if (!isRecord(entry) || !text(entry.id)) {
      return [];
    }
    return [
      {
        id: String(entry.id),
        name: text(entry.displayName) ?? text(entry.name) ?? String(entry.id),
        description: text(entry.description),
        definedContextId: text(entry.definedContextId),
        inherited: entry.inherited === true,
      },
    ];
  });
}

export function parseGroups(data: unknown): Group[] {
  return items(data).flatMap((entry) => {
    if (!isRecord(entry) || !text(entry.id)) {
      return [];
    }
    return [
      {
        id: String(entry.id),
        name: text(entry.displayName) ?? text(entry.name) ?? String(entry.id),
        description: text(entry.description),
        contextId: text(entry.contextId),
      },
    ];
  });
}

export function parsePrivilegeList(data: unknown): Privilege[] {
  return items(data).flatMap((entry) => {
    if (!isRecord(entry) || !text(entry.id)) {
      return [];
    }
    return [
      {
        id: String(entry.id),
        name: text(entry.name) ?? String(entry.id),
        description: text(entry.description),
      },
    ];
  });
}

const enc = encodeURIComponent;

export const buildRolesUrl = (contextId: string, limit: number): string =>
  `/clinicalRepository/roles?contextId=${enc(contextId)}&limit=${limit}`;

export const buildRoleUrl = (roleId: string): string =>
  `/clinicalRepository/roles/${enc(roleId)}`;

export const buildRoleMembersUrl = (roleId: string): string =>
  `${buildRoleUrl(roleId)}/members`;

export const buildRolePrivilegesUrl = (roleId: string): string =>
  `${buildRoleUrl(roleId)}/privileges`;

/** Create a role: the name and description are query parameters. */
export function buildCreateRoleUrl(
  contextId: string,
  name: string,
  description: string | undefined,
): string {
  return `/clinicalRepository/roles?contextId=${enc(contextId)}&name=${enc(name)}${
    description ? `&description=${enc(description)}` : ""
  }`;
}

export const buildGroupsUrl = (contextId: string, limit: number): string =>
  `/clinicalRepository/groups?contextId=${enc(contextId)}&limit=${limit}`;

export const buildGroupUrl = (groupId: string): string =>
  `/clinicalRepository/groups/${enc(groupId)}`;

export const buildGroupMembersUrl = (groupId: string): string =>
  `${buildGroupUrl(groupId)}/members`;

/** Create a group: the name and description are query parameters. */
export function buildCreateGroupUrl(
  contextId: string,
  name: string,
  description: string | undefined,
): string {
  return `/clinicalRepository/groups?contextId=${enc(contextId)}&name=${enc(name)}${
    description ? `&description=${enc(description)}` : ""
  }`;
}

/** The members of a role or group change with `action=UPDATE_MEMBERS`. */
export const withUpdateMembers = (membersUrl: string): string =>
  `${membersUrl}?action=UPDATE_MEMBERS`;

/** The body of a privileges update (`PATCH …/privileges`). */
export function buildPrivilegesUpdate(
  add: string[],
  remove: string[],
): { version: 1; addPrivileges?: string[]; removePrivileges?: string[] } {
  return {
    version: 1,
    ...(add.length > 0 ? { addPrivileges: add } : {}),
    ...(remove.length > 0 ? { removePrivileges: remove } : {}),
  };
}

/** The members of a role or group change like those of a context. */
export const buildRoleMembersUpdate = buildMembersUpdate;

/** The privileges to add and remove to get from `current` to `wanted`. */
export function diffPrivileges(
  current: string[],
  wanted: string[],
): { add: string[]; remove: string[] } {
  return {
    add: wanted.filter((id) => !current.includes(id)),
    remove: current.filter((id) => !wanted.includes(id)),
  };
}

/**
 * Roles a new context can start with. The server has none built in, so these
 * are the extension's own: a manager holds every privilege.
 */
export interface RoleTemplate {
  /** Used as the role's name. */
  name: string;
  description: string;
  /** The privileges, or `undefined` for all the server knows. */
  privileges: string[] | undefined;
}

export const MANAGER_TEMPLATE: RoleTemplate = {
  name: "Manager",
  description: "Full access, set up by the extension",
  privileges: undefined,
};
