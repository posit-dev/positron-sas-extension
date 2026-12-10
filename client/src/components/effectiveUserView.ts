// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The vscode side of the effective user: it tracks the account signed in to
// SAS Viya, and shows the user in the views.
import {
  Disposable,
  ExtensionContext,
  TreeView,
  authentication,
  workspace,
} from "vscode";

import { profileConfig } from "../commands/profile";
import { getAuthLog } from "../connection/rest/auth";
import {
  SASAuthProvider,
  getSignedInAccessToken,
  getSignedInAccount,
} from "./AuthProvider";
import {
  ProfileUsers,
  effectiveUserName,
  isSasAdministratorToken,
  userStore,
} from "./effectiveUser";
import { ConnectionType } from "./profile";

/**
 * Record the account signed in to the active SAS Viya profile. The
 * Clinical Acceleration views run as this account, and so does a Viya
 * compute session unless its context runs as someone else.
 */
export async function refreshSignedInUser(): Promise<void> {
  const profileName = profileConfig.getActiveProfile();
  const profile = profileConfig.getProfileByName(profileName);
  if (!profileName) {
    return;
  }
  if (
    !profile ||
    !("connectionType" in profile) ||
    profile.connectionType !== ConnectionType.Rest
  ) {
    userStore.setAccount(profileName, undefined);
    return;
  }
  try {
    const log = getAuthLog();
    // The provider knows the current account; VS Code's cache can lag behind
    // it after a user switch.
    const known = getSignedInAccount();
    const cached = known
      ? undefined
      : await authentication.getSession(SASAuthProvider.id, [], {
          silent: true,
        });
    const account = known ?? cached?.account;
    const sasAdministrator = isSasAdministratorToken(
      known ? getSignedInAccessToken() : cached?.accessToken,
    );
    log.info(
      account
        ? `Signed in as ${account.id}${sasAdministrator ? " (acting as SAS administrator)" : ""}${known ? "" : " (from VS Code's session cache)"}`
        : "Not signed in",
    );
    userStore.setAccount(
      profileName,
      account
        ? {
            user: account.id,
            name: account.label || undefined,
            ...(sasAdministrator ? { sasAdministrator } : {}),
          }
        : undefined,
    );
  } catch {
    // Not signed in, or the server is not reachable: nothing to show.
  }
}

/** Keep the signed-in account up to date. */
export function registerEffectiveUser(context: ExtensionContext): void {
  context.subscriptions.push(
    authentication.onDidChangeSessions((event) => {
      if (event.provider.id === SASAuthProvider.id) {
        void refreshSignedInUser();
      }
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("SAS.connectionProfiles")) {
        void refreshSignedInUser();
      }
    }),
  );
  void refreshSignedInUser();
}

/**
 * Show the active profile's user in a view's header. `pick` chooses which
 * user the view runs as.
 */
export function bindUserDescription(
  view: TreeView<unknown>,
  pick: (
    users: ProfileUsers | undefined,
  ) => string | undefined = effectiveUserName,
  /** Other events that change what `pick` returns. */
  refreshOn: Array<(listener: () => void) => { dispose(): unknown }> = [],
): Disposable {
  const update = () => {
    view.description = pick(userStore.get(profileConfig.getActiveProfile()));
  };
  update();
  return Disposable.from(
    userStore.onDidChange(update),
    ...refreshOn.map((event) => event(update)),
    // Another profile is active: its user may already be known.
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("SAS.connectionProfiles")) {
        update();
      }
    }),
  );
}
