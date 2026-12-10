// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Who has access to a context: its members, the permissions on it and its
// owner. Each change is shown, with what it does, before it is applied: a
// wrong change can lock people out. The server enforces who may change what;
// the commands only stop early when a privilege is known to be missing.
import { LogOutputChannel, QuickPickItem, l10n, window } from "vscode";

import type { RepositoryModel } from "./RepositoryModel";
import {
  AclEntry,
  PERMISSION_NAMES,
  PERMISSION_VALUES,
  PermissionValue,
  Permissions,
  Principal,
  diffPermissions,
  isSpecialPrincipal,
  parentContextName,
  principalLabel,
  withoutMembers,
} from "./access";
import { Messages, PropertyLabelText, errorMessage } from "./messages";
import { formatAclEntry } from "./properties";
import type { RepositoryItem } from "./types";

interface PrincipalPick extends QuickPickItem {
  principal: Principal;
}

interface EntryPick extends QuickPickItem {
  entry?: AclEntry;
}

const VALUE_LABELS: Record<PermissionValue, string> = {
  ALLOW: Messages.PermissionsAllow,
  UNSET: Messages.PermissionsUnset,
  DENY: Messages.PermissionsDeny,
};

const toPick = (principal: Principal): PrincipalPick => ({
  label: principalLabel(principal),
  description: principal.typeId === "group" ? l10n.t("Group") : undefined,
  principal,
});

export class AccessActions {
  constructor(
    private readonly model: RepositoryModel,
    private readonly output: LogOutputChannel,
    /** Show the changed item's properties again. */
    private readonly refresh: () => void,
  ) {}

  // --- members ---

