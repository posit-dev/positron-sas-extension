// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The Clinical Administration view: the roles and groups of the context
// selected in the Clinical Repository, with the privileges and members of
// each role and the members of each group.
import {
  Disposable,
  EventEmitter,
  ThemeIcon,
  TreeDataProvider,
  TreeItem,
  TreeItemCollapsibleState,
  TreeView,
  l10n,
  window,
} from "vscode";

import type { RepositoryModel } from "./RepositoryModel";
import { Principal, principalLabel } from "./access";
import { ADMIN_VIEW_ID } from "./const";
import { Messages, errorMessage } from "./messages";
import type { Group, Role } from "./roles";
import type { RepositoryItem } from "./types";

/** What a row of the view stands for. */
export type AdminNode =
  | { kind: "rolesFolder"; context: RepositoryItem }
  | { kind: "groupsFolder"; context: RepositoryItem }
  | { kind: "role"; role: Role; context: RepositoryItem }
  | { kind: "privileges"; role: Role }
  | { kind: "roleMembers"; role: Role }
  | { kind: "privilege"; id: string; name: string; description?: string }
  | { kind: "roleMember"; role: Role; member: Principal }
  | { kind: "group"; group: Group; context: RepositoryItem }
  | { kind: "groupMember"; group: Group; member: Principal };

const isNode = <K extends AdminNode["kind"]>(
  node: AdminNode,
  kind: K,
): node is Extract<AdminNode, { kind: K }> => node.kind === kind;

/** The node as the kind a command expects, or an error if it is another. */
export function asNode<K extends AdminNode["kind"]>(
  node: AdminNode,
  kind: K,
): Extract<AdminNode, { kind: K }> {
  if (!isNode(node, kind)) {
    throw new Error(`Expected a ${kind} row, got ${node.kind}.`);
  }
  return node;
}

export class AdminDataProvider
  implements TreeDataProvider<AdminNode>, Disposable
{
  private readonly _onDidChangeTreeData = new EventEmitter<
    AdminNode | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  readonly treeView: TreeView<AdminNode>;
  private context: RepositoryItem | undefined;

  constructor(
    private readonly model: RepositoryModel,
    private readonly log: (message: string) => void = () => {},
  ) {
    this.treeView = window.createTreeView(ADMIN_VIEW_ID, {
      treeDataProvider: this,
    });
    this.show(undefined);
  }

  /** The context whose roles and groups the view lists, if any. */
  get current(): RepositoryItem | undefined {
    return this.context;
  }

  /** List the roles and groups of a context; undefined empties the view. */
  show(context: RepositoryItem | undefined): void {
    this.context = context;
    this.treeView.description = context?.name;
    this.treeView.message = context ? undefined : Messages.AdminNoContext;
    this._onDidChangeTreeData.fire(undefined);
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(node: AdminNode): TreeItem {
    switch (node.kind) {
      case "rolesFolder":
        return {
          label: Messages.AdminRoles,
          iconPath: new ThemeIcon("key"),
          collapsibleState: TreeItemCollapsibleState.Expanded,
          contextValue: ";adminRolesFolder;",
        };
      case "groupsFolder":
        return {
          label: Messages.AdminGroups,
          iconPath: new ThemeIcon("organization"),
          collapsibleState: TreeItemCollapsibleState.Expanded,
          contextValue: ";adminGroupsFolder;",
        };
      case "role":
        return {
          label: node.role.name,
          description: node.role.inherited
            ? Messages.AdminInherited
            : undefined,
          tooltip: node.role.description,
          iconPath: new ThemeIcon("shield"),
          collapsibleState: TreeItemCollapsibleState.Collapsed,
          // A role from a context above is changed in that context.
          contextValue: node.role.inherited
            ? ";adminRole;"
            : ";adminRole;adminRoleEditable;",
        };
      case "privileges":
        return {
          label: Messages.AdminPrivileges,
          iconPath: new ThemeIcon("lock"),
          collapsibleState: TreeItemCollapsibleState.Collapsed,
        };
      case "roleMembers":
        return {
          label: Messages.AdminMembers,
          iconPath: new ThemeIcon("account"),
          collapsibleState: TreeItemCollapsibleState.Collapsed,
          contextValue: node.role.inherited ? "" : ";adminRoleMembers;",
        };
      case "privilege":
        return {
          label: node.name,
          tooltip: node.description,
          iconPath: new ThemeIcon("check"),
          collapsibleState: TreeItemCollapsibleState.None,
        };
      case "roleMember":
        return {
          label: principalLabel(node.member),
          iconPath: new ThemeIcon(
            node.member.typeId === "group" ? "organization" : "person",
          ),
          collapsibleState: TreeItemCollapsibleState.None,
          contextValue: node.role.inherited ? "" : ";adminRoleMember;",
        };
      case "group":
        return {
          label: node.group.name,
          tooltip: node.group.description,
          iconPath: new ThemeIcon("organization"),
          collapsibleState: TreeItemCollapsibleState.Collapsed,
          contextValue: ";adminGroup;",
        };
      case "groupMember":
        return {
          label: principalLabel(node.member),
          iconPath: new ThemeIcon(
            node.member.typeId === "group" ? "organization" : "person",
          ),
          collapsibleState: TreeItemCollapsibleState.None,
          contextValue: ";adminGroupMember;",
        };
    }
  }

  async getChildren(node?: AdminNode): Promise<AdminNode[]> {
    const context = this.context;
    if (!node) {
      return context
        ? [
            { kind: "rolesFolder", context },
            { kind: "groupsFolder", context },
          ]
        : [];
    }
    try {
      switch (node.kind) {
        case "rolesFolder":
          return (await this.model.getRoles(node.context.id)).map((role) => ({
            kind: "role",
            role,
            context: node.context,
          }));
        case "groupsFolder":
          return (await this.model.getGroups(node.context.id)).map((group) => ({
            kind: "group",
            group,
            context: node.context,
          }));
        case "role":
          return [
            { kind: "privileges", role: node.role },
            { kind: "roleMembers", role: node.role },
          ];
        case "privileges":
          return (await this.model.getRolePrivileges(node.role.id)).map(
            (privilege) => ({
              kind: "privilege",
              id: privilege.id,
              name: privilege.name,
              description: privilege.description,
            }),
          );
        case "roleMembers":
          return (await this.model.getRoleMembers(node.role.id)).map(
            (member) => ({ kind: "roleMember", role: node.role, member }),
          );
        case "group":
          return (await this.model.getGroupMembers(node.group.id)).map(
            (member) => ({ kind: "groupMember", group: node.group, member }),
          );
        default:
          return [];
      }
    } catch (error) {
      const message = l10n.t(Messages.AdminLoadError, {
        message: errorMessage(error),
      });
      this.log(message);
      this.treeView.message = message;
      return [];
    }
  }

  dispose(): void {
    this.treeView.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
