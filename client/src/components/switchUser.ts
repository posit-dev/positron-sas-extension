// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The pure parts of "Switch User" for SAS Viya and Clinical Acceleration.
//
// SASLogon keeps a browser session. While it lasts, the authorize page hands
// back a code for the same user without a login page, and ignores
// `prompt=login` and `max_age=0` (checked 2026-12-10). Ending that session at
// `logout.do` is what brings the login page back.

/** SASLogon's logout page, which ends the browser session. */
export function logoutUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, "")}/SASLogon/logout.do`;
}

const decodeEntities = (text: string): string =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/gi, "/")
    .replace(/&#39;/g, "'");

/**
 * The logout pages of the identity providers that SASLogon's login page links
 * to. A provider keeps a browser session of its own, so after SASLogon's
 * logout the next click on its button signs the same user back in without
 * asking (seen with Keycloak, 2026-12-10). Keycloak shows a confirmation page
 * at its logout endpoint; confirming it ends that session.
 *
 * Only Keycloak-style OIDC providers are recognised, by their authorize link
 * (`.../protocol/openid-connect/auth?client_id=...`).
 */
export function identityProviderLogoutUrls(loginPageHtml: string): string[] {
  const urls = new Set<string>();
  const hrefs = loginPageHtml.matchAll(/href\s*=\s*"([^"]+)"/gi);
  for (const [, raw] of hrefs) {
    let link: URL;
    try {
      link = new URL(decodeEntities(raw));
    } catch {
      continue;
    }
    const marker = "/protocol/openid-connect/auth";
    if (!/^https?:$/.test(link.protocol) || !link.pathname.endsWith(marker)) {
      continue;
    }
    const logout = new URL(link.origin);
    logout.pathname =
      link.pathname.slice(0, -marker.length) +
      "/protocol/openid-connect/logout";
    const clientId = link.searchParams.get("client_id");
    if (clientId) {
      logout.searchParams.set("client_id", clientId);
    }
    urls.add(logout.toString());
  }
  return [...urls];
}

/**
 * The address Keycloak sends the browser back to after the logout: Positron's
 * callback without the window number it adds (`?windowId=6`).
 *
 * The browser is opened through `env.openExternal`, which writes every `?` of
 * a link as `%3F` and then `encodeURI` doubles the `%`. A `?` inside the
 * nested address therefore reaches Keycloak as `%253F` and the redirect
 * breaks, so the address can't carry a query. Without the window number,
 * Positron hands the link to its last active window. Returns undefined when
 * something other than the window number is left that would be mangled.
 */
export function postLogoutReturnUri(callback: string): string | undefined {
  try {
    const url = new URL(callback);
    url.searchParams.delete("windowId");
    if (url.search || url.hash) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * A Keycloak logout URL that sends the browser to `redirectUri` once the
 * logout is confirmed (`state` comes back with it). Keycloak only accepts an
 * address listed under the client's "Valid post logout redirect URIs".
 */
export function withPostLogoutRedirect(
  logout: string,
  redirectUri: string,
  state: string,
): string {
  const url = new URL(logout);
  url.searchParams.set("post_logout_redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

/**
 * Whether Keycloak accepted the redirect address. Asked without a Keycloak
 * session, it redirects at once to an address it accepts and answers 400
 * ("Invalid redirect uri") for one it does not. The address it redirects to
 * is a normalised form of the one sent: `positron://host?windowId=6` comes
 * back as `positron://host/?windowId=6&state=...`.
 */
export function redirectAccepted(
  status: number,
  location: string | undefined,
  redirectUri: string,
): boolean {
  if (status < 300 || status >= 400 || !location) {
    return false;
  }
  try {
    const to = new URL(location);
    const wanted = new URL(redirectUri);
    const path = (url: URL) => url.pathname.replace(/\/+$/, "");
    if (
      to.protocol !== wanted.protocol ||
      to.host !== wanted.host ||
      path(to) !== path(wanted)
    ) {
      return false;
    }
    // Keycloak adds `state`; everything it was given must come back.
    for (const [key, value] of wanted.searchParams) {
      if (to.searchParams.get(key) !== value) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Whether a URI that opened Positron is the return from the logout. */
export function returnedFromLogout(query: string, state: string): boolean {
  return new URLSearchParams(query).get("state") === state;
}

/** Whether two sign-ins are the same user (ids compare without case). */
export function sameAccount(
  before: string | undefined,
  after: string | undefined,
): boolean {
  return (
    !!before &&
    !!after &&
    before.trim().toLowerCase() === after.trim().toLowerCase()
  );
}

/** What the confirmation says the switch does. */
export function switchConsequences(options: {
  workbenchToken: boolean;
  runningConsole: boolean;
  /** Hosts of identity providers whose logout page the switch opens. */
  identityProviders?: string[];
  /** The identity provider sends the browser back to Positron by itself. */
  returnsToPositron?: boolean;
  t?: (message: string) => string;
}): string[] {
  const t = options.t ?? ((message: string) => message);
  const lines = [
    t("The SAS session of this profile is closed."),
    t(
      "You are signed out of SAS Logon in your browser, which also signs you out of other SAS applications there.",
    ),
  ];
  if (options.runningConsole) {
    lines.unshift(
      t("Its SAS console is closed, with the variables and WORK tables in it."),
    );
  }
  if (options.identityProviders?.length) {
    const hosts = options.identityProviders.join(", ");
    lines.push(
      (options.returnsToPositron
        ? t(
            "It also opens the logout page of your identity provider ({hosts}). Confirm the logout there, and Positron continues the sign-in by itself. Otherwise it would sign you straight back in as the same user.",
          )
        : t(
            "It also opens the logout page of your identity provider ({hosts}), where you confirm the logout. Then come back here to sign in. Otherwise it would sign you straight back in as the same user.",
          )
      ).replace("{hosts}", hosts),
    );
  }
  if (options.workbenchToken) {
    lines.push(
      t(
        "This profile signs in through Posit Workbench. Switching signs in with SAS Logon instead, until you reload the window. The Workbench credentials stay as they are.",
      ),
    );
  }
  return lines;
}
