// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A local stand-in for the administration side of the SAS Clinical
// Acceleration Repository: contexts and their types, state, members, roles,
// groups, permissions and owner. It keeps everything in memory and enforces
// the rules that were found on a real server (a probe with a throwaway
// organization), so that tests of the extension's requests can run over real
// HTTP, and the views can be clicked through without a cluster:
//
//   npx ts-node --transpile-only client/test/clinical-mock/server.ts [port]
//
// What it knows, and so what a passing test does and does not prove:
// - It enforces what the probe showed: the administrator header at the top
//   level and its refusal inside a context, ETags (If-Match), the content
//   types that are refused, the close cascade, the closed-child delete block,
//   `permanent=true`, privileges from roles.
// - It does not copy everything: permissions (the ACL) are stored but not
//   enforced, candidates are all users, and paging is not simulated.
import { randomUUID } from "crypto";
import * as http from "http";

const BASE = "/clinicalRepository";

interface Principal {
  id: string;
  typeId: "user" | "group";
  name: string;
}

interface Item {
  id: string;
  name: string;
  typeId: string;
  primaryType: "CONTEXT" | "FOLDER" | "FILE";
  parentId?: string;
  path: string;
  state: "ACTIVE" | "CLOSED";
  owner: string;
  version: number;
}

interface Role {
  id: string;
  name: string;
  description?: string;
  contextId: string;
  privileges: Set<string>;
  members: Principal[];
  version: number;
}

interface Group {
  id: string;
  name: string;
  description?: string;
  contextId: string;
  members: Principal[];
  version: number;
}

type Permission = "ALLOW" | "UNSET" | "DENY";
interface AclEntry {
  principal: { id: string; typeId: string; name: string };
  read: Permission;
  write: Permission;
  delete: Permission;
  admin: Permission;
}

interface TypeDef {
  id: string;
  name: string;
  contextType: boolean;
  capabilities: string[];
  allowableChildTypes: string[];
}

const PRIVILEGES = [
  ["PRIVILEGE_MANAGE_VERSIONING", "Manage Versioning"],
  ["PRIVILEGE_ENABLE_VERSIONING", "Enable Versioning"],
  ["PRIVILEGE_MANAGE_STATE", "Manage State"],
  ["PRIVILEGE_MANAGE_MEMBERSHIP", "Manage Membership"],
  ["PRIVILEGE_RESTORE", "Restore Items"],
  ["PRIVILEGE_PERMANENTLY_DELETE", "Permanently Delete Items"],
  ["PRIVILEGE_MANAGE_LOCKS", "Manage Locks"],
  ["PRIVILEGE_MANAGE_ROLES", "Manage Roles"],
  ["PRIVILEGE_SIGN_FILE", "Sign Files"],
  ["PRIVILEGE_ACL_PROPAGATION", "Propagate ACLs"],
] as const;

const type = (
  id: string,
  name: string,
  contextType: boolean,
  capabilities: string[],
  allowableChildTypes: string[],
): TypeDef => ({ id, name, contextType, capabilities, allowableChildTypes });

const FILES = ["folder", "file"];
const TYPES: TypeDef[] = [
  type(
    "tenant",
    "Tenant",
    true,
    ["MEMBERSHIP"],
    ["organization", "businessunit"],
  ),
  type(
    "organization",
    "Organization",
    true,
    ["TOP", "MEMBERSHIP", "FILES"],
    ["project", ...FILES],
  ),
  type(
    "businessunit",
    "Business Unit",
    true,
    ["TOP", "MEMBERSHIP", "FILES"],
    ["therapeuticarea", "drug", ...FILES],
  ),
  type(
    "project",
    "Project",
    true,
    ["MEMBERSHIP", "STATE", "FILES"],
    ["analysis", ...FILES],
  ),
  type("analysis", "Analysis", true, ["MEMBERSHIP", "STATE", "FILES"], FILES),
  type(
    "therapeuticarea",
    "Therapeutic Area",
    true,
    ["MEMBERSHIP", "FILES"],
    ["drug", ...FILES],
  ),
  type("drug", "Drug", true, ["MEMBERSHIP", "FILES"], ["indication", ...FILES]),
  type("indication", "Indication", true, [], ["study"]),
  type(
    "study",
    "Study",
    true,
    ["MEMBERSHIP", "STATE", "FILES"],
    ["delivery", ...FILES],
  ),
  type("delivery", "Delivery", true, ["MEMBERSHIP", "STATE", "FILES"], FILES),
  type("folder", "Folder", false, ["FILES"], []),
  type("file", "File", false, [], []),
];

