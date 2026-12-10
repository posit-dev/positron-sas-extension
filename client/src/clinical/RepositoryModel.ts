// Copyright © 2024, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
// Adapted from sassoftware/vscode-sas-ca-extension
// client/src/components/ContentNavigator/RepositoryModel.ts and
// WorkspaceModel.ts (Apache-2.0).
import { AxiosInstance, isAxiosError } from "axios";
import { randomUUID } from "crypto";

import { getViyaSession } from "../components/AuthProvider";
import { ViyaConnection } from "../viya/connection";
import {
  AclEntry,
  ItemAcl,
  Principal,
  buildCandidatesUrl,
  buildMembersUpdate,
  buildMembersUrl,
  buildMembershipUrl,
  buildPermissionsUpdate,
  candidatesUrl,
  parseAcl,
  parsePrincipals,
} from "./access";
import { getActionToken, pollActionStatus } from "./actionStatus";
import {
  adminErrorKind,
  adminRequestConfig,
  isAdminModeFixable,
  isClinicalAdmin,
} from "./admin";
import { buildAuditEntriesUrl } from "./auditQuery";
import {
  AUDIT_ACTIONS,
  AUDIT_ENTRIES,
  AUTHORIZATIONS,
  CHILDREN_PAGE_LIMIT,
  COLLECTION_MEDIA_TYPE,
  PERMISSION_CONCURRENCY,
  REPOSITORY_FILES,
  REPOSITORY_FILES_CONTENT,
  REPOSITORY_FILE_MEDIA_TYPE,
  REPOSITORY_ITEMS,
  REPOSITORY_ITEMS_BATCH,
  REPOSITORY_ITEM_MEDIA_TYPE,
  REPOSITORY_PATHS,
  ROOT_ITEM_ID,
  ROOT_TYPE_ID,
  SIGNATURE_KEYS,
  SIGNATURE_REASONS,
  SIGNATURE_ROLES,
  TYPES,
  WORKSPACE_ITEMS_BATCH,
} from "./const";
import {
  ContextState,
  STATE_ACTION,
  allowedContextTypes,
  buildStateRequest,
} from "./contexts";
import {
  Group,
  Privilege,
  Role,
  buildCreateGroupUrl,
  buildCreateRoleUrl,
  buildGroupMembersUrl,
  buildGroupUrl,
  buildGroupsUrl,
  buildPrivilegesUpdate,
  buildRoleMembersUrl,
  buildRolePrivilegesUrl,
  buildRoleUrl,
  buildRolesUrl,
  parseGroups,
  parsePrivilegeList,
  parseRoles,
  withUpdateMembers,
} from "./roles";
import { buildSearchUrl } from "./searchQuery";
import { parseQrImage } from "./signatureKey";
import { SIGN_ACTION, SignRequest, parseStringList } from "./signing";
import type {
  ActionStatus,
  AuditAction,
  AuditEntry,
  CheckoutAction,
  ItemPrivileges,
  ObjectType,
  RepositoryItem,
  ResourceCollection,
  Signature,
  VersionHistoryItem,
  VersioningAction,
} from "./types";
import {
  ItemPermission,
  buildChildrenUrl,
  buildIdFilter,
  buildSignaturesUrl,
  buildVersionsUrl,
  collectPages,
  createLimiter,
  getLink,
  isTopLevelContext,
  parsePermissionNames,
  parsePrivileges,
  parseWritePermission,
} from "./utils";

// Moved to ../viya/endpoint.ts and shared; re-exported so existing imports work.
export { getActiveViyaEndpoint } from "../viya/endpoint";

/**
 * REST access to the SAS Clinical Acceleration Repository, authenticated with
 * the extension's own SAS Viya sign-in (no separate profile or login).
 */
export class RepositoryModel {
  private readonly viya: ViyaConnection;
  private objectTypes: ObjectType[] | undefined;
  private rootId: string | undefined;
  private readonly etags = new Map<string, string>();
  // Identifies this client's batch actions to the action status service.
  private readonly clientId = randomUUID();
  private readonly permissions = new Map<string, Promise<ItemPermission>>();
  private readonly knownPermissions = new Map<string, ItemPermission>();
  // Set when the permissions endpoint can't be used on this server; items
  // are then treated as writable and the server enforces its own rules.
  private permissionsUnavailable = false;
  private readonly limitPermissionRequests = createLimiter(
    PERMISSION_CONCURRENCY,
  );

  constructor(private readonly log: (message: string) => void = () => {}) {
    this.viya = new ViyaConnection(log);
  }

