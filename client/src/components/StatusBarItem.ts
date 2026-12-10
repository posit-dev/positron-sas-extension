// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { MarkdownString, StatusBarAlignment, Uri, l10n, window } from "vscode";

import { profileConfig } from "../commands/profile";
import { localUsername } from "../connection/ssh/defaults";
import { describeUsers, effectiveUserName, userStore } from "./effectiveUser";
import { ConnectionType } from "./profile";

const statusBarItem = window.createStatusBarItem(StatusBarAlignment.Left);
statusBarItem.command = "SAS.switchProfile";

export const getStatusBarItem = () => statusBarItem;

let lastConnected = false;

// A user that becomes known later (SAS reports it, the sign-in finishes)
// updates the item.
userStore.onDidChange(() => void updateStatusBarItem());

const escapeMarkdown = (text: string) =>
  text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, "\\$&");

export async function updateStatusBarItem(connected?: boolean) {
  if (connected !== undefined) {
    lastConnected = connected;
  }
  connected = lastConnected;
  const activeProfileName = profileConfig.getActiveProfile();
  const activeProfile = profileConfig.getProfileByName(activeProfileName);
  if (!activeProfile) {
    resetStatusBarItem();
  } else {
    const targetURL = profileConfig.remoteTarget(activeProfileName);
    const closeSessionUri = Uri.parse("command:SAS.close");
    const switchUserUri = Uri.parse("command:SAS.switchUser");
    const switchUserLink =
      "connectionType" in activeProfile &&
      activeProfile.connectionType === ConnectionType.Rest
        ? `\n\n[${l10n.t("Switch User")}](${switchUserUri})`
        : "";
    const users = userStore.get(activeProfileName);
    const user = effectiveUserName(users);
    const description = describeUsers(users, localUsername(), l10n.t);
    const userSection = user
      ? `\n\n---\n\n${description.rows
          .map(([label, value]) => `${label}: **${escapeMarkdown(value)}**`)
          .join("\n\n")}${description.notes
          .map((note) => `\n\n$(info) ${escapeMarkdown(note)}`)
          .join("")}`
      : "";
    const tooltip = new MarkdownString(
      `#### ${l10n.t("SAS Profile")}\n\n${activeProfileName}\n\n${targetURL}${userSection}${
        connected
          ? `\n\n---\n\n[${l10n.t("Close Session")}](${closeSessionUri})`
          : switchUserLink
            ? "\n\n---"
            : ""
      }${switchUserLink}`,
    );
    tooltip.isTrusted = true;
    tooltip.supportThemeIcons = true;

    statusBarItem.text = `${
      connected ? "$(vm-active)" : "$(account)"
    } ${activeProfileName}${user ? ` (${user})` : ""}`;
    statusBarItem.tooltip = tooltip;
    statusBarItem.show();
  }
}

export function resetStatusBarItem(): void {
  statusBarItem.text = `$(debug-disconnect) ${l10n.t("No Profile")}`;
  statusBarItem.tooltip = l10n.t("No SAS Connection Profile");
  statusBarItem.show();
}
