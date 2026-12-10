// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// New Context from Template: create a context and its folder layout in one
// guided flow, from the extension's basic layout or the templates a team
// lists in the `SAS.clinical.contextTemplates` setting.
import {
  LogOutputChannel,
  ProgressLocation,
  QuickPickItem,
  l10n,
  window,
  workspace,
} from "vscode";

import type { RepositoryModel } from "./RepositoryModel";
import { Messages, errorMessage, toInputValidator } from "./messages";
import {
  BASIC_TEMPLATE,
  ContextTemplate,
  folderName,
  parentPath,
  parseTemplates,
  planFolders,
} from "./studyTemplate";
import type { ObjectType, RepositoryItem } from "./types";
import { validateFolderName } from "./utils";

interface TypePick extends QuickPickItem {
  type: ObjectType;
}

interface TemplatePick extends QuickPickItem {
  template: ContextTemplate;
}

export class TemplateActions {
  constructor(
    private readonly model: RepositoryModel,
    private readonly output: LogOutputChannel,
    private readonly refresh: () => void,
    /** Called when the user asks, after the flow, for the context's first role. */
    private readonly onSetUpRole: (item: RepositoryItem) => Promise<void>,
  ) {}

  /** The templates to offer: the basic layout, then the configured ones. */
  templates(): ContextTemplate[] {
    const configured = parseTemplates(
      workspace
        .getConfiguration("SAS.clinical")
        .get<unknown>("contextTemplates"),
    );
    return [BASIC_TEMPLATE, ...configured];
  }

  async newFromTemplate(parent: RepositoryItem): Promise<void> {
    const location = parent.path;
    let types: ObjectType[];
    try {
      types = await this.model.getContextTypes(parent);
    } catch (error) {
      this.fail(errorMessage(error));
      return;
    }
    if (types.length === 0) {
      window.showInformationMessage(
        l10n.t(Messages.NewContextNothing, { location }),
      );
      return;
    }
    const type =
      types.length === 1
        ? types[0]
        : (
            await window.showQuickPick<TypePick>(
              types.map((candidate) => ({
                label: candidate.name,
                type: candidate,
              })),
              {
                title: Messages.NewFromTemplateTitle,
                placeHolder: Messages.NewContextTypePrompt,
                ignoreFocusOut: true,
              },
            )
          )?.type;
    if (!type) {
      return;
    }
    const name = await window.showInputBox({
      title: Messages.NewFromTemplateTitle,
      prompt: l10n.t(Messages.NewContextNamePrompt, { type: type.name }),
      ignoreFocusOut: true,
      validateInput: toInputValidator(validateFolderName),
    });
    if (!name) {
      return;
    }
    const pick = await window.showQuickPick<TemplatePick>(
      this.templates().map((template) => ({
        label: template.name,
        description: template.description,
        detail: template.folders.join(", ") || Messages.TemplateNoFolders,
        template,
      })),
      {
        title: Messages.NewFromTemplateTitle,
        placeHolder: l10n.t(Messages.TemplatePick, { type: type.name }),
        ignoreFocusOut: true,
      },
    );
    if (!pick) {
      return;
    }
    const plan = planFolders(pick.template.folders);
    if (plan.invalid !== undefined) {
      this.fail(
        l10n.t(Messages.TemplateInvalid, {
          template: pick.template.name,
          folder: plan.invalid,
        }),
      );
      return;
    }
    const answer = await window.showInformationMessage(
      l10n.t(Messages.TemplateConfirm, { type: type.name, name, location }),
      {
        modal: true,
        detail: [
          Messages.TemplateConfirmFolders,
          ...plan.folders.map((folder) => `  ${folder}`),
        ].join("\n"),
      },
      Messages.TemplateCreate,
    );
    if (answer !== Messages.TemplateCreate) {
      return;
    }
    await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: l10n.t(Messages.TemplateProgress, { name }),
      },
      () => this.create(parent, type, name, plan.folders),
    );
  }

  private async create(
    parent: RepositoryItem,
    type: ObjectType,
    name: string,
    folders: string[],
  ): Promise<void> {
    let context: RepositoryItem;
    try {
      context = await this.model.createContext(parent, name, type.id);
    } catch (error) {
      this.fail(
        l10n.t(Messages.ContextCreationError, {
          type: type.name,
          name,
          location: parent.path,
          message: errorMessage(error),
        }),
      );
      return;
    }
    // Folders go in one at a time, parents first: a folder is made inside
    // the item that was made for its parent path.
    const made = new Map<string, RepositoryItem>([["", context]]);
    for (const folder of folders) {
      const inside = made.get(parentPath(folder));
      try {
        if (!inside) {
          throw new Error(`The folder ${parentPath(folder)} was not created.`);
        }
        made.set(
          folder,
          await this.model.createFolder(inside, folderName(folder)),
        );
      } catch (error) {
        this.refresh();
        this.fail(
          l10n.t(Messages.TemplatePartial, {
            type: type.name,
            name,
            folder,
            message: errorMessage(error),
          }),
        );
        return;
      }
    }
    const message = l10n.t(Messages.TemplateDone, {
      type: type.name,
      name,
      count: folders.length,
    });
    this.output.info(message);
    this.refresh();
    const choice = await window.showInformationMessage(
      message,
      Messages.SetUpRoleAction,
    );
    if (choice === Messages.SetUpRoleAction) {
      await this.onSetUpRole(context);
    }
  }

  private fail(message: string): void {
    this.output.error(message);
    window.showErrorMessage(message);
  }
}