  /** Add or remove members of a context. */
  async manageMembers(item: RepositoryItem): Promise<void> {
    // The server enforces the privilege. Only stop early when it is known to
    // be missing.
    // An administrator needs no role on a top-level context: the server
    // allows it in administrator mode.
    const privileges = await this.model.getPrivileges(item.id);
    if (
      privileges &&
      !privileges.manageMembership &&
      !(await this.model.canUseAdminMode(item))
    ) {
      window.showWarningMessage(Messages.MembersPrivilegeMissing);
      return;
    }
    const action = await window.showQuickPick(
      [Messages.MembersAddAction, Messages.MembersRemoveAction],
      {
        title: Messages.ManageMembersTitle,
        placeHolder: l10n.t(Messages.MembersActionPrompt, { name: item.name }),
        ignoreFocusOut: true,
      },
    );
    if (!action) {
      return;
    }
    try {
      const members = await this.model.getMembers(item.id);
      if (action === Messages.MembersAddAction) {
        const chosen = await this.pickToAdd(item, members);
        if (chosen.length > 0) {
          await this.applyMembers(item, chosen, []);
        }
      } else {
        const chosen = await this.pickToRemove(item, members);
        if (chosen.length > 0) {
          await this.applyMembers(item, [], chosen);
        }
      }
    } catch (error) {
      this.fail(
        l10n.t(Messages.MembersError, {
          name: item.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  private async pickToAdd(
    item: RepositoryItem,
    members: Principal[],
  ): Promise<Principal[]> {
    const search = await window.showInputBox({
      title: Messages.ManageMembersTitle,
      prompt: Messages.MembersSearchPrompt,
      ignoreFocusOut: true,
    });
    if (search === undefined) {
      return [];
    }
    const candidates = withoutMembers(
      await this.model.getMemberCandidates(item.id, search),
      members,
    );
    if (candidates.length === 0) {
      // A context inside another can only take that context's members, so an
      // empty list there usually means "add them to the context above first".
      const parent = parentContextName(item.path);
      window.showInformationMessage(
        parent
          ? l10n.t(Messages.MembersOnlyFromParent, { parent, name: item.name })
          : Messages.MembersNoCandidates,
      );
      return [];
    }
    return this.pickMany(
      candidates,
      l10n.t(Messages.MembersPickToAdd, { name: item.name }),
    );
  }

  private async pickToRemove(
    item: RepositoryItem,
    members: Principal[],
  ): Promise<Principal[]> {
    if (members.length === 0) {
      window.showInformationMessage(
        l10n.t(Messages.MembersNone, { name: item.name }),
      );
      return [];
    }
    return this.pickMany(
      members,
      l10n.t(Messages.MembersPickToRemove, { name: item.name }),
    );
  }

  private async pickMany(
    principals: Principal[],
    placeHolder: string,
  ): Promise<Principal[]> {
    const picks = await window.showQuickPick(principals.map(toPick), {
      title: Messages.ManageMembersTitle,
      placeHolder,
      canPickMany: true,
      ignoreFocusOut: true,
    });
    return (picks ?? []).map((pick) => pick.principal);
  }

  private async applyMembers(
    item: RepositoryItem,
    add: Principal[],
    remove: Principal[],
  ): Promise<void> {
    const adding = add.length > 0;
    const chosen = adding ? add : remove;
    const answer = await window.showWarningMessage(
      l10n.t(
        adding ? Messages.MembersConfirmAdd : Messages.MembersConfirmRemove,
        { count: chosen.length, name: item.name },
      ),
      {
        modal: true,
        detail: [
          chosen.map(principalLabel).join("\n"),
          ...(adding ? [] : ["", Messages.MembersConfirmRemoveDetail]),
        ].join("\n"),
      },
      Messages.MembersApply,
    );
    if (answer !== Messages.MembersApply) {
      return;
    }
    await this.model.updateMembers(item.id, add, remove);
    this.output.info(l10n.t(Messages.MembersUpdated, { name: item.name }));
    window.showInformationMessage(
      l10n.t(Messages.MembersUpdated, { name: item.name }),
    );
    this.refresh();
  }

  // --- permissions ---

  /** Change who may read, write, delete and administer a context. */
  async editPermissions(item: RepositoryItem): Promise<void> {
    try {
      const acl = await this.model.getAcl(item.id);
      if (!acl) {
        this.fail(l10n.t(Messages.PermissionsUnavailable, { name: item.name }));
        return;
      }
      const picks: EntryPick[] = [
        ...acl.entries.map((entry) => ({
          label: formatAclEntry(entry, PropertyLabelText),
          entry,
        })),
        { label: Messages.PermissionsAddEntry },
      ];
      const entryPick = await window.showQuickPick(picks, {
        title: Messages.EditPermissionsTitle,
        placeHolder: l10n.t(Messages.PermissionsPickEntry, { name: item.name }),
        ignoreFocusOut: true,
      });
      if (!entryPick) {
        return;
      }
      if (entryPick.entry) {
        await this.changeEntry(item, entryPick.entry);
      } else {
        await this.addEntry(item, acl.entries);
      }
    } catch (error) {
      this.fail(
        l10n.t(Messages.PermissionsError, {
          name: item.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  private async changeEntry(
    item: RepositoryItem,
    entry: AclEntry,
  ): Promise<void> {
    // The owner and the members stand for themselves: they can be changed
    // but not removed.
    let remove = false;
    if (!isSpecialPrincipal(entry.principal)) {
      const choice = await window.showQuickPick(
        [Messages.PermissionsChange, Messages.PermissionsRemove],
        {
          title: Messages.EditPermissionsTitle,
          placeHolder: principalLabel(entry.principal),
          ignoreFocusOut: true,
        },
      );
      if (!choice) {
        return;
      }
      remove = choice === Messages.PermissionsRemove;
    }
    if (remove) {
      await this.applyPermissions(item, entry.principal, entry.permissions, {
        removals: [entry.principal],
      });
      return;
    }
    const edited = await this.pickPermissions(entry);
    if (!edited) {
      return;
    }
    await this.applyPermissions(item, entry.principal, entry.permissions, {
      updates: [{ principal: entry.principal, permissions: edited }],
    });
  }

  private async addEntry(
    item: RepositoryItem,
    existing: AclEntry[],
  ): Promise<void> {
    const search = await window.showInputBox({
      title: Messages.EditPermissionsTitle,
      prompt: Messages.MembersSearchPrompt,
      ignoreFocusOut: true,
    });
    if (search === undefined) {
      return;
    }
    // Only members of the context can be given permissions on it.
    const candidates = (
      await this.model.getMemberCandidates(item.id, search)
    ).filter(
      (candidate) =>
        !existing.some((entry) => entry.principal.id === candidate.id),
    );
    if (candidates.length === 0) {
      window.showInformationMessage(Messages.AdminNeedsMembers);
      return;
    }
    const pick = await window.showQuickPick(candidates.map(toPick), {
      title: Messages.EditPermissionsTitle,
      placeHolder: l10n.t(Messages.PermissionsPickEntry, { name: item.name }),
      ignoreFocusOut: true,
    });
    if (!pick) {
      return;
    }
    const none: Permissions = {
      read: "UNSET",
      write: "UNSET",
      delete: "UNSET",
      admin: "UNSET",
    };
    const entry: AclEntry = { principal: pick.principal, permissions: none };
    const edited = await this.pickPermissions(entry);
    if (!edited) {
      return;
    }
    await this.applyPermissions(item, pick.principal, none, {
      additions: [{ principal: pick.principal, permissions: edited }],
    });
  }

  /** Ask for each of the four permissions in turn; undefined when cancelled. */
  private async pickPermissions(
    entry: AclEntry,
  ): Promise<Permissions | undefined> {
    const edited: Permissions = { ...entry.permissions };
    for (const name of PERMISSION_NAMES) {
      const current = entry.permissions[name];
      const picks = PERMISSION_VALUES.map((value) => ({
        label:
          value === current
            ? `${VALUE_LABELS[value]} (${Messages.PermissionsCurrent})`
            : VALUE_LABELS[value],
        value,
      }));
      const pick = await window.showQuickPick(picks, {
        title: Messages.EditPermissionsTitle,
        placeHolder: l10n.t(Messages.PermissionsPickValue, {
          permission: PropertyLabelText.permissionNames[name],
          who: principalLabel(entry.principal),
        }),
        ignoreFocusOut: true,
      });
      if (!pick) {
        return undefined;
      }
      edited[name] = pick.value;
    }
    return edited;
  }

  /** Show what changes, ask, and apply one change to the permissions. */
  private async applyPermissions(
    item: RepositoryItem,
    principal: Principal,
    before: Permissions,
    changes: {
      additions?: AclEntry[];
      updates?: AclEntry[];
      removals?: Principal[];
    },
  ): Promise<void> {
    const who = principalLabel(principal);
    const after = (changes.additions ?? changes.updates)?.[0]?.permissions;
    const lines = after
      ? diffPermissions(before, after).map((change) =>
          l10n.t(Messages.PermissionsConfirmChange, {
            permission: PropertyLabelText.permissionNames[change.permission],
            from: VALUE_LABELS[change.from],
            to: VALUE_LABELS[change.to],
          }),
        )
      : [l10n.t(Messages.PermissionsConfirmRemove, { who })];
    if (lines.length === 0) {
      window.showInformationMessage(Messages.PermissionsNothingChanged);
      return;
    }
    const answer = await window.showWarningMessage(
      l10n.t(Messages.PermissionsConfirm, { name: item.name }),
      {
        modal: true,
        detail: [who, ...lines, "", Messages.PermissionsConfirmNote].join("\n"),
      },
      Messages.MembersApply,
    );
    if (answer !== Messages.MembersApply) {
      return;
    }
    await this.model.updatePermissions(item.id, changes);
    this.output.info(l10n.t(Messages.PermissionsUpdated, { name: item.name }));
    window.showInformationMessage(
      l10n.t(Messages.PermissionsUpdated, { name: item.name }),
    );
    this.refresh();
  }

  // --- owner ---

  /** Make another user the owner of an item. */
  async changeOwner(item: RepositoryItem): Promise<void> {
    try {
      // The owner must be a member of the context: the server answers any
      // other choice with an error (500) that says so only in its details.
      const candidates = (await this.model.getMembers(item.id)).filter(
        (member) => member.typeId === "user" && member.id !== item.owner,
      );
      if (candidates.length === 0) {
        window.showInformationMessage(Messages.ChangeOwnerNoMembers);
        return;
      }
      const pick = await window.showQuickPick(candidates.map(toPick), {
        title: Messages.ChangeOwnerTitle,
        placeHolder: l10n.t(Messages.ChangeOwnerPick, { name: item.name }),
        ignoreFocusOut: true,
      });
      if (!pick) {
        return;
      }
      const owner = principalLabel(pick.principal);
      const answer = await window.showWarningMessage(
        l10n.t(Messages.ChangeOwnerConfirm, { owner, name: item.name }),
        {
          modal: true,
          detail: l10n.t(Messages.ChangeOwnerDetail, {
            current: item.ownerDisplayName ?? item.owner ?? "?",
          }),
        },
        Messages.MembersApply,
      );
      if (answer !== Messages.MembersApply) {
        return;
      }
      await this.model.setOwner(item.id, pick.principal.id);
      const message = l10n.t(Messages.ChangeOwnerUpdated, {
        owner,
        name: item.name,
      });
      this.output.info(message);
      window.showInformationMessage(message);
      this.refresh();
    } catch (error) {
      this.fail(
        l10n.t(Messages.ChangeOwnerError, {
          name: item.name,
          message: errorMessage(error),
        }),
      );
    }
  }

  private fail(message: string): void {
    this.output.error(message);
    window.showErrorMessage(message);
  }
}