export interface MockOptions {
  /**
   * When set, changes to who has access to a top-level context are refused
   * unless they come in administrator mode (error 145021). The real server
   * may or may not do this; the extension must cope with both.
   */
  requireAdminModeForTopLevelAccess?: boolean;
}

export interface MockUser {
  name: string;
  /** Groups in the access token's `authorities` claim. */
  authorities: string[];
}

export interface ClinicalMock {
  /** Base URL, such as http://127.0.0.1:12345 . */
  url: string;
  /** A bearer token for a user: a JWT with the user's authorities. */
  tokenFor(user: string): string;
  /** Every request seen, for assertions. */
  requests: Array<{
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
  }>;
  close(): Promise<void>;
}

export const USERS: MockUser[] = [
  {
    name: "admin",
    authorities: ["ClinicalAdministrators", "SASAdministrators"],
  },
  { name: "ann", authorities: [] },
  { name: "bob", authorities: [] },
];

const jwt = (claims: object): string =>
  [
    Buffer.from('{"alg":"none"}').toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "signature",
  ].join(".");

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: number,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export async function startClinicalMock(
  options: MockOptions = {},
): Promise<ClinicalMock> {
  // --- state ---
  const items = new Map<string, Item>();
  const memberships = new Map<string, Principal[]>();
  const roles = new Map<string, Role>();
  const groups = new Map<string, Group>();
  const acls = new Map<string, AclEntry[]>();
  const statuses = new Map<string, unknown>();
  const requests: ClinicalMock["requests"] = [];
  const tokens = new Map<string, string>();
  for (const user of USERS) {
    tokens.set(
      jwt({
        user_name: user.name,
        authorities: user.authorities,
        jti: randomUUID(),
      }),
      user.name,
    );
  }
  const tokenOf = (user: string): string => {
    for (const [token, name] of tokens) {
      if (name === user) {
        return token;
      }
    }
    throw new Error(`No user ${user}`);
  };

  items.set("1", {
    id: "1",
    name: "",
    typeId: "tenant",
    primaryType: "CONTEXT",
    path: "/",
    state: "ACTIVE",
    owner: "admin",
    version: 1,
  });
  const typeOf = (id: string): TypeDef | undefined =>
    TYPES.find((candidate) => candidate.id === id);
  const principal = (name: string): Principal => ({
    id: name,
    typeId: "user",
    name,
  });
  const principalBody = (p: Principal) => ({
    version: 1,
    id: p.id,
    typeId: p.typeId,
    name: p.name,
    displayName: `${p.name} (${p.name})`,
  });
  const etag = (version: number) => `"v${version}"`;

  // --- rules ---
  const item = (id: string): Item => {
    const found = items.get(id);
    if (!found) {
      throw new HttpError(
        404,
        145014,
        `No resource with the identifier "${id}" was found.`,
        ["Repository item was not found."],
      );
    }
    return found;
  };
  const isTopLevel = (found: Item): boolean =>
    found.parentId === "1" &&
    !!typeOf(found.typeId)?.capabilities.includes("TOP");
  const ancestors = (found: Item): Item[] => {
    const chain: Item[] = [];
    let current: Item | undefined = found;
    while (current) {
      chain.push(current);
      current = current.parentId ? items.get(current.parentId) : undefined;
    }
    return chain;
  };
  const descendants = (found: Item): Item[] =>
    [...items.values()].filter(
      (other) =>
        other.id !== found.id &&
        other.path.startsWith(`${found.path === "/" ? "" : found.path}/`),
    );
  /** Privileges a user holds in a context: roles defined there or above. */
  const privilegesOf = (user: string, context: Item): Set<string> => {
    const held = new Set<string>();
    const above = new Set(ancestors(context).map((a) => a.id));
    for (const role of roles.values()) {
      if (
        above.has(role.contextId) &&
        role.members.some((m) => m.id === user)
      ) {
        role.privileges.forEach((p) => held.add(p));
      }
    }
    return held;
  };
  const requirePrivilege = (
    user: string,
    context: Item,
    privilege: string,
    label: string,
  ) => {
    if (!privilegesOf(user, context).has(privilege)) {
      throw new HttpError(
        403,
        145200,
        `You cannot perform this action. You have not been granted the privilege "${label}".`,
      );
    }
  };
  const isAdminUser = (user: string): boolean =>
    !!USERS.find((u) => u.name === user)?.authorities.includes(
      "ClinicalAdministrators",
    );
  /**
   * The two modes: top-level actions need the header (and an administrator),
   * and inside a context the header is refused.
   */
  const checkMode = (
    user: string,
    headers: http.IncomingHttpHeaders,
    topLevel: boolean,
  ) => {
    const admin = headers["x-sas-clinical-authorization"] === "ADMIN";
    if (topLevel && !admin) {
      throw new HttpError(403, 145021, "Access is denied.", [
        "Administrative authorization is required.",
      ]);
    }
    if (!topLevel && admin) {
      throw new HttpError(403, 145022, "Access is denied.", [
        "You cannot perform this action as an administrator.",
      ]);
    }
    if (topLevel && !isAdminUser(user)) {
      throw new HttpError(403, 145021, "Access is denied.", [
        "Administrative authorization is required.",
      ]);
    }
  };
  /** Who has access: header optional unless the option demands it. */
  /**
   * Who may change who has access. Checked on a server: in normal mode the
   * user must own the context or hold the privilege (Manage Membership, Manage
   * Roles), and for permissions and the owner must be the owner; otherwise
   * 145200 (privilege) or 145193 (administrative permission). In administrator
   * mode on a top-level context an administrator needs neither. The header is
   * refused inside a context (145022).
   */
  const checkAccessMode = (
    user: string,
    headers: http.IncomingHttpHeaders,
    found: Item,
    need: "owner" | { privilege: string; label: string },
  ) => {
    const admin = headers["x-sas-clinical-authorization"] === "ADMIN";
    if (admin && !isTopLevel(found)) {
      throw new HttpError(403, 145022, "Access is denied.", [
        "You cannot perform this action as an administrator.",
      ]);
    }
    if (admin && !isAdminUser(user)) {
      throw new HttpError(403, 145021, "Access is denied.", [
        "Administrative authorization is required.",
      ]);
    }
    if (admin) {
      return;
    }
    if (isTopLevel(found) && options.requireAdminModeForTopLevelAccess) {
      throw new HttpError(403, 145021, "Access is denied.", [
        "Administrative authorization is required.",
      ]);
    }
    if (found.owner === user) {
      return;
    }
    if (need === "owner") {
      throw new HttpError(403, 145193, "Admin access is denied.", [
        `You cannot perform this action. You have not been granted administrative permission on "${found.path}".`,
      ]);
    }
    requirePrivilege(user, found, need.privilege, need.label);
  };
  const requireIfMatch = (
    headers: http.IncomingHttpHeaders,
    current: number,
  ) => {
    const given = headers["if-match"];
    if (!given) {
      throw new HttpError(
        428,
        1011,
        'The request header field "If-Match" is required.',
      );
    }
    if (given !== etag(current)) {
      throw new HttpError(412, 1012, "The entity tag does not match.");
    }
  };
  const itemBody = (found: Item) => ({
    version: 1,
    id: found.id,
    typeId: found.typeId,
    primaryType: found.primaryType,
    name: found.name,
    path: found.path,
    location: found.parentId ? (items.get(found.parentId)?.path ?? "/") : "/",
    state: found.state,
    owner: found.owner,
    ownerDisplayName: `${found.owner} (${found.owner})`,
  });
  const collection = (list: unknown[]) => ({
    name: "items",
    start: 0,
    count: list.length,
    limit: 500,
    items: list,
    links: [],
  });
  const defaultAcl = (owner: string, contextId: string): AclEntry[] => [
    {
      principal: { id: owner, typeId: "aclOwner", name: "Owner" },
      read: "ALLOW",
      write: "ALLOW",
      delete: "ALLOW",
      admin: "ALLOW",
    },
    {
      principal: { id: contextId, typeId: "aclMembers", name: "Members" },
      read: "ALLOW",
      write: "UNSET",
      delete: "UNSET",
      admin: "UNSET",
    },
  ];
  const aclBody = (id: string) => {
    const found = item(id);
    return {
      version: 1,
      itemId: id,
      itemTypeId: found.typeId,
      current: true,
      owner: { ...principalBody(principal(found.owner)) },
      entries: (acls.get(id) ?? defaultAcl(found.owner, id)).map((entry) => ({
        version: 1,
        principal: entry.principal,
        readPermission: entry.read,
        writePermission: entry.write,
        deletePermission: entry.delete,
        adminPermission: entry.admin,
      })),
    };
  };
  const roleBody = (role: Role, viewedFrom: string) => ({
    version: 1,
    id: role.id,
    typeId: "roleassignment",
    name: role.name,
    displayName: role.name,
    description: role.description,
    assignedContextId: viewedFrom,
    definedContextId: role.contextId,
    inherited: role.contextId !== viewedFrom,
  });
  const groupBody = (group: Group) => ({
    version: 1,
    id: group.id,
    typeId: "group",
    name: group.name,
    description: group.description,
    contextId: group.contextId,
  });
  const matches = (
    candidate: Principal,
    search: string | undefined,
  ): boolean => {
    if (!search) {
      return true;
    }
    const m = /^contains\(name,'(.*)'\)$/.exec(search);
    return m ? candidate.name.toLowerCase().includes(m[1].toLowerCase()) : true;
  };
  const everyone = (): Principal[] => USERS.map((u) => principal(u.name));
  const updateMembers = (list: Principal[], body: unknown): Principal[] => {
    if (!isRecord(body)) {
      throw new HttpError(400, 145008, "The request body is missing.");
    }
    const read = (key: string): Principal[] =>
      (Array.isArray(body[key]) ? body[key] : []).flatMap((entry: unknown) => {
        const id = isRecord(entry) ? str(entry.id) : undefined;
        const typeId = isRecord(entry) ? str(entry.typeId) : undefined;
        return id
          ? [
              {
                id,
                typeId:
                  typeId === "group" ? ("group" as const) : ("user" as const),
                name: id,
              },
            ]
          : [];
      });
    const removed = new Set(read("removeMembers").map((m) => m.id));
    const next = list.filter((m) => !removed.has(m.id));
    for (const add of read("addMembers")) {
      if (!next.some((m) => m.id === add.id)) {
        next.push(add);
      }
    }
    return next;
  };

  // --- request handling ---
  type Handled = {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
  };
  const handle = async (
    method: string,
    url: URL,
    headers: http.IncomingHttpHeaders,
    rawBody: string,
    user: string,
  ): Promise<Handled> => {
    const path = url.pathname;
    const q = url.searchParams;
    let body: unknown;
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        throw new HttpError(400, 1004, "The request body is not valid JSON.");
      }
    }
    const withBody = ["POST", "PUT", "PATCH"].includes(method);
    const contentType = headers["content-type"];
    // The real server insists on a Content-Type on these, even with no body.
    const needsContentType = (): void => {
      if (!contentType) {
        throw new HttpError(
          415,
          0,
          'The request header field "Content-Type" is required.',
        );
      }
      if (!String(contentType).startsWith("application/json")) {
        throw new HttpError(
          415,
          0,
          `The value (${contentType}) for the request header field "Content-Type" does not specify a supported media type.`,
        );
      }
    };

    // action status
    let m = /^\/clinicalActionStatus\/actionstatus\/([^/]+)$/.exec(path);
    if (m && method === "GET") {
      const status = statuses.get(decodeURIComponent(m[1]));
      if (!status) {
        throw new HttpError(404, 145014, "No such action.");
      }
      return { status: 200, body: status };
    }
    if (!path.startsWith(BASE)) {
      throw new HttpError(404, 1002, "No such resource.");
    }
    const rest = path.slice(BASE.length);

    if (rest === "/types" && method === "GET") {
      return { status: 200, body: collection(TYPES) };
    }
    if (rest === "/repository/paths" && method === "GET") {
      const wanted = q.get("path") ?? "/";
      const found = [...items.values()].find((i) => i.path === wanted);
      if (!found) {
        throw new HttpError(404, 145014, "Repository item was not found.");
      }
      return { status: 200, body: itemBody(found) };
    }
    if (rest === "/roles/privileges" && method === "GET") {
      return {
        status: 200,
        body: collection(
          PRIVILEGES.map(([id, name]) => ({
            version: 1,
            id,
            typeId: "privilege",
            name,
            description: name,
          })),
        ),
      };
    }

    // authorizations: the user's own rights on an item
    m = /^\/authorizations\/([^/]+)\/(privileges|permissions)$/.exec(rest);
    if (m && method === "GET") {
      const found = items.get(decodeURIComponent(m[1]));
      if (!found || found.id === "1") {
        throw new HttpError(
          404,
          m[2] === "privileges" ? 145191 : 145190,
          "Not granted to this user.",
        );
      }
      return {
        status: 200,
        body:
          m[2] === "privileges"
            ? [...privilegesOf(user, found)]
            : ["READ", "WRITE"],
      };
    }

    // items
    if (rest === "/repository/items/batch" && method === "POST") {
      const action = q.get("action");
      if (action !== "STATE" || !isRecord(body)) {
        throw new HttpError(400, 145008, "Only the STATE action is simulated.");
      }
      const wanted = body.state === "CLOSED" ? "CLOSED" : "ACTIVE";
      const cascade = body.cascade === true;
      const details: Array<{
        itemName: string;
        message: string;
        completionStatus: string;
      }> = [];
      for (const path of Array.isArray(body.paths) ? body.paths : []) {
        const target = [...items.values()].find((i) => i.path === path);
        if (!target) {
          details.push({
            itemName: String(path),
            message: "Not found.",
            completionStatus: "ERROR",
          });
          continue;
        }
        if (!privilegesOf(user, target).has("PRIVILEGE_MANAGE_STATE")) {
          details.push({
            itemName: target.name,
            message:
              'Repository item state was not set because you have not been granted the "Manage State" privilege.',
            completionStatus: "ERROR",
          });
          continue;
        }
        target.state = wanted;
        // Closing always closes what is inside; reopening only with cascade.
        if (wanted === "CLOSED" || cascade) {
          for (const inside of descendants(target)) {
            if (inside.primaryType === "CONTEXT") {
              inside.state = wanted;
            }
          }
        }
      }
      const id = randomUUID();
      const failed = details.length > 0;
      statuses.set(id, {
        version: 1,
        summary: {
          id,
          endTimeStamp: new Date().toISOString(),
          progressStatus: "COMPLETED",
          completionStatus: failed ? "ERROR" : "INFO",
        },
        details,
      });
      return {
        status: 202,
        headers: { location: `/clinicalActionStatus/actionstatus/${id}` },
      };
    }
    m = /^\/repository\/items\/([^/]+)(\/[a-z]+)?$/.exec(rest);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const sub = m[2];
      const found = item(id);
      if (!sub && method === "GET") {
        return {
          status: 200,
          body: itemBody(found),
          headers: { etag: etag(found.version) },
        };
      }
      if (sub === "/children" && method === "GET") {
        return {
          status: 200,
          body: collection(
            [...items.values()].filter((i) => i.parentId === id).map(itemBody),
          ),
        };
      }
      if (sub === "/children" && method === "POST") {
        const name = q.get("name");
        const kind = q.get("type");
        if (!name) {
          throw new HttpError(
            400,
            145008,
            'Required request parameter "name" is missing.',
          );
        }
        if (
          headers.accept &&
          !String(headers.accept).includes("application/json")
        ) {
          throw new HttpError(406, 1005, "Only application/json is accepted.");
        }
        const parentType = typeOf(found.typeId);
        let typeId = "folder";
        if (kind === "CONTEXT") {
          typeId = q.get("typeId") ?? "";
          if (!typeId) {
            throw new HttpError(
              400,
              145008,
              'Required request parameter "typeId" is missing.',
            );
          }
          if (!parentType?.allowableChildTypes.includes(typeId)) {
            throw new HttpError(
              400,
              145116,
              "The item could not be added at the location specified.",
              [
                `Parent type ${parentType?.name} does not allow children of type ${typeOf(typeId)?.name ?? typeId}.`,
              ],
            );
          }
          checkMode(user, headers, found.id === "1");
        } else if (headers["x-sas-clinical-authorization"]) {
          throw new HttpError(403, 145022, "Access is denied.", [
            "You cannot perform this action as an administrator.",
          ]);
        }
        const created: Item = {
          id: randomUUID(),
          name,
          typeId,
          primaryType: kind === "CONTEXT" ? "CONTEXT" : "FOLDER",
          parentId: found.id,
          path: `${found.path === "/" ? "" : found.path}/${name}`,
          state: "ACTIVE",
          owner: user,
          version: 1,
        };
        items.set(created.id, created);
        if (kind === "CONTEXT") {
          memberships.set(created.id, [principal(user)]);
        }
        return {
          status: 201,
          body: itemBody(created),
          headers: { etag: etag(1) },
        };
      }
      if (!sub && method === "PATCH") {
        requireIfMatch(headers, found.version);
        if (found.primaryType === "CONTEXT") {
          checkMode(user, headers, isTopLevel(found));
        }
        const name = isRecord(body) ? str(body.name) : undefined;
        if (!name) {
          throw new HttpError(
            400,
            145017,
            "Property is not valid on the resource.",
          );
        }
        const oldPath = found.path;
        found.name = name;
        found.path = `${(items.get(found.parentId ?? "1")?.path ?? "").replace(/\/$/, "")}/${name}`;
        for (const inside of descendants({ ...found, path: oldPath })) {
          inside.path = found.path + inside.path.slice(oldPath.length);
        }
        found.version++;
        return {
          status: 200,
          body: itemBody(found),
          headers: { etag: etag(found.version) },
        };
      }
      if (!sub && method === "DELETE") {
        if (found.primaryType === "CONTEXT") {
          if (q.get("permanent") !== "true") {
            throw new HttpError(
              400,
              145020,
              "Context types cannot be logically deleted.",
              ["Context types cannot be logically deleted."],
            );
          }
          if (isTopLevel(found)) {
            checkMode(user, headers, true);
          } else {
            checkMode(user, headers, false);
            requirePrivilege(
              user,
              found,
              "PRIVILEGE_PERMANENTLY_DELETE",
              "Permanently Delete Items",
            );
          }
          if (
            [found, ...descendants(found)].some((i) => i.state === "CLOSED")
          ) {
            throw new HttpError(
              400,
              145111,
              "The item is currently in a closed state.",
              ["Repository item is deactivated."],
            );
          }
          const gone = new Set([
            found.id,
            ...descendants(found).map((i) => i.id),
          ]);
          for (const id of gone) {
            items.delete(id);
            memberships.delete(id);
          }
          for (const [rid, role] of roles) {
            if (gone.has(role.contextId)) {
              roles.delete(rid);
            }
          }
          for (const [gid, group] of groups) {
            if (gone.has(group.contextId)) {
              groups.delete(gid);
            }
          }
        } else {
          items.delete(found.id);
        }
        return { status: 204 };
      }
      if (sub === "/permissions" && method === "GET") {
        return { status: 200, body: aclBody(id) };
      }
      if (sub === "/permissions" && method === "PATCH") {
        checkAccessMode(user, headers, found, "owner");
        const entries = acls.get(id) ?? defaultAcl(found.owner, id);
        const read = (key: string): unknown[] =>
          isRecord(body) && Array.isArray(body[key]) ? body[key] : [];
        const apply = (entry: unknown, add: boolean) => {
          if (!isRecord(entry) || !isRecord(entry.principal)) {
            return;
          }
          const pid = str(entry.principal.id) ?? "";
          const next: AclEntry = {
            principal: {
              id: pid,
              typeId: str(entry.principal.typeId) ?? "user",
              name:
                entries.find((e) => e.principal.id === pid)?.principal.name ??
                pid,
            },
            read:
              entry.readPermission === "ALLOW" ||
              entry.readPermission === "DENY"
                ? entry.readPermission
                : "UNSET",
            write:
              entry.writePermission === "ALLOW" ||
              entry.writePermission === "DENY"
                ? entry.writePermission
                : "UNSET",
            delete:
              entry.deletePermission === "ALLOW" ||
              entry.deletePermission === "DENY"
                ? entry.deletePermission
                : "UNSET",
            admin:
              entry.adminPermission === "ALLOW" ||
              entry.adminPermission === "DENY"
                ? entry.adminPermission
                : "UNSET",
          };
          const at = entries.findIndex((e) => e.principal.id === pid);
          if (at >= 0) {
            entries[at] = next;
          } else if (add) {
            entries.push(next);
          }
        };
        for (const entry of read("additions")) {
          apply(entry, true);
        }
        for (const entry of read("updates")) {
          apply(entry, false);
        }
        for (const removal of read("removals")) {
          const rid = isRecord(removal) ? str(removal.id) : undefined;
          const at = entries.findIndex((e) => e.principal.id === rid);
          if (at >= 0) {
            entries.splice(at, 1);
          }
        }
        acls.set(id, entries);
        return { status: 200, body: aclBody(id) };
      }
      if (sub === "/owner" && method === "GET") {
        return { status: 200, body: principalBody(principal(found.owner)) };
      }
      if (sub === "/owner" && method === "PUT") {
        checkAccessMode(user, headers, found, "owner");
        // The query parameter is `owner`; the API documents `ownerId`.
        const owner = q.get("owner");
        if (!owner) {
          throw new HttpError(
            400,
            145008,
            'Required request parameter "owner" is missing.',
          );
        }
        if (!(memberships.get(found.id) ?? []).some((m) => m.id === owner)) {
          // Checked on a server: a 500 that explains itself only in details.
          throw new HttpError(
            500,
            145000,
            "The server has encountered an error.",
            [
              `The user "${owner}" is currently specified as the owner on the acl and is not a valid member of the context.`,
            ],
          );
        }
        found.owner = owner;
        return { status: 200, body: principalBody(principal(owner)) };
      }
    }

    // memberships
    m = /^\/memberships\/([^/]+)(\/members(\/candidates)?)?$/.exec(rest);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const found = item(id);
      const members = memberships.get(id) ?? [];
      if (!m[2] && method === "GET") {
        return {
          status: 200,
          body: {
            version: 1,
            id,
            typeId: "membership",
            contextTypeId: found.typeId,
          },
          headers: { etag: etag(found.version) },
        };
      }
      if (m[2] && !m[3] && method === "GET") {
        return { status: 200, body: collection(members.map(principalBody)) };
      }
      if (m[3] && method === "GET") {
        const limit = Number(q.get("limit") ?? 50);
        return {
          status: 200,
          // Like the real server: current members can be among them.
          body: collection(
            everyone()
              .filter((c) => matches(c, q.get("filter") ?? undefined))
              .slice(0, limit)
              .map(principalBody),
          ),
        };
      }
      if (m[2] && !m[3] && method === "PATCH") {
        needsContentType();
        requireIfMatch(headers, found.version);
        checkAccessMode(user, headers, found, {
          privilege: "PRIVILEGE_MANAGE_MEMBERSHIP",
          label: "Manage Membership",
        });
        memberships.set(id, updateMembers(members, body));
        found.version++;
        return {
          status: 200,
          body: { version: 1, id, typeId: "membership" },
          headers: { etag: etag(found.version) },
        };
      }
    }

    // roles
    if (rest === "/roles" && method === "GET") {
      const contextId = q.get("contextId");
      if (!contextId) {
        throw new HttpError(
          400,
          145008,
          'Required request parameter "contextId" is missing.',
        );
      }
      item(contextId);
      // Only the roles created in this context are listed; the privileges
      // they give still apply in the contexts inside (see privilegesOf).
      return {
        status: 200,
        body: collection(
          [...roles.values()]
            .filter((r) => r.contextId === contextId)
            .map((r) => roleBody(r, contextId)),
        ),
      };
    }
    if (rest === "/roles" && method === "POST") {
      const contextId = q.get("contextId");
      const name = q.get("name");
      if (!contextId || !name) {
        throw new HttpError(
          400,
          145008,
          "Required request parameters are missing.",
        );
      }
      const here = item(contextId);
      checkAccessMode(user, headers, here, {
        privilege: "PRIVILEGE_MANAGE_ROLES",
        label: "Manage Roles",
      });
      const role: Role = {
        id: randomUUID(),
        name,
        description: q.get("description") ?? undefined,
        contextId,
        privileges: new Set(),
        members: [],
        version: 1,
      };
      roles.set(role.id, role);
      return {
        status: 201,
        body: roleBody(role, contextId),
        headers: { etag: etag(1) },
      };
    }
    m = /^\/roles\/([^/]+)(\/(members|privileges)(\/candidates)?)?$/.exec(rest);
    if (m) {
      const role = roles.get(decodeURIComponent(m[1]));
      if (!role) {
        throw new HttpError(404, 145014, "Role does not exist.");
      }
      const part = m[3];
      if (!part && method === "GET") {
        return {
          status: 200,
          body: roleBody(role, role.contextId),
          headers: { etag: etag(role.version) },
        };
      }
      if (!part && method === "DELETE") {
        requireIfMatch(headers, role.version);
        roles.delete(role.id);
        return { status: 204 };
      }
      if (part === "privileges" && method === "GET") {
        return {
          status: 200,
          body: collection(
            PRIVILEGES.filter(([id]) => role.privileges.has(id)).map(
              ([id, name]) => ({ version: 1, id, typeId: "privilege", name }),
            ),
          ),
        };
      }
      if (part === "privileges" && method === "PATCH") {
        requireIfMatch(headers, role.version);
        if (isRecord(body)) {
          for (const id of Array.isArray(body.addPrivileges)
            ? body.addPrivileges
            : []) {
            role.privileges.add(String(id));
          }
          for (const id of Array.isArray(body.removePrivileges)
            ? body.removePrivileges
            : []) {
            role.privileges.delete(String(id));
          }
        }
        role.version++;
        return {
          status: 200,
          body: roleBody(role, role.contextId),
          headers: { etag: etag(role.version) },
        };
      }
      if (part === "members" && m[4] && method === "GET") {
        // Only members of the context can hold the role.
        const context = memberships.get(role.contextId) ?? [];
        const candidates = context.filter(
          (c) =>
            !role.members.some((h) => h.id === c.id) &&
            matches(c, q.get("filter") ?? undefined),
        );
        return { status: 200, body: collection(candidates.map(principalBody)) };
      }
      if (part === "members" && method === "GET") {
        return {
          status: 200,
          body: collection(role.members.map(principalBody)),
        };
      }
      if (part === "members" && method === "PATCH") {
        requireIfMatch(headers, role.version);
        role.members = updateMembers(role.members, body);
        role.version++;
        return {
          status: 200,
          body: roleBody(role, role.contextId),
          headers: { etag: etag(role.version) },
        };
      }
    }

    // groups
    if (rest === "/groups" && method === "GET") {
      const contextId = q.get("contextId");
      if (!contextId) {
        throw new HttpError(
          400,
          145008,
          'Required request parameter "contextId" is missing.',
        );
      }
      return {
        status: 200,
        body: collection(
          [...groups.values()]
            .filter((g) => g.contextId === contextId)
            .map(groupBody),
        ),
      };
    }
    if (rest === "/groups" && method === "POST") {
      needsContentType();
      const contextId = q.get("contextId");
      const name = q.get("name");
      if (!contextId || !name) {
        throw new HttpError(
          400,
          145008,
          "Required request parameters are missing.",
        );
      }
      checkAccessMode(user, headers, item(contextId), {
        privilege: "PRIVILEGE_MANAGE_ROLES",
        label: "Manage Roles",
      });
      const group: Group = {
        id: randomUUID(),
        name,
        description: q.get("description") ?? undefined,
        contextId,
        members: [],
        version: 1,
      };
      groups.set(group.id, group);
      return {
        status: 201,
        body: groupBody(group),
        headers: { etag: etag(1) },
      };
    }
    m = /^\/groups\/([^/]+)(\/members(\/candidates)?)?$/.exec(rest);
    if (m) {
      const group = groups.get(decodeURIComponent(m[1]));
      if (!group) {
        throw new HttpError(404, 145014, "Group does not exist.");
      }
      if (!m[2] && method === "GET") {
        return {
          status: 200,
          body: groupBody(group),
          headers: { etag: etag(group.version) },
        };
      }
      if (!m[2] && method === "DELETE") {
        requireIfMatch(headers, group.version);
        groups.delete(group.id);
        return { status: 204 };
      }
      if (m[3] && method === "GET") {
        const context = memberships.get(group.contextId) ?? [];
        return {
          status: 200,
          body: collection(
            context
              .filter(
                (c) =>
                  !group.members.some((h) => h.id === c.id) &&
                  matches(c, q.get("filter") ?? undefined),
              )
              .map(principalBody),
          ),
        };
      }
      if (m[2] && !m[3] && method === "GET") {
        return {
          status: 200,
          body: collection(group.members.map(principalBody)),
        };
      }
      if (m[2] && !m[3] && method === "PATCH") {
        requireIfMatch(headers, group.version);
        group.members = updateMembers(group.members, body);
        group.version++;
        return {
          status: 200,
          body: groupBody(group),
          headers: { etag: etag(group.version) },
        };
      }
    }

    if (withBody) {
      needsContentType();
    }
    throw new HttpError(
      404,
      1002,
      `The mock does not simulate ${method} ${rest}.`,
    );
  };

  const server = http.createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    req.on("data", (chunk: Uint8Array) => chunks.push(new Uint8Array(chunk)));
    req.on("end", async () => {
      const url = new URL(req.url ?? "/", "http://mock");
      requests.push({
        method: req.method ?? "GET",
        url: `${url.pathname}${url.search}`,
        headers: req.headers,
      });
      const send = (
        status: number,
        body?: unknown,
        headers: Record<string, string> = {},
      ) => {
        res.writeHead(status, {
          "content-type": "application/json",
          ...headers,
        });
        res.end(body === undefined ? undefined : JSON.stringify(body));
      };
      try {
        const bearer = /^Bearer (.+)$/.exec(
          String(req.headers.authorization ?? ""),
        )?.[1];
        const user = bearer ? tokens.get(bearer) : undefined;
        if (!user) {
          send(401, {
            errorCode: 1001,
            message: "Unauthorized",
            httpStatusCode: 401,
          });
          return;
        }
        const result = await handle(
          req.method ?? "GET",
          url,
          req.headers,
          new TextDecoder().decode(Buffer.concat(chunks)),
          user,
        );
        send(result.status, result.body, result.headers);
      } catch (error) {
        if (error instanceof HttpError) {
          send(error.status, {
            errorCode: error.errorCode,
            message: error.message,
            details: error.details,
            httpStatusCode: error.status,
          });
        } else {
          send(500, {
            errorCode: 1000,
            message: String(error),
            httpStatusCode: 500,
          });
        }
      }
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", resolve),
  );
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    tokenFor: tokenOf,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

if (require.main === module) {
  const port = process.argv[2];
  if (port) {
    process.env.PORT = port;
  }
  void startClinicalMock().then((mock) => {
    console.log(`Clinical Acceleration mock at ${mock.url}`);
    console.log(`Administrator token: ${mock.tokenFor("admin")}`);
    console.log(`Other user (ann) token: ${mock.tokenFor("ann")}`);
  });
}
