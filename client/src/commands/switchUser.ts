// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  ProgressLocation,
  UIKind,
  Uri,
  commands,
  env,
  l10n,
  window,
} from "vscode";

import axios from "axios";
import { randomUUID } from "crypto";

import { profileConfig } from "../commands/profile";
import {
  getViyaSession,
  signOutForUserSwitch,
  usesWorkbenchToken,
} from "../components/AuthProvider";
import { getExtensionId } from "../components/ExtensionContext";
import { userStore } from "../components/effectiveUser";
import { refreshSignedInUser } from "../components/effectiveUserView";
import { ConnectionType } from "../components/profile";
import {
  discoveryUrls,
  identityProviderLinks,
  keycloakLogoutUrl,
  logoutFromDiscovery,
  logoutUrl,
  postLogoutReturnUri,
  redirectAccepted,
  returnedFromLogout,
  sameAccount,
  switchConsequences,
  withPostLogoutRedirect,
} from "../components/switchUser";
import { getAuthLog } from "../connection/rest/auth";
import {
  endConsolesForProfile,
  hasConsoleForProfile,
  startConsoleForProfile,
} from "../positron";

/**
 * Sign in to SAS Viya (and Clinical Acceleration) as another user. The stored
 * session and the SAS session go away, SASLogon's browser session ends, and
 * the next sign-in asks for credentials.
 */
