// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Create, open, close and delete contexts (organizations, business units,
// projects, studies, ...). Creating at the top level and renaming or deleting
// a top-level context are for administrators; the rest follows the user's
// privileges, which the server enforces. The commands only stop early when a
// privilege is known to be missing.
import { LogOutputChannel, QuickPickItem, l10n, window } from "vscode";

import type { RepositoryModel } from "./RepositoryModel";
import { BatchMessages, performBatchAction } from "./batchAction";
import type { ContextState } from "./contexts";
import { isClosed } from "./contexts";
import { Messages, errorMessage, toInputValidator } from "./messages";
import type { ObjectType, RepositoryItem } from "./types";
import {
  isTopLevelContext,
  validateComment,
  validateFolderName,
} from "./utils";

interface TypePick extends QuickPickItem {
  type: ObjectType;
}

const STATE_MESSAGES: Record<ContextState, BatchMessages> = {
  CLOSED: {
    progress: Messages.CloseContextMessage,
    success: Messages.CloseContextSuccess,
    warn: Messages.CloseContextWarning,
    error: Messages.CloseContextError,
  },
  ACTIVE: {
    progress: Messages.ReopenContextMessage,
    success: Messages.ReopenContextSuccess,
    warn: Messages.ReopenContextWarning,
    error: Messages.ReopenContextError,
  },
};

export class ContextActions {
  constructor(
    private readonly model: RepositoryModel,
    private readonly output: LogOutputChannel,
    private readonly refresh: () => void,
    /** Called after a context was deleted, to close what showed it. */
    private readonly onDeleted: (item: RepositoryItem) => Promise<void>,
    /** Called when the user asks, after creating a context, for its first role. */
    private readonly onSetUpRole: (item: RepositoryItem) => Promise<void>,
  ) {}

  /**
   * Create a context inside `parent`, or at the top level (an organization
   * or a business unit) when `parent` is undefined.
   */
  async newContext(parent?: RepositoryItem): Promise<void> {
    const location = parent?.path ?? "/";
    let types: ObjectType[];
    try {
      types = await this.model.getContextTypes(parent);
    } catch (error) {
      this.fail(
        l10n.t(Messages.ContextCreationError, {
          type: "",
          name: "",
          location,
          message: errorMessage(error),
        }),
      );
      return;
    }
    if (types.length === 0) {
      window.showInformationMessage(
        l10n.t(Messages.NewContextNothing, { location }),
      );
      return;
    }
    const type = await this.pickType(types);
    if (!type) {
      return;
    }
    const name = await window.showInputBox({
      prompt: l10n.t(Messages.NewContextNamePrompt, { type: type.name }),
      title: Messages.NewContextTitle,
      ignoreFocusOut: true,
      validateInput: toInputValidator(validateFolderName),
    });
    if (!name) {
      return;
    }
    try {
      const created = await this.model.createContext(parent, name, type.id);
      const message = l10n.t(Messages.ContextCreationSuccess, {
        type: type.name,
        name,
        location,
      });
      this.output.info(message);
      this.refresh();
      // A new context has no roles, so offer the first one at once.
      const choice = await window.showInformationMessage(
        message,
        Messages.SetUpRoleAction,
      );
      if (choice === Messages.SetUpRoleAction) {
        await this.onSetUpRole(created);
      }
    } catch (error) {
      this.fail(
        l10n.t(Messages.ContextCreationError, {
          type: type.name,
          name,
          location,
          message: errorMessage(error),
        }),
      );
    }
  }

  private async pickType(types: ObjectType[]): Promise<ObjectType | undefined> {
    if (types.length === 1) {
      return types[0];
    }
    const picks: TypePick[] = types.map((type) => ({
      label: type.name,
      type,
    }));
    const pick = await window.showQuickPick(picks, {
      title: Messages.NewContextTitle,
      placeHolder: Messages.NewContextTypePrompt,
      ignoreFocusOut: true,
    });
    return pick?.type;
  }

  /** Close or reopen the selected contexts. */
  async setState(items: RepositoryItem[], state: ContextState): Promise<void> {
    const contexts = items.filter(
      (item) =>
        item.primaryType === "CONTEXT" &&
        isClosed(item) !== (state === "CLOSED"),
    );
    if (contexts.length === 0) {
      return;
    }
    // The server enforces the privilege. Only stop early when it is known to
    // be missing; the privileges of the first context stand for the rest.
    const privileges = await this.model.getPrivileges(contexts[0].id);
    if (privileges && !privileges.manageState) {
      window.showWarningMessage(Messages.ContextStatePrivilegeMissing);
      return;
    }
    const comment = await window.showInputBox({
      prompt: Messages.CommentPrompt,
      title: Messages.ContextStateTitle,
      ignoreFocusOut: true,
      validateInput: toInputValidator(validateComment),
    });
    if (comment === undefined) {
      return;
    }
    let includeChildren = false;
    if (state === "ACTIVE") {
      const choice = await window.showQuickPick(
        [Messages.ReopenWithChildren, Messages.ReopenThisOnly],
        {
          title: Messages.ContextStateTitle,
          placeHolder: Messages.ReopenChildrenPrompt,
          ignoreFocusOut: true,
        },
      );
      if (!choice) {
        return;
      }
      includeChildren = choice === Messages.ReopenWithChildren;
    }
    await performBatchAction(
      (isCancelled) =>
        this.model.runStateAction(
          contexts,
          state,
          comment,
          includeChildren,
          isCancelled,
        ),
      STATE_MESSAGES[state],
      this.output,
      () => this.refresh(),
    );
  }

  /**
   * Delete a context for good, after two confirmations: a warning that says
   * what is lost, and typing the context's name.
   */
  async deleteContext(item: RepositoryItem): Promise<void> {
    const type = await this.model.getObjectType(item.typeId);
    const typeName = type?.name ?? l10n.t("context");
    if (isTopLevelContext(item, type)) {
      if (!(await this.model.isAdmin())) {
        window.showWarningMessage(Messages.AdminOnly);
        return;
      }
    } else {
      const privileges = await this.model.getPrivileges(item.id);
      if (privileges && !privileges.permanentlyDelete) {
        window.showWarningMessage(Messages.DeleteContextPrivilegeMissing);
        return;
      }
    }
    const answer = await window.showWarningMessage(
      l10n.t(Messages.DeleteContextConfirm, {
        type: typeName,
        name: item.name,
      }),
      {
        modal: true,
        detail: l10n.t(Messages.DeleteContextDetail, { type: typeName }),
      },
      Messages.DeleteContextAction,
    );
    if (answer !== Messages.DeleteContextAction) {
      return;
    }
    const typed = await window.showInputBox({
      prompt: l10n.t(Messages.DeleteContextTypePrompt, { name: item.name }),
      title: Messages.DeleteContextTypeTitle,
      ignoreFocusOut: true,
      validateInput: (value) =>
        value === item.name
          ? undefined
          : l10n.t(Messages.DeleteContextTypePrompt, { name: item.name }),
    });
    if (typed !== item.name) {
      return;
    }
    try {
      await this.model.deleteContext(item);
      this.output.info(
        l10n.t(Messages.DeleteContextSuccess, {
          type: typeName,
          name: item.name,
        }),
      );
      await this.onDeleted(item);
      this.refresh();
    } catch (error) {
      this.fail(
        l10n.t(Messages.DeleteContextError, {
          type: typeName,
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
