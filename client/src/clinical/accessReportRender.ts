// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Who has access to a Clinical Acceleration context, as a self-contained HTML
// page or CSV: its members, roles (with their privileges and members), groups
// and permissions, for the context and optionally the contexts inside it. It
// answers "who can see and change what here?" without clicking through the
// views. No vscode import, so it is unit tested directly.
import {
  code,
  escape,
  renderDocument,
  summaryTable,
  table,
  toCsv,
} from "./report/html";

/**
 * One context with everything already turned into text, so that the report
 * does not depend on how the extension reads the server. `undefined` marks
 * what the user was not allowed to read.
 */
export interface AccessReportContext {
  name: string;
  path: string;
  typeName?: string;
  state?: string;
  owner?: string;
  members?: string[];
  roles?: AccessReportRole[];
  groups?: AccessReportGroup[];
  permissions?: AccessReportPermission[];
}

export interface AccessReportRole {
  name: string;
  inherited: boolean;
  privileges?: string[];
  members?: string[];
}

export interface AccessReportGroup {
  name: string;
  members?: string[];
}

export interface AccessReportPermission {
  who: string;
  allowed: string[];
  denied: string[];
}

export interface AccessReportLabels {
  title: string;
  context: string;
  location: string;
  type: string;
  state: string;
  owner: string;
  members: string;
  roles: string;
  groups: string;
  privileges: string;
  permissions: string;
  allowed: string;
  denied: string;
  inherited: string;
  name: string;
  who: string;
  /** CSV column headings. */
  kind: string;
  subject: string;
  detail: string;
  none: string;
  /** For what the user may not read. */
  notAvailable: string;
  /** For a report that left contexts out: `{count}` of them, `{max}` the limit. */
  truncated: string;
  generated: string;
}

export interface AccessReportOptions {
  generatedAt?: Date;
  locale?: string;
  /** How many contexts inside were left out because there were too many. */
  leftOut?: number;
  /** The most contexts a report covers, for the note about those left out. */
  max?: number;
}

export const accessReportTitle = (
  contexts: AccessReportContext[],
  labels: Pick<AccessReportLabels, "title">,
): string => `${labels.title}: ${contexts[0]?.name ?? ""}`;

const list = (
  names: string[] | undefined,
  labels: Pick<AccessReportLabels, "none" | "notAvailable">,
): string =>
  names === undefined
    ? `<span class="muted">${escape(labels.notAvailable)}</span>`
    : names.length > 0
      ? names.map(escape).join(", ")
      : `<span class="muted">${escape(labels.none)}</span>`;

const unavailable = (labels: Pick<AccessReportLabels, "notAvailable">) =>
  `<p class="muted">${escape(labels.notAvailable)}</p>`;

function renderContext(
  context: AccessReportContext,
  labels: AccessReportLabels,
  level: number,
): string {
  const heading = `h${Math.min(level + 2, 4)}`;
  const section = `h${Math.min(level + 3, 5)}`;
  const summary = summaryTable([
    [labels.location, code(context.path)],
    [labels.type, escape(context.typeName)],
    [labels.state, escape(context.state)],
    [labels.owner, escape(context.owner)],
    [labels.members, list(context.members, labels)],
  ]);
  const roles =
    context.roles === undefined
      ? unavailable(labels)
      : table(
          [labels.name, labels.privileges, labels.members],
          context.roles.map((role) => [
            `${escape(role.name)}${role.inherited ? ` <span class="muted">(${escape(labels.inherited)})</span>` : ""}`,
            list(role.privileges, labels),
            list(role.members, labels),
          ]),
          labels.none,
        );
  const groups =
    context.groups === undefined
      ? unavailable(labels)
      : table(
          [labels.name, labels.members],
          context.groups.map((group) => [
            escape(group.name),
            list(group.members, labels),
          ]),
          labels.none,
        );
  const permissions =
    context.permissions === undefined
      ? unavailable(labels)
      : table(
          [labels.who, labels.allowed, labels.denied],
          context.permissions.map((entry) => [
            escape(entry.who),
            list(entry.allowed, labels),
            list(entry.denied, labels),
          ]),
          labels.none,
        );
  return [
    `<${heading}>${escape(context.name)}</${heading}>`,
    summary,
    `<${section}>${escape(labels.roles)}</${section}>${roles}`,
    `<${section}>${escape(labels.groups)}</${section}>${groups}`,
    `<${section}>${escape(labels.permissions)}</${section}>${permissions}`,
  ].join("\n");
}

/** How deep a context is below the first one, from its path. */
const depthOf = (context: AccessReportContext, root: AccessReportContext) =>
  Math.max(
    0,
    context.path.split("/").filter(Boolean).length -
      root.path.split("/").filter(Boolean).length,
  );

/** Render the access report of one context, or of a context and those inside. */
export function renderAccessReport(
  contexts: AccessReportContext[],
  labels: AccessReportLabels,
  {
    generatedAt = new Date(),
    locale,
    leftOut = 0,
    max = 0,
  }: AccessReportOptions = {},
): string {
  const [root] = contexts;
  const note =
    leftOut > 0
      ? `<p class="muted">${escape(
          labels.truncated
            .replace("{count}", String(leftOut))
            .replace("{max}", String(max)),
        )}</p>`
      : "";
  return renderDocument({
    title: accessReportTitle(contexts, labels),
    generatedLabel: labels.generated,
    generatedAt,
    locale,
    body:
      note +
      contexts
        .map((context) =>
          renderContext(context, labels, root ? depthOf(context, root) : 0),
        )
        .join("\n"),
  });
}

/**
 * The same facts as CSV, one row per fact: the context, what kind of fact it
 * is (member, role, group, permission), who or what, and the detail.
 */
export function accessCsv(
  contexts: AccessReportContext[],
  labels: AccessReportLabels,
): string {
  const rows: unknown[][] = [];
  for (const context of contexts) {
    const add = (kind: string, subject: string, detail: string) =>
      rows.push([context.path, kind, subject, detail]);
    for (const member of context.members ?? []) {
      add(labels.members, member, "");
    }
    for (const role of context.roles ?? []) {
      const roleName = role.inherited
        ? `${role.name} (${labels.inherited})`
        : role.name;
      add(labels.roles, roleName, (role.privileges ?? []).join("; "));
      for (const member of role.members ?? []) {
        add(`${labels.roles}: ${labels.members}`, roleName, member);
      }
    }
    for (const group of context.groups ?? []) {
      add(labels.groups, group.name, (group.members ?? []).join("; "));
    }
    for (const entry of context.permissions ?? []) {
      add(
        labels.permissions,
        entry.who,
        [
          entry.allowed.length > 0
            ? `${labels.allowed}: ${entry.allowed.join(", ")}`
            : "",
          entry.denied.length > 0
            ? `${labels.denied}: ${entry.denied.join(", ")}`
            : "",
        ]
          .filter(Boolean)
          .join("; "),
      );
    }
  }
  return toCsv(
    [labels.context, labels.kind, labels.subject, labels.detail],
    rows,
  );
}