export async function switchUser(): Promise<void> {
  const profileName = profileConfig.getActiveProfile();
  const profile = profileConfig.getProfileByName(profileName);
  if (
    !profile ||
    !("connectionType" in profile) ||
    profile.connectionType !== ConnectionType.Rest
  ) {
    void window.showInformationMessage(
      l10n.t(
        "Only SAS Viya profiles sign in with an account that can be switched. For other connections, change the username in the connection profile.",
      ),
    );
    return;
  }

  await refreshSignedInUser();
  const before = userStore.get(profileName)?.account?.user;

  const idpLogouts = await window.withProgress(
    { location: ProgressLocation.Window },
    () => findIdentityProviderLogouts(profile.endpoint),
  );
  // With the logout page's redirect, the browser returns to Positron by
  // itself and the sign-in goes on without a click. The provider has to list
  // Positron's address for that; otherwise the user comes back on their own.
  const callback =
    idpLogouts.length === 1
      ? postLogoutReturnUri(
          (
            await env.asExternalUri(
              Uri.parse(`${env.uriScheme}://${getExtensionId()}`),
            )
          ).toString(true),
        )
      : undefined;
  const returnsToPositron =
    !!callback &&
    (await postLogoutRedirectAccepted(idpLogouts[0], callback, "Positron"));
  // Without a return to Positron, the identity provider's logout can end
  // SAS Logon's session as well: it sends the browser on to SAS Logon's
  // logout. That is one tab and one confirmation instead of two.
  const oneTab =
    idpLogouts.length === 1 &&
    !returnsToPositron &&
    (await postLogoutRedirectAccepted(
      idpLogouts[0],
      logoutUrl(profile.endpoint),
      "SAS Logon",
    ));
  const switchLabel = l10n.t("Switch User");
  const workbench = usesWorkbenchToken();
  const detail = switchConsequences({
    workbenchToken: workbench,
    browser: env.uiKind === UIKind.Web,
    runningConsole: hasConsoleForProfile(profileName),
    identityProviders: idpLogouts.map((url) => new URL(url).host),
    returnsToPositron,
    oneTab,
    t: l10n.t,
  }).join("\n");
  const choice = await window.showWarningMessage(
    before
      ? l10n.t("Sign out {user} and sign in as another user?", {
          user: before,
        })
      : l10n.t("Sign in as another user?"),
    { modal: true, detail },
    switchLabel,
  );
  if (choice !== switchLabel) {
    return;
  }

  // The SAS session belongs to the user who signs out.
  await endConsolesForProfile(profileName);
  await commands.executeCommand("SAS.close", true);
  await signOutForUserSwitch();

  const state = randomUUID();
  // Listen before the browser can return.
  const returned = returnsToPositron ? waitForLogoutReturn(state) : undefined;

  // SASLogon keeps its own browser session, which would sign the same user
  // straight back in. Ending it brings back the login page. With one tab,
  // the identity provider's logout leads to it.
  if (!oneTab) {
    await env.openExternal(Uri.parse(logoutUrl(profile.endpoint)));
  }
  // An identity provider has a browser session of its own, which
  // would sign the same user back in when its button is clicked.
  for (const url of idpLogouts) {
    await env.openExternal(
      Uri.parse(
        returnsToPositron && callback
          ? withPostLogoutRedirect(url, callback, state)
          : oneTab
            ? withPostLogoutRedirect(url, logoutUrl(profile.endpoint), state)
            : url,
      ),
    );
  }

  if (returned) {
    if ((await returned) !== "returned") {
      return;
    }
  } else {
    const signIn = l10n.t("Sign In");
    const next = await window.showInformationMessage(
      oneTab
        ? l10n.t(
            "Confirm the logout on your identity provider's page. It signs you out of SAS Logon too. Close that browser tab, because an old tab makes the next sign-in fail, then come back here and sign in as the user you want.",
          )
        : idpLogouts.length > 0
          ? l10n.t(
              "You are signed out of SAS Logon in your browser. Confirm the logout on your identity provider's page too. Close the browser tabs the switch opened, because an old tab makes the next sign-in fail, then come back here and sign in as the user you want.",
            )
          : l10n.t(
              "You are signed out of SAS Logon in your browser. Sign in again as the user you want.",
            ),
      { modal: true },
      signIn,
    );
    if (next !== signIn) {
      return;
    }
  }

  let after: string | undefined;
  try {
    after = (await getViyaSession()).account.id;
  } catch (error) {
    void window.showErrorMessage(
      l10n.t("Sign-in did not finish: {message}", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return;
  }
  await refreshSignedInUser();
  if (sameAccount(before, after)) {
    void window.showWarningMessage(
      l10n.t(
        "You are signed in as {user} again. SAS Logon or your identity provider signed you in without asking, so the browser kept a session. Sign out of it in your browser, then switch again.",
        { user: after ?? "" },
      ),
    );
  } else {
    void window.showInformationMessage(
      l10n.t("Signed in as {user}.", { user: after ?? "" }),
    );
  }
  // Start a console for the new user, as a profile switch does.
  void startConsoleForProfile(profileName);
}

/**
 * The logout pages of the identity providers that the SAS Logon login page
 * offers. Reading the login page needs no sign-in; when it can't be read,
 * there are none and the switch goes on with SAS Logon alone.
 */
async function findIdentityProviderLogouts(
  endpoint: string,
): Promise<string[]> {
  const log = getAuthLog();
  let links: URL[];
  try {
    // SAS Logon answers the default Accept header of axios with JSON, which
    // lists no identity providers: ask for the page.
    const page = await axios.get<string>(
      `${endpoint.replace(/\/+$/, "")}/SASLogon/login`,
      {
        timeout: 8000,
        responseType: "text",
        headers: { Accept: "text/html" },
      },
    );
    links = identityProviderLinks(String(page.data));
  } catch (error) {
    log.warn(
      `Could not read the SAS Logon login page: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  if (links.length === 0) {
    log.info("The SAS Logon login page links to no OIDC identity provider");
    return [];
  }
  const urls = (await Promise.all(links.map(logoutForProvider))).filter(
    (url): url is string => !!url,
  );
  if (urls.length > 0) {
    log.info(`Identity provider logout pages found: ${urls.join(", ")}`);
  }
  return [...new Set(urls)];
}

/**
 * The logout page of the provider behind a sign-in link: the
 * `end_session_endpoint` of its discovery document, or Keycloak's logout page
 * when the document can't be read. The candidate addresses are asked at once,
 * and the most likely one that answers wins.
 */
async function logoutForProvider(link: URL): Promise<string | undefined> {
  const log = getAuthLog();
  const answers = await Promise.all(
    discoveryUrls(link).map(async (url) => {
      try {
        const response = await axios.get(url, {
          timeout: 5000,
          responseType: "json",
          headers: { Accept: "application/json" },
        });
        return logoutFromDiscovery(response.data, link);
      } catch {
        return undefined;
      }
    }),
  );
  const discovered = answers.find((url) => !!url);
  if (discovered) {
    return discovered;
  }
  const keycloak = keycloakLogoutUrl(link);
  if (!keycloak) {
    log.info(
      `The identity provider at ${link.host} names no logout page (end_session_endpoint) in its OpenID configuration. Sign out of it in the browser before switching users.`,
    );
  }
  return keycloak;
}

/** How long the switch waits for the logout to be confirmed in the browser. */
const LOGOUT_RETURN_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Wait for the browser to come back to Positron after the identity provider's
 * logout (its redirect carries `state`). The user can cancel the wait.
 */
function waitForLogoutReturn(
  state: string,
): Thenable<"returned" | "cancelled" | "timeout"> {
  return window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: l10n.t(
        "Confirm the logout in your browser. Positron continues from there.",
      ),
      cancellable: true,
    },
    (_progress, token) =>
      new Promise((resolve) => {
        const finish = (result: "returned" | "cancelled" | "timeout") => {
          clearTimeout(timer);
          handler.dispose();
          cancel.dispose();
          resolve(result);
        };
        const handler = window.registerUriHandler({
          handleUri: (uri) => {
            if (returnedFromLogout(uri.query, state)) {
              finish("returned");
            }
          },
        });
        const timer = setTimeout(
          () => finish("timeout"),
          LOGOUT_RETURN_TIMEOUT_MS,
        );
        const cancel = token.onCancellationRequested(() => finish("cancelled"));
      }),
  );
}

/**
 * Whether the identity provider's logout page accepts a redirect to Positron.
 * It does when the client lists the address as a post logout redirect URI (in
 * Keycloak: "Valid post logout redirect URIs"). The answer is logged, so an
 * administrator sees what to add.
 */
async function postLogoutRedirectAccepted(
  logout: string,
  callback: string,
  target: "Positron" | "SAS Logon",
): Promise<boolean> {
  const log = getAuthLog();
  try {
    const response = await axios.get(
      withPostLogoutRedirect(logout, callback, "probe"),
      {
        timeout: 8000,
        maxRedirects: 0,
        validateStatus: () => true,
        headers: { Accept: "text/html" },
      },
    );
    const location = response.headers.location;
    const accepted = redirectAccepted(
      response.status,
      typeof location === "string" ? location : undefined,
      callback,
    );
    log.info(
      accepted
        ? `The identity provider returns to ${callback} after the logout`
        : target === "Positron"
          ? `The identity provider does not accept ${callback} as a post logout redirect URI (HTTP ${response.status}). Register it as a post logout redirect URI of the client that SAS Logon uses (in Keycloak: "Valid post logout redirect URIs") to return to Positron automatically.`
          : `The identity provider does not accept ${callback} as a post logout redirect URI (HTTP ${response.status}), so the switch opens SAS Logon's logout and the identity provider's logout in two tabs. Register it (in Keycloak: "Valid post logout redirect URIs") to use one tab.`,
    );
    return accepted;
  } catch (error) {
    log.warn(
      `Could not test the post logout redirect: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
