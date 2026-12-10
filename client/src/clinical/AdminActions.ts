// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Create and change the roles and groups of a context. The server enforces
// who may do this (the Manage Roles privilege); the commands only stop early
// when the privilege is known to be missing, and ask before anything that
// takes access away.
import { LogOutputChannel, QuickPickItem, l10n, window } from "vscode";

import type { AdminDataProvider, AdminNode } from "./AdminDataProvider";
import type { RepositoryModel } from "./RepositoryModel";
import { Principal, principalLabel } from "./access";
import { Messages, errorMessage, toInputValidator } from "./messages";
import { MANAGER_TEMPLATE, Privilege, diffPrivileges } from "./roles";
import type { RepositoryItem } from "./types";
import { validateFolderName } from "./utils";

interface PrivilegePick extends QuickPickItem {
  privilege: Privilege;
}

interface PrincipalPick extends QuickPickItem {
  principal: Principal;
}

const toPick = (principal: Principal): PrincipalPick => ({
  label: principalLabel(principal),
  description: principal.typeId === "group" ? l10n.t("Group") : undefined,
  principal,
});

type RoleNode = Extract<AdminNode, { kind: "role" }>;
type GroupNode = Extract<AdminNode, { kind: "group" }>;

export class AdminActions {
  constructor(
    private readonly model: RepositoryModel,
    private readonly output: LogOutputChannel,
    private readonly view: AdminDataProvider,
  ) {}

  // --- roles ---