  /**
   * Whether the signed-in user is a Clinical Acceleration administrator,
   * read from the groups in the access token. It only decides what to offer;
   * the server still enforces every rule.
   */
  async isAdmin(): Promise<boolean> {
    return isClinicalAdmin((await getViyaSession()).accessToken);
  }

  /** Forget cached state, e.g. after the profile changed. */
  reset(): void {
    this.viya.reset();
    this.objectTypes = undefined;
    this.rootId = undefined;
    this.etags.clear();
    this.permissions.clear();
    this.knownPermissions.clear();
    this.permissionsUnavailable = false;
  }

  /** The user's permission on an item if it has been looked up already. */
  getKnownPermission(id: string): ItemPermission | undefined {
    return this.permissionsUnavailable
      ? "write"
      : this.knownPermissions.get(id);
  }

  /**
   * Look up whether the signed-in user may change an item. Requests are
   * cached per item and run a few at a time. If the endpoint can't be used,
   * every item counts as writable (today's behaviour) and this is logged
   * once.
   */
  loadPermission(id: string): Promise<ItemPermission> {
    if (this.permissionsUnavailable) {
      return Promise.resolve("write");
    }
    let pending = this.permissions.get(id);
    if (!pending) {
      pending = this.limitPermissionRequests(() =>
        this.fetchPermission(id),
      ).then(
        (permission) => {
          this.knownPermissions.set(id, permission);
          return permission;
        },
        (error: unknown) => {
          // E.g. not signed in yet: forget it so the next render retries.
          this.permissions.delete(id);
          throw error;
        },
      );
      this.permissions.set(id, pending);
    }
    return pending;
  }

  private async fetchPermission(id: string): Promise<ItemPermission> {
    if (this.permissionsUnavailable) {
      return "write";
    }
    const connection = await this.getConnection();
    try {
      const { data } = await connection.get<unknown>(
        `${AUTHORIZATIONS}/${encodeURIComponent(id)}/permissions`,
      );
      const canWrite = parseWritePermission(data);
      if (canWrite === undefined) {
        this.markPermissionsUnavailable(
          `unrecognised response ${JSON.stringify(data).slice(0, 200)}`,
        );
        return "write";
      }
      return canWrite ? "write" : "read";
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      if (status === 403) {
        // Not even allowed to read this item's permissions.
        return "read";
      }
      this.markPermissionsUnavailable(
        isAxiosError(error)
          ? `HTTP ${status ?? "?"} ${error.message}`
          : String(error),
      );
      return "write";
    }
  }

  private markPermissionsUnavailable(reason: string): void {
    if (!this.permissionsUnavailable) {
      this.permissionsUnavailable = true;
      this.log(
        `Item permissions are unavailable (${reason}); showing all actions and leaving checks to the server.`,
      );
    }
  }

  async getConnection(): Promise<AxiosInstance> {
    return this.viya.getConnection();
  }

  /** The signed-in Viya user id, used to tell "checked out by me" apart. */
  async getCurrentUserId(): Promise<string | undefined> {
    return this.viya.getCurrentUserId();
  }

  async getObjectType(typeId: string): Promise<ObjectType | undefined> {
    if (!this.objectTypes) {
      const connection = await this.getConnection();
      try {
        // The types collection ignores paging and returns everything at once.
        const { data } =
          await connection.get<ResourceCollection<ObjectType>>(TYPES);
        this.objectTypes = data.items ?? [];
      } catch {
        this.objectTypes = [];
      }
    }
    return this.objectTypes.find((type) => type.id === typeId);
  }

  private async getRootId(): Promise<string> {
    if (!this.rootId) {
      const connection = await this.getConnection();
      try {
        const { data } = await connection.get<RepositoryItem>(
          `${REPOSITORY_PATHS}?path=${encodeURIComponent("/")}`,
        );
        this.rootId = data.id || ROOT_ITEM_ID;
      } catch {
        this.rootId = ROOT_ITEM_ID;
      }
    }
    return this.rootId;
  }

  async getChildren(
    item: RepositoryItem | undefined,
    onTruncated?: (reason: string) => void,
  ): Promise<RepositoryItem[]> {
    const connection = await this.getConnection();
    const parentId = item?.id ?? (await this.getRootId());
    return collectPages<RepositoryItem>(
      async (url) =>
        (await connection.get<ResourceCollection<RepositoryItem>>(url)).data,
      buildChildrenUrl(parentId),
      onTruncated,
    );
  }

