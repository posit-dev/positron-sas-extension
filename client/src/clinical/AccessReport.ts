// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The access report of a context: who is a member, which roles and groups
// exist and what the permissions are, for the context and optionally the
// contexts inside it, in the Viewer and as an HTML or CSV file. Everything
// is read; nothing is changed. What the server does not let the user read is
// marked in the report instead of failing it.
import {
  Disposable,
  LogOutputChannel,
  ProgressLocation,
  Uri,
  env,
  l10n,
  window,
} from "vscode";

import type { RepositoryModel } from "./RepositoryModel";
import {
  allowedPermissions,
  deniedPermissions,
  principalLabel,
} from "./access";
import {
  AccessReportContext,
  accessCsv,
  accessReportTitle,
  renderAccessReport,
} from "./accessReportRender";
import {
  AccessReportLabelText,
  Messages,
  PropertyLabelText,
  errorMessage,
} from "./messages";
import { ReportPresenter, stem } from "./report/ReportPresenter";
import type { RepositoryItem } from "./types";
import { createLimiter } from "./utils";

/** A report covers at most this many contexts: each takes several requests. */
export const MAX_REPORT_CONTEXTS = 30;
/** Requests that run at the same time. */
const CONCURRENCY = 4;

interface Collected {
  contexts: AccessReportContext[];
  leftOut: number;
}

export class AccessReport implements Disposable {
  private readonly presenter: ReportPresenter;
  private readonly limit = createLimiter(CONCURRENCY);

  constructor(
    private readonly model: RepositoryModel,
    private readonly output: LogOutputChannel,
  ) {
    this.presenter = new ReportPresenter(
      output,
      "sas.clinicalAccess",
      "Access report",
    );
  }

  /** Show the report in the Viewer. */
  async show(item: RepositoryItem): Promise<void> {
    const collected = await this.collectWithChoice(item);
    if (!collected) {
      return;
    }
    await this.presenter.show({
      render: () => this.render(collected),
      title: accessReportTitle(collected.contexts, AccessReportLabelText),
      name: `access-${stem(item.name, "context")}`,
    });
  }

  /** Save the report as HTML or the facts as CSV. */
  async export(item: RepositoryItem): Promise<void> {
    const collected = await this.collectWithChoice(item);
    if (!collected) {
      return;
    }
    let saved: Uri | undefined;
    try {
      saved = await this.presenter.save({
        title: Messages.AccessReportExportTitle,
        defaultName: `${stem(item.name, "context")}-access`,
        filters: { HTML: ["html"], CSV: ["csv"] },
        content: (extension) =>
          extension === "csv"
            ? accessCsv(collected.contexts, AccessReportLabelText)
            : this.render(collected),
      });
    } catch (error) {
      this.fail(error);
      return;
    }
    if (saved) {
      const message = l10n.t(Messages.AccessReportExported, {
        path: saved.fsPath,
      });
      this.output.info(message);
      window.showInformationMessage(message);
    }
  }

  private render({ contexts, leftOut }: Collected): string {
    return renderAccessReport(contexts, AccessReportLabelText, {
      locale: env.language,
      leftOut,
      max: MAX_REPORT_CONTEXTS,
    });
  }

  private async collectWithChoice(
    item: RepositoryItem,
  ): Promise<Collected | undefined> {
    const scope = await window.showQuickPick(
      [Messages.AccessReportThis, Messages.AccessReportInside],
      {
        title: AccessReportLabelText.title,
        placeHolder: Messages.AccessReportScopePrompt,
        ignoreFocusOut: true,
      },
    );
    if (!scope) {
      return undefined;
    }
    try {
      return await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: Messages.AccessReportProgress,
        },
        () => this.collect(item, scope === Messages.AccessReportInside),
      );
    } catch (error) {
      this.fail(error);
      return undefined;
    }
  }

  /** Read a context, then the contexts inside it, depth first. */
  private async collect(
    item: RepositoryItem,
    inside: boolean,
  ): Promise<Collected> {
    const contexts: AccessReportContext[] = [];
    let leftOut = 0;
    const walk = async (current: RepositoryItem): Promise<void> => {
      if (contexts.length >= MAX_REPORT_CONTEXTS) {
        leftOut++;
        return;
      }
      contexts.push(await this.describe(current));
      if (!inside) {
        return;
      }
      const children = (await this.model.getChildren(current)).filter(
        (child) => child.primaryType === "CONTEXT",
      );
      for (const child of children) {
        await walk(child);
      }
    };
    await walk(item);
    return { contexts, leftOut };
  }

  /** Everything the report says about one context, in text. */
  private async describe(item: RepositoryItem): Promise<AccessReportContext> {
    const type = await this.model.getObjectType(item.typeId);
    const [members, acl, roles, groups] = await Promise.all([
      this.attempt(() => this.model.getMembers(item.id)),
      this.attempt(() => this.model.getAcl(item.id)),
      this.attempt(() => this.model.getRoles(item.id)),
      this.attempt(() => this.model.getGroups(item.id)),
    ]);
    return {
      name: item.name,
      path: item.path,
      typeName: type?.name,
      state: item.state,
      owner: item.ownerDisplayName ?? item.owner,
      members: members?.map(principalLabel),
      roles: roles
        ? await Promise.all(
            roles.map(async (role) => ({
              name: role.name,
              inherited: role.inherited,
              privileges: (
                await this.attempt(() => this.model.getRolePrivileges(role.id))
              )?.map((privilege) => privilege.name),
              members: (
                await this.attempt(() => this.model.getRoleMembers(role.id))
              )?.map(principalLabel),
            })),
          )
        : undefined,
      groups: groups
        ? await Promise.all(
            groups.map(async (group) => ({
              name: group.name,
              members: (
                await this.attempt(() => this.model.getGroupMembers(group.id))
              )?.map(principalLabel),
            })),
          )
        : undefined,
      permissions: acl?.entries.map((entry) => ({
        who: principalLabel(entry.principal),
        allowed: allowedPermissions(entry.permissions).map(
          (name) => PropertyLabelText.permissionNames[name],
        ),
        denied: deniedPermissions(entry.permissions).map(
          (name) => PropertyLabelText.permissionNames[name],
        ),
      })),
    };
  }

  /** The result, or undefined (logged) when the server does not allow it. */
  private attempt<T>(read: () => Promise<T>): Promise<T | undefined> {
    return this.limit(async () => {
      try {
        return await read();
      } catch (error) {
        this.output.info(`Access report: ${errorMessage(error)}`);
        return undefined;
      }
    });
  }

  private fail(error: unknown): void {
    const message = l10n.t(Messages.AccessReportError, {
      message: errorMessage(error),
    });
    this.output.error(message);
    window.showErrorMessage(message);
  }

  dispose(): void {
    this.presenter.dispose();
  }
}