  /** Create a role in the context the view shows. */
  async newRole(
    node: Extract<AdminNode, { kind: "rolesFolder" }>,
  ): Promise<void> {
    const context = node.context;
    if (!(await this.mayManageRoles(context))) {
      return;
    }
    const name = await window.showInputBox({
      title: Messages.NewRoleTitle,
      prompt: Messages.NewRoleNamePrompt,
      ignoreFocusOut: true,
      validateInput: toInputValidator(validateFolderName),
    });
    if (!name) {
      return;
    }
    const description = await window.showInputBox({
      title: Messages.NewRoleTitle,
      prompt: Messages.NewRoleDescriptionPrompt,
      ignoreFocusOut: true,
    });
    if (description === undefined) {
      return;
    }
    try {
      const all = await this.model.getAllPrivileges();
      const template = await window.showQuickPick(
        [Messages.NewRoleTemplateAll, Messages.NewRoleTemplateChoose],
        {
          title: Messages.NewRoleTitle,
          placeHolder: Messages.NewRoleTemplatePrompt,
          ignoreFocusOut: true,
        },
      );
      if (!template) {
        return;
      }
      let chosen: string[] = all.map((privilege) => privilege.id);
      if (template === Messages.NewRoleTemplateChoose) {
        const picked = await this.pickPrivileges(all, [], name);
        if (!picked) {
          return;
        }
        chosen = picked;
      }
      const role = await this.model.createRole(
        context.id,
        name,
        description || undefined,
      );
      if (chosen.length > 0) {
        await this.model.updateRolePrivileges(role.id, chosen, []);
      }
      this.done(l10n.t(Messages.RoleCreated, { name, context: context.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.RoleCreateError, {
          name,
          message: errorMessage(error),
        }),
      );
    }
  }

  /**
   * Give a new context its first role: a Manager with every privilege, with
   * the signed-in user as its member. A new context has no roles, so nobody
   * holds any privilege in it until one exists.
   */
  async setUpManager(context: RepositoryItem): Promise<void> {
    try {
      const all = await this.model.getAllPrivileges();
      const role = await this.model.createRole(
        context.id,
        MANAGER_TEMPLATE.name,
        MANAGER_TEMPLATE.description,
      );
      await this.model.updateRolePrivileges(
        role.id,
        all.map((privilege) => privilege.id),
        [],
      );
      let added = "";
      try {
        const me = await this.model.getCurrentUserId();
        if (me) {
          await this.model.updateRoleMembers(
            role.id,
            [{ id: me, typeId: "user" }],
            [],
          );
          added = Messages.SetUpRoleAddedYou;
        }
      } catch (error) {
        const message = l10n.t(Messages.SetUpRoleNotAdded, {
          name: role.name,
          message: errorMessage(error),
        });
        this.output.warn(message);
        window.showWarningMessage(message);
        this.view.refresh();
        return;
      }
      this.done(
        l10n.t(Messages.SetUpRoleDone, {
          name: role.name,
          context: context.name,
          added,
        }),
      );
    } catch (error) {
      this.fail(
        l10n.t(Messages.SetUpRoleError, {
          context: context.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  /** Change which privileges a role has. */
  async editPrivileges(node: RoleNode): Promise<void> {
    if (!(await this.mayManageRoles(node.context))) {
      return;
    }
    const { role } = node;
    try {
      const [all, current] = await Promise.all([
        this.model.getAllPrivileges(),
        this.model.getRolePrivileges(role.id),
      ]);
      const currentIds = current.map((privilege) => privilege.id);
      const wanted = await this.pickPrivileges(all, currentIds, role.name);
      if (!wanted) {
        return;
      }
      const { add, remove } = diffPrivileges(currentIds, wanted);
      if (add.length === 0 && remove.length === 0) {
        window.showInformationMessage(Messages.RolePrivilegesNothing);
        return;
      }
      await this.model.updateRolePrivileges(role.id, add, remove);
      this.done(l10n.t(Messages.RolePrivilegesChanged, { name: role.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.RolePrivilegesError, {
          name: role.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  private async pickPrivileges(
    all: Privilege[],
    currentIds: string[],
    roleName: string,
  ): Promise<string[] | undefined> {
    const picks: PrivilegePick[] = all.map((privilege) => ({
      label: privilege.name,
      detail: privilege.description,
      picked: currentIds.includes(privilege.id),
      privilege,
    }));
    const chosen = await window.showQuickPick(picks, {
      title: Messages.NewRoleTitle,
      placeHolder: l10n.t(Messages.RolePickPrivileges, { name: roleName }),
      canPickMany: true,
      ignoreFocusOut: true,
    });
    return chosen?.map((pick) => pick.privilege.id);
  }

  async deleteRole(node: RoleNode): Promise<void> {
    if (!(await this.mayManageRoles(node.context))) {
      return;
    }
    const { role } = node;
    const answer = await window.showWarningMessage(
      l10n.t(Messages.RoleDeleteConfirm, { name: role.name }),
      { modal: true, detail: Messages.RoleDeleteDetail },
      Messages.RoleDeleteAction,
    );
    if (answer !== Messages.RoleDeleteAction) {
      return;
    }
    try {
      await this.model.deleteRole(role.id);
      this.done(l10n.t(Messages.RoleDeleted, { name: role.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.RoleDeleteError, {
          name: role.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  // --- groups ---

  async newGroup(
    node: Extract<AdminNode, { kind: "groupsFolder" }>,
  ): Promise<void> {
    const context = node.context;
    if (!(await this.mayManageRoles(context))) {
      return;
    }
    const name = await window.showInputBox({
      title: Messages.NewGroupTitle,
      prompt: Messages.NewGroupNamePrompt,
      ignoreFocusOut: true,
      validateInput: toInputValidator(validateFolderName),
    });
    if (!name) {
      return;
    }
    try {
      await this.model.createGroup(context.id, name);
      this.done(l10n.t(Messages.GroupCreated, { name, context: context.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.GroupCreateError, {
          name,
          message: errorMessage(error),
        }),
      );
    }
  }

  async deleteGroup(node: GroupNode): Promise<void> {
    if (!(await this.mayManageRoles(node.context))) {
      return;
    }
    const { group } = node;
    const answer = await window.showWarningMessage(
      l10n.t(Messages.GroupDeleteConfirm, { name: group.name }),
      { modal: true, detail: Messages.GroupDeleteDetail },
      Messages.RoleDeleteAction,
    );
    if (answer !== Messages.RoleDeleteAction) {
      return;
    }
    try {
      await this.model.deleteGroup(group.id);
      this.done(l10n.t(Messages.GroupDeleted, { name: group.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.GroupDeleteError, {
          name: group.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  // --- members of roles and groups ---

  /** Add members to a role (those of the context) or to a group. */
  async addMembers(node: RoleNode | GroupNode): Promise<void> {
    const isRole = node.kind === "role";
    const target = isRole ? node.role : node.group;
    try {
      const search = await window.showInputBox({
        title: Messages.ManageMembersTitle,
        prompt: Messages.MembersSearchPrompt,
        ignoreFocusOut: true,
      });
      if (search === undefined) {
        return;
      }
      const candidates = isRole
        ? await this.model.getRoleMemberCandidates(target.id, search)
        : await this.model.getGroupMemberCandidates(target.id, search);
      if (candidates.length === 0) {
        window.showInformationMessage(
          isRole ? Messages.AdminNeedsMembers : Messages.MembersNoCandidates,
        );
        return;
      }
      const picks = await window.showQuickPick(candidates.map(toPick), {
        title: Messages.ManageMembersTitle,
        placeHolder: l10n.t(Messages.AdminMembersPick, { name: target.name }),
        canPickMany: true,
        ignoreFocusOut: true,
      });
      if (!picks || picks.length === 0) {
        return;
      }
      const add = picks.map((pick) => pick.principal);
      if (isRole) {
        await this.model.updateRoleMembers(target.id, add, []);
      } else {
        await this.model.updateGroupMembers(target.id, add, []);
      }
      this.done(l10n.t(Messages.AdminMembersChanged, { name: target.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.AdminMembersError, {
          name: target.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  /** Take a member out of a role or a group. */
  async removeMember(
    node: Extract<AdminNode, { kind: "roleMember" | "groupMember" }>,
  ): Promise<void> {
    const target = node.kind === "roleMember" ? node.role : node.group;
    const answer = await window.showWarningMessage(
      l10n.t(Messages.AdminMembersRemoveConfirm, {
        member: principalLabel(node.member),
        name: target.name,
      }),
      { modal: true },
      Messages.MembersApply,
    );
    if (answer !== Messages.MembersApply) {
      return;
    }
    try {
      if (node.kind === "roleMember") {
        await this.model.updateRoleMembers(target.id, [], [node.member]);
      } else {
        await this.model.updateGroupMembers(target.id, [], [node.member]);
      }
      this.done(l10n.t(Messages.AdminMembersChanged, { name: target.name }));
    } catch (error) {
      this.fail(
        l10n.t(Messages.AdminMembersError, {
          name: target.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  // --- helpers ---

  /** False, with a message, when the user is known not to manage roles. */
  private async mayManageRoles(context: RepositoryItem): Promise<boolean> {
    const privileges = await this.model.getPrivileges(context.id);
    // An administrator needs no role on a top-level context: the server
    // allows it in administrator mode.
    if (
      privileges &&
      !privileges.manageRoles &&
      !(await this.model.canUseAdminMode(context))
    ) {
      window.showWarningMessage(Messages.AdminPrivilegeMissing);
      return false;
    }
    return true;
  }

  private done(message: string): void {
    this.output.info(message);
    window.showInformationMessage(message);
    this.view.refresh();
  }

  private fail(message: string): void {
    this.output.error(message);
    window.showErrorMessage(message);
    this.view.refresh();
  }
}