  async getItem(id: string): Promise<RepositoryItem> {
    const connection = await this.getConnection();
    const response = await connection.get<RepositoryItem>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(id)}?includeSynchronizationInfo=true`,
    );
    if (response.headers.etag) {
      this.etags.set(id, String(response.headers.etag));
    }
    return response.data;
  }

  /** The item at a repository path. */
  async getItemByPath(path: string): Promise<RepositoryItem> {
    const connection = await this.getConnection();
    const { data } = await connection.get<RepositoryItem>(
      `${REPOSITORY_PATHS}?path=${encodeURIComponent(path)}`,
    );
    return data;
  }

  /**
   * Items matching `filter` (and, with `text`, files whose content matches
   * it): one page of at most `limit`. `total` is what the server counted;
   * `limitReached` says that more may match (content search).
   */
  async searchItems(
    filter: string | undefined,
    text: string | undefined,
    limit: number,
  ): Promise<{
    items: RepositoryItem[];
    total?: number;
    limitReached?: boolean;
  }> {
    const connection = await this.getConnection();
    const { data } = await connection.get<
      ResourceCollection<RepositoryItem> & { limitReached?: boolean }
    >(buildSearchUrl(REPOSITORY_ITEMS, REPOSITORY_FILES, filter, text, limit));
    return {
      items: data.items ?? [],
      total: data.count,
      limitReached: data.limitReached,
    };
  }

  /** Content of an item. The service sends a zip for containers. */
  async getContent(id: string): Promise<Uint8Array> {
    const connection = await this.getConnection();
    const response = await connection.post<ArrayBuffer>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(id)}/content`,
      [""],
      { responseType: "arraybuffer" },
    );
    return new Uint8Array(response.data);
  }

  async download(items: RepositoryItem[]): Promise<Uint8Array> {
    if (items.length === 1) {
      return this.getContent(items[0].id);
    }
    const connection = await this.getConnection();
    const response = await connection.post<ArrayBuffer>(
      REPOSITORY_FILES_CONTENT,
      { filter: buildIdFilter(items.map((item) => item.id)) },
      { responseType: "arraybuffer" },
    );
    return new Uint8Array(response.data);
  }

  async createFolder(
    parent: RepositoryItem,
    name: string,
  ): Promise<RepositoryItem> {
    const connection = await this.getConnection();
    const response = await connection.post<RepositoryItem>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(parent.id)}/children?name=${encodeURIComponent(name)}&type=FOLDER`,
      undefined,
      // Not the item media type the other calls send: this endpoint answers
      // that with 406 and accepts only application/json (#121).
      { headers: { Accept: "application/json" } },
    );
    return response.data;
  }

  async rename(item: RepositoryItem, name: string): Promise<RepositoryItem> {
    // Re-read the item first so the If-Match ETag is current.
    await this.getItem(item.id);
    const topLevel = await this.isTopLevel(item);
    const connection = await this.getConnection();
    const response = await connection.patch<RepositoryItem>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(item.id)}`,
      { name },
      {
        headers: {
          Accept: REPOSITORY_ITEM_MEDIA_TYPE,
          "If-Match": this.etags.get(item.id) ?? "",
          // Renaming an organization is an administrator action.
          ...(topLevel ? adminRequestConfig().headers : {}),
        },
      },
    );
    return response.data;
  }

  /** Whether an item is a top-level context: an organization or business unit. */
  private async isTopLevel(item: RepositoryItem): Promise<boolean> {
    return isTopLevelContext(item, await this.getObjectType(item.typeId));
  }

  /**
   * The kinds of context the server lets you create inside `parent`, or at
   * the top level when `parent` is undefined.
   */
  async getContextTypes(
    parent: RepositoryItem | undefined,
  ): Promise<ObjectType[]> {
    await this.getObjectType(ROOT_TYPE_ID);
    const types = this.objectTypes ?? [];
    const parentType = types.find(
      (type) => type.id === (parent?.typeId ?? ROOT_TYPE_ID),
    );
    return allowedContextTypes(parentType, types);
  }

  /**
   * Create a context. At the top level (no `parent`) this is an administrator
   * action; inside a context the administrator header is refused, so it is
   * only sent there.
   */
  async createContext(
    parent: RepositoryItem | undefined,
    name: string,
    typeId: string,
  ): Promise<RepositoryItem> {
    const connection = await this.getConnection();
    const parentId = parent?.id ?? (await this.getRootId());
    const response = await connection.post<RepositoryItem>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(parentId)}/children?name=${encodeURIComponent(name)}&type=CONTEXT&typeId=${encodeURIComponent(typeId)}`,
      undefined,
      {
        headers: {
          Accept: "application/json",
          ...(parent ? {} : adminRequestConfig().headers),
        },
      },
    );
    return response.data;
  }

  /**
   * Delete a context for good. The server keeps no copy of a context in the
   * recycle bin: its folders, files, roles and groups go with it. A top-level
   * context needs administrator mode; inside one the header is refused and
   * the Permanently Delete Items privilege is needed instead.
   */
  async deleteContext(item: RepositoryItem): Promise<void> {
    // Re-read the item first so the If-Match ETag is current.
    await this.getItem(item.id);
    const topLevel = await this.isTopLevel(item);
    const connection = await this.getConnection();
    await connection.delete(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(item.id)}?permanent=true`,
      {
        headers: {
          "If-Match": this.etags.get(item.id) ?? "",
          ...(topLevel ? adminRequestConfig().headers : {}),
        },
      },
    );
  }

  /**
   * Open or close contexts, and wait for the server. Needs the Manage State
   * privilege on each; without it the action ends with an error per item.
   */
  runStateAction(
    items: RepositoryItem[],
    state: ContextState,
    comment: string,
    includeChildren: boolean,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    return this.runBatchAction(
      REPOSITORY_ITEMS_BATCH,
      STATE_ACTION,
      buildStateRequest(items, state, comment, includeChildren),
      isCancelled,
    );
  }

  /**
   * Run a request that changes who has access. It is first sent as it is.
   * When the server refuses it in a way administrator mode resolves (see
   * `isAdminModeFixable`) and the user is an administrator, it is sent again
   * in administrator mode. The header is refused inside a context (error
   * 145022), so it is not sent unless the server asks; and if the repeat
   * fails too, the first refusal is the one reported.
   */
  private async withAdminFallback<T>(
    run: (config: { headers: Record<string, string> }) => Promise<T>,
  ): Promise<T> {
    try {
      return await run({ headers: {} });
    } catch (error) {
      if (isAdminModeFixable(adminErrorKind(error)) && (await this.isAdmin())) {
        try {
          return await run(adminRequestConfig());
        } catch {
          throw error;
        }
      }
      throw error;
    }
  }

  /**
   * Whether an administrator can act on this item in administrator mode:
   * only a top-level context, where it replaces the privileges a role gives.
   * Callers then leave the server to decide instead of stopping on a
   * privilege the administrator does not hold.
   */
  async canUseAdminMode(item: RepositoryItem): Promise<boolean> {
    return (await this.isTopLevel(item)) && (await this.isAdmin());
  }

  /** The users and groups that are members of a context. */
  async getMembers(
    contextId: string,
    onTruncated?: (reason: string) => void,
  ): Promise<Principal[]> {
    const connection = await this.getConnection();
    const members = await collectPages<unknown>(
      async (url) =>
        (
          await connection.get<ResourceCollection<unknown>>(url, {
            headers: { Accept: COLLECTION_MEDIA_TYPE },
          })
        ).data,
      `${buildMembersUrl(contextId)}?limit=${CHILDREN_PAGE_LIMIT}`,
      onTruncated,
    );
    return parsePrincipals(members);
  }

  /**
   * Users and groups that can be added to a context, at most `limit`, those
   * whose name contains `search` when given. Current members can be among
   * them, so callers leave those out.
   */
  async getMemberCandidates(
    contextId: string,
    search: string | undefined,
    limit = 50,
  ): Promise<Principal[]> {
    const connection = await this.getConnection();
    const { data } = await connection.get<unknown>(
      buildCandidatesUrl(contextId, search, limit),
      { headers: { Accept: COLLECTION_MEDIA_TYPE } },
    );
    return parsePrincipals(data);
  }

  /** Add and remove members of a context in one request. */
  async updateMembers(
    contextId: string,
    add: Principal[],
    remove: Principal[],
  ): Promise<void> {
    const connection = await this.getConnection();
    const body = buildMembersUpdate(add, remove);
    await this.withAdminFallback(async (config) => {
      // The update needs the ETag of the membership as it is now.
      const current = await connection.get<unknown>(
        buildMembershipUrl(contextId),
        { headers: { Accept: "application/json", ...config.headers } },
      );
      await connection.patch(
        `${buildMembersUrl(contextId)}?action=UPDATE_MEMBERS`,
        body,
        {
          headers: {
            Accept: "application/json",
            "If-Match": String(current.headers?.etag ?? ""),
            ...config.headers,
          },
        },
      );
    });
  }

  /** The access control list and owner of an item. */
  async getAcl(itemId: string): Promise<ItemAcl | undefined> {
    const connection = await this.getConnection();
    const { data } = await connection.get<unknown>(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(itemId)}/permissions`,
      { headers: { Accept: "application/json" } },
    );
    return parseAcl(data);
  }

  /** Change entries of an item's access control list. */
  async updatePermissions(
    itemId: string,
    changes: {
      additions?: AclEntry[];
      updates?: AclEntry[];
      removals?: Principal[];
    },
  ): Promise<void> {
    const connection = await this.getConnection();
    const body = buildPermissionsUpdate(changes);
    await this.withAdminFallback(async (config) => {
      await connection.patch(
        `${REPOSITORY_ITEMS}/${encodeURIComponent(itemId)}/permissions?action=UPDATE`,
        body,
        { headers: { Accept: "application/json", ...config.headers } },
      );
    });
  }

  /** Make a user the owner of an item. */
  async setOwner(itemId: string, userId: string): Promise<void> {
    const connection = await this.getConnection();
    await this.withAdminFallback(async (config) => {
      // The query parameter is `owner`, not `ownerId` as the API documents.
      await connection.put(
        `${REPOSITORY_ITEMS}/${encodeURIComponent(itemId)}/owner?owner=${encodeURIComponent(userId)}`,
        undefined,
        { headers: { Accept: "application/json", ...config.headers } },
      );
    });
  }

  // --- roles and groups ---

  private async getCollection(url: string): Promise<unknown> {
    const connection = await this.getConnection();
    const { data } = await connection.get<unknown>(url, {
      headers: { Accept: COLLECTION_MEDIA_TYPE },
    });
    return data;
  }

  /** The roles of a context, including those it inherits. */
  async getRoles(contextId: string): Promise<Role[]> {
    return parseRoles(
      await this.getCollection(buildRolesUrl(contextId, CHILDREN_PAGE_LIMIT)),
    );
  }

  /** Every privilege a role can hold. */
  async getAllPrivileges(): Promise<Privilege[]> {
    return parsePrivilegeList(
      await this.getCollection("/clinicalRepository/roles/privileges"),
    );
  }

  async getRolePrivileges(roleId: string): Promise<Privilege[]> {
    return parsePrivilegeList(
      await this.getCollection(buildRolePrivilegesUrl(roleId)),
    );
  }

  async getRoleMembers(roleId: string): Promise<Principal[]> {
    return parsePrincipals(
      await this.getCollection(
        `${buildRoleMembersUrl(roleId)}?limit=${CHILDREN_PAGE_LIMIT}`,
      ),
    );
  }

  /** Members of the context who do not hold the role yet. */
  async getRoleMemberCandidates(
    roleId: string,
    search: string | undefined,
    limit = 50,
  ): Promise<Principal[]> {
    return parsePrincipals(
      await this.getCollection(
        candidatesUrl(buildRoleMembersUrl(roleId), search, limit),
      ),
    );
  }

  async createRole(
    contextId: string,
    name: string,
    description?: string,
  ): Promise<Role> {
    const connection = await this.getConnection();
    const response = await this.withAdminFallback((config) =>
      connection.post<unknown>(
        buildCreateRoleUrl(contextId, name, description),
        undefined,
        {
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...config.headers,
          },
        },
      ),
    );
    const [role] = parseRoles([response.data]);
    if (!role) {
      throw new Error("The server did not describe the new role.");
    }
    return role;
  }

  /** Change a role's privileges. */
  async updateRolePrivileges(
    roleId: string,
    add: string[],
    remove: string[],
  ): Promise<void> {
    await this.patchWithEtag(
      buildRoleUrl(roleId),
      buildRolePrivilegesUrl(roleId),
      buildPrivilegesUpdate(add, remove),
    );
  }

  async updateRoleMembers(
    roleId: string,
    add: Principal[],
    remove: Principal[],
  ): Promise<void> {
    await this.patchWithEtag(
      buildRoleUrl(roleId),
      withUpdateMembers(buildRoleMembersUrl(roleId)),
      buildMembersUpdate(add, remove),
    );
  }

  async deleteRole(roleId: string): Promise<void> {
    await this.deleteWithEtag(buildRoleUrl(roleId));
  }

  async getGroups(contextId: string): Promise<Group[]> {
    return parseGroups(
      await this.getCollection(buildGroupsUrl(contextId, CHILDREN_PAGE_LIMIT)),
    );
  }

  async getGroupMembers(groupId: string): Promise<Principal[]> {
    return parsePrincipals(
      await this.getCollection(
        `${buildGroupMembersUrl(groupId)}?limit=${CHILDREN_PAGE_LIMIT}`,
      ),
    );
  }

  async getGroupMemberCandidates(
    groupId: string,
    search: string | undefined,
    limit = 50,
  ): Promise<Principal[]> {
    return parsePrincipals(
      await this.getCollection(
        candidatesUrl(buildGroupMembersUrl(groupId), search, limit),
      ),
    );
  }

  async createGroup(
    contextId: string,
    name: string,
    description?: string,
  ): Promise<Group> {
    const connection = await this.getConnection();
    const response = await this.withAdminFallback((config) =>
      connection.post<unknown>(
        buildCreateGroupUrl(contextId, name, description),
        undefined,
        {
          headers: {
            Accept: "application/json",
            // The server refuses the request (415) without a Content-Type,
            // even though there is no body.
            "Content-Type": "application/json",
            ...config.headers,
          },
        },
      ),
    );
    const [group] = parseGroups([response.data]);
    if (!group) {
      throw new Error("The server did not describe the new group.");
    }
    return group;
  }

  async updateGroupMembers(
    groupId: string,
    add: Principal[],
    remove: Principal[],
  ): Promise<void> {
    await this.patchWithEtag(
      buildGroupUrl(groupId),
      withUpdateMembers(buildGroupMembersUrl(groupId)),
      buildMembersUpdate(add, remove),
    );
  }

  async deleteGroup(groupId: string): Promise<void> {
    await this.deleteWithEtag(buildGroupUrl(groupId));
  }

  /**
   * PATCH `url` with the ETag of `resourceUrl` as it is now: roles and
   * groups take the ETag of the role or group itself, also for their members
   * and privileges, whose collections have none.
   */
  private async patchWithEtag(
    resourceUrl: string,
    url: string,
    body: unknown,
  ): Promise<void> {
    const connection = await this.getConnection();
    await this.withAdminFallback(async (config) => {
      const current = await connection.get<unknown>(resourceUrl, {
        headers: { Accept: "application/json", ...config.headers },
      });
      await connection.patch(url, body, {
        headers: {
          Accept: "application/json",
          "If-Match": String(current.headers?.etag ?? ""),
          ...config.headers,
        },
      });
    });
  }

  private async deleteWithEtag(resourceUrl: string): Promise<void> {
    const connection = await this.getConnection();
    await this.withAdminFallback(async (config) => {
      const current = await connection.get<unknown>(resourceUrl, {
        headers: { Accept: "application/json", ...config.headers },
      });
      await connection.delete(resourceUrl, {
        headers: {
          "If-Match": String(current.headers?.etag ?? ""),
          ...config.headers,
        },
      });
    });
  }

  async upload(
    container: RepositoryItem,
    name: string,
    content: Uint8Array,
    expand: boolean,
    comment?: string,
    version?: string,
  ): Promise<RepositoryItem> {
    const connection = await this.getConnection();
    let url = `${REPOSITORY_ITEMS}/${encodeURIComponent(container.id)}/content?name=${encodeURIComponent(name)}&expand=${expand}`;
    if (comment) {
      url += `&comment=${encodeURIComponent(comment)}`;
    }
    // Versioning needs a privilege most users lack, so only send a version
    // when one was asked for. MAJOR and MINOR are keywords for the server.
    if (version) {
      url += `&fileVersion=${encodeURIComponent(version.toUpperCase())}`;
    }
    // The API takes multipart/form-data with a single `file` part whose own
    // filename becomes the stored name (see the putRepositoryItemContent spec).
    // axios sets the Content-Type, including the boundary, for FormData.
    const body = new FormData();
    // slice() hands Blob a plain ArrayBuffer-backed copy.
    body.append("file", new Blob([content.slice()]), name);
    const response = await connection.put<RepositoryItem>(url, body, {
      headers: { Accept: REPOSITORY_ITEM_MEDIA_TYPE },
    });
    return response.data;
  }

  /**
   * Start a batch action on `batchUrl` (the repository or the workspace batch
   * endpoint) and return the id of its action status. The action runs
   * asynchronously: poll it with `waitForAction`.
   */
  async startBatchAction(
    batchUrl: string,
    action: string,
    body: unknown,
  ): Promise<string> {
    const connection = await this.getConnection();
    const response = await connection.post(
      `${batchUrl}?action=${action}&clientId=${this.clientId}`,
      body,
    );
    const token = getActionToken(response.headers.location);
    if (!token) {
      throw new Error("The server did not return an action status.");
    }
    return token;
  }

  /** Wait until the server reports an action as ended. */
  async waitForAction(
    token: string,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    const connection = await this.getConnection();
    return pollActionStatus(
      (url, config) => connection.get<ActionStatus>(url, config),
      token,
      { isCancelled },
    );
  }

  /** Start a batch action and wait for the server to finish it. */
  async runBatchAction(
    batchUrl: string,
    action: string,
    body: unknown,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    const token = await this.startBatchAction(batchUrl, action, body);
    return this.waitForAction(token, isCancelled);
  }

  /**
   * Check items out to (or revert them from) the user's Clinical Acceleration
   * workspace, and wait for the server to finish.
   */
  runCheckoutAction(
    action: CheckoutAction,
    items: RepositoryItem[],
    copyContent: boolean,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    const paths = items.map((item) => item.path);
    const body =
      action === "REPOSITORY_CHECK_OUT" ? { paths, copyContent } : paths;
    return this.runBatchAction(
      WORKSPACE_ITEMS_BATCH,
      action,
      body,
      isCancelled,
    );
  }

  /**
   * Delete an item. This is a soft delete: the item goes to the recycle bin
   * of the Clinical Repository and can be restored there.
   */
  async delete(item: RepositoryItem): Promise<void> {
    const connection = await this.getConnection();
    await connection.delete(
      `${REPOSITORY_ITEMS}/${encodeURIComponent(item.id)}?permanent=false`,
    );
  }

  /** All versions of a versioned file, in the order the server lists them. */
  async getVersions(
    item: RepositoryItem,
    onTruncated?: (reason: string) => void,
  ): Promise<VersionHistoryItem[]> {
    const connection = await this.getConnection();
    return collectPages<VersionHistoryItem>(
      async (url) =>
        (await connection.get<ResourceCollection<VersionHistoryItem>>(url))
          .data,
      buildVersionsUrl(item.id),
      onTruncated,
    );
  }

  /** Details (author, date, size) of one version of a file. */
  async getVersion(id: string, version: string): Promise<VersionHistoryItem> {
    const connection = await this.getConnection();
    const response = await connection.get<VersionHistoryItem>(
      `${buildVersionsUrl(id)}/${encodeURIComponent(version)}`,
      { headers: { Accept: REPOSITORY_FILE_MEDIA_TYPE } },
    );
    return response.data;
  }

  /**
   * The electronic signatures of a file, or of one version of it. Read-only:
   * signing needs the signer's authenticator PIN.
   */
  async getSignatures(
    id: string,
    version?: string,
    onTruncated?: (reason: string) => void,
  ): Promise<Signature[]> {
    const connection = await this.getConnection();
    return collectPages<Signature>(
      async (url) =>
        (await connection.get<ResourceCollection<Signature>>(url)).data,
      buildSignaturesUrl(id, version),
      onTruncated,
    );
  }

  async getVersionContent(id: string, version: string): Promise<Uint8Array> {
    const connection = await this.getConnection();
    const response = await connection.get<ArrayBuffer>(
      `${buildVersionsUrl(id)}/${encodeURIComponent(version)}/content`,
      { responseType: "arraybuffer" },
    );
    return new Uint8Array(response.data);
  }

  /**
   * The signed-in user's effective permissions on an item, such as READ and
   * WRITE, read afresh for the Properties view; undefined when they can't be
   * read. An empty list means the server grants none.
   */
  async getPermissionNames(id: string): Promise<string[] | undefined> {
    try {
      const connection = await this.getConnection();
      const { data } = await connection.get<unknown>(
        `${AUTHORIZATIONS}/${encodeURIComponent(id)}/permissions`,
      );
      return parsePermissionNames(data);
    } catch (error) {
      this.log(
        `Permissions of ${id} are unavailable (${isAxiosError(error) ? `HTTP ${error.response?.status ?? "?"}` : String(error)}).`,
      );
      return undefined;
    }
  }

  /**
   * The versioning privileges of the signed-in user, or undefined when they
   * can't be determined (the endpoint isn't in the public API, so callers
   * must not block on that: the server enforces the privileges anyway).
   */
  async getPrivileges(id: string): Promise<ItemPrivileges | undefined> {
    try {
      const connection = await this.getConnection();
      const { data } = await connection.get<unknown>(
        `${AUTHORIZATIONS}/${encodeURIComponent(id)}/privileges`,
      );
      const privileges = parsePrivileges(data);
      if (!privileges) {
        this.log(
          `Unrecognised privileges response ${JSON.stringify(data).slice(0, 200)}`,
        );
      }
      return privileges;
    } catch (error) {
      this.log(
        `Privileges are unavailable (${isAxiosError(error) ? `HTTP ${error.response?.status ?? "?"}` : String(error)}).`,
      );
      return undefined;
    }
  }

  /**
   * Audit entries matching `filter`, newest first, at most `max`. `total` is
   * the number the server reports, which can be more.
   */
  async getAuditEntries(
    filter: string | undefined,
    max: number,
  ): Promise<{ entries: AuditEntry[]; total?: number }> {
    const connection = await this.getConnection();
    const entries: AuditEntry[] = [];
    const fetched = new Set<string>();
    let total: number | undefined;
    let url: string | undefined = buildAuditEntriesUrl(
      AUDIT_ENTRIES,
      filter,
      Math.min(max, CHILDREN_PAGE_LIMIT),
    );
    while (url && entries.length < max && !fetched.has(url)) {
      fetched.add(url);
      const { data }: { data: ResourceCollection<AuditEntry> } =
        await connection.get<ResourceCollection<AuditEntry>>(url);
      // The audit collection's count is the total, unlike children's.
      total ??= data.count;
      entries.push(...(data.items ?? []));
      url = getLink(data.links, "next")?.href;
    }
    return { entries: entries.slice(0, max), total };
  }

  /** One audit entry with what changed (`auditEntryDetails`). */
  async getAuditEntry(id: string): Promise<AuditEntry> {
    const connection = await this.getConnection();
    const { data } = await connection.get<AuditEntry>(
      `${AUDIT_ENTRIES}/${encodeURIComponent(id)}`,
    );
    return data;
  }

  /** Add the details of the first `max` entries, a few requests at a time. */
  async loadAuditDetails(
    entries: AuditEntry[],
    max: number,
  ): Promise<AuditEntry[]> {
    const limit = createLimiter(PERMISSION_CONCURRENCY);
    return Promise.all(
      entries.map((entry, index) =>
        index < max
          ? limit(() => this.getAuditEntry(entry.id)).then(
              (full) => ({
                ...entry,
                auditEntryDetails: full.auditEntryDetails ?? [],
              }),
              (error) => {
                this.log(
                  `Audit entry ${entry.id} details are unavailable (${isAxiosError(error) ? `HTTP ${error.response?.status ?? "?"}` : String(error)}).`,
                );
                return entry;
              },
            )
          : entry,
      ),
    );
  }

  /** The audited actions, one per action id. */
  async getAuditActions(): Promise<AuditAction[]> {
    const connection = await this.getConnection();
    const actions = await collectPages<AuditAction>(
      async (url) =>
        (await connection.get<ResourceCollection<AuditAction>>(url)).data,
      `${AUDIT_ACTIONS}?start=0&limit=${CHILDREN_PAGE_LIMIT}`,
    );
    const unique = new Map<string, AuditAction>();
    for (const action of actions) {
      if (action.action && !unique.has(action.action)) {
        unique.set(action.action, action);
      }
    }
    return [...unique.values()];
  }

  /** The signature reasons the administrator configured. */
  async getSignatureReasons(): Promise<string[]> {
    return this.getStringList(SIGNATURE_REASONS);
  }

  /** The signatory roles the administrator configured. */
  async getSignatureRoles(): Promise<string[]> {
    return this.getStringList(SIGNATURE_ROLES);
  }

  /**
   * Make a new signature key for the signed-in user and return its QR code,
   * a base64 PNG, for an authenticator app to scan. This replaces the key
   * of an app linked before. The image holds the user's one-time password
   * secret: never log it or keep it.
   */
  async generateSignatureKey(): Promise<string> {
    const connection = await this.getConnection();
    try {
      const { data } = await connection.post<unknown>(
        SIGNATURE_KEYS,
        undefined,
        {
          responseType: "text",
          headers: { Accept: "text/plain, application/json, */*" },
        },
      );
      return parseQrImage(data);
    } catch (error) {
      // As text, an error body isn't parsed; parse it for errorMessage.
      if (isAxiosError(error) && typeof error.response?.data === "string") {
        try {
          error.response.data = JSON.parse(error.response.data);
        } catch {
          error.response.data = undefined;
        }
      }
      throw error;
    }
  }

  private async getStringList(url: string): Promise<string[]> {
    const connection = await this.getConnection();
    const { data } = await connection.get<unknown>(url, {
      headers: { Accept: "application/json" },
    });
    return parseStringList(data);
  }

  /**
   * Sign files and wait for the server. The request carries the signer's
   * PIN: never log it.
   */
  runSignAction(
    request: SignRequest,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    return this.runBatchAction(
      REPOSITORY_ITEMS_BATCH,
      SIGN_ACTION,
      request,
      isCancelled,
    );
  }

  /** Turn versioning on or off for one file, and wait for the server. */
  runVersioningAction(
    action: VersioningAction,
    item: RepositoryItem,
    comment: string,
    version: string | undefined,
    isCancelled: () => boolean,
  ): Promise<ActionStatus> {
    const body =
      action === "ENABLE_VERSIONING"
        ? {
            comment,
            fileSpecifications: [
              {
                path: item.path,
                ...(version ? { fileVersion: version.toUpperCase() } : {}),
              },
            ],
          }
        : { comment, paths: [item.path] };
    return this.runBatchAction(
      REPOSITORY_ITEMS_BATCH,
      action,
      body,
      isCancelled,
    );
  }
}
