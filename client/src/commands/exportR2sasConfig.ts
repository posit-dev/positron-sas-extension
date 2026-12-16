// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { Uri, l10n, window } from "vscode";

import { ConnectionType } from "../components/profile";
import { withDetectedSasPath } from "../connection/ssh/findSas";
import {
  R2SAS_CONFIG_FILE,
  isR2sasSupported,
  profileToR2sasConfig,
  r2sasConfigName,
} from "../positron/r2sasConfig";
import { SASPY_TOKEN_ENV, writeSaspyConfig } from "../positron/saspyConfig";
import {
  activeProfile,
  folderFromArgument,
  pickFolder,
} from "./exportSaspyConfig";

export interface ExportR2sasConfigResult {
  /** Full path of the sascfg_personal.R file. */
  path: string;
  /** Name of the configuration in the file, for r2sas's `cfgname`. */
  configName: string;
  /** Set when the connection needs a token in this environment variable. */
  tokenEnvVar?: string;
  /**
   * Set when the connection needs a token. Run this command, or set the
   * environment variable, before connecting.
   */
  tokenCommand?: string;
  /** False when the file already had this exact content. */
  changed: boolean;
  /** Set when a different file was there: where its content was kept. */
  backupPath?: string;
}

/**
 * Write the active SAS connection profile as an r2sas configuration
 * (sascfg_personal.R), the file r2sas reads to connect to SAS. Never writes
 * secrets: SAS Viya reads its token from the environment, a token file or the
 * Posit Workbench integration.
 *
 * @param target Optional folder, or a file in the folder, to write into.
 *   Without it, the folder of the open .qmd file, or the workspace folder.
 */
export async function exportR2sasConfig(
  target?: string | Uri,
): Promise<ExportR2sasConfigResult | undefined> {
  const { profileName, profile } = activeProfile();
  if (!isR2sasSupported(profile)) {
    throw new Error(
      l10n.t(
        'r2sas reaches SAS Viya, local SAS and SAS over SSH to UNIX or Linux. Profile "{0}" uses another connection type.',
        profileName,
      ),
    );
  }
  const dir = target ? folderFromArgument(target) : await pickFolder();
  if (!dir) {
    return undefined;
  }

  // Never asks: a different file is kept as a backup instead.
  const result = writeSaspyConfig(
    dir,
    profileToR2sasConfig(profileName, await withDetectedSasPath(profile)),
    new Date(),
    R2SAS_CONFIG_FILE,
  );

  const tokenEnvVar =
    profile.connectionType === ConnectionType.Rest
      ? SASPY_TOKEN_ENV
      : undefined;
  const parts = [
    result.backupPath
      ? l10n.t(
          "Saved {0}. The previous file was kept as {1}.",
          result.path,
          result.backupPath,
        )
      : l10n.t("Saved {0}.", result.path),
  ];
  if (tokenEnvVar) {
    parts.push(
      l10n.t(
        "Before a render, run SAS: Export Viya Token for saspy/r2sas, or set the {0} environment variable to a SAS Viya access token.",
        tokenEnvVar,
      ),
    );
  }
  const message = parts.join(" ");
  // Not awaited: the message stays up until dismissed, and callers need the result.
  window
    .showInformationMessage(message, l10n.t("Open"))
    .then((answer) =>
      answer ? window.showTextDocument(Uri.file(result.path)) : undefined,
    );

  return {
    path: result.path,
    configName: r2sasConfigName(profileName),
    tokenEnvVar,
    tokenCommand: tokenEnvVar ? "SAS.saveViyaTokenForSaspy" : undefined,
    changed: result.status === "written",
    backupPath: result.backupPath,
  };
}
