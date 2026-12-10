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

const isHttp = (url: URL): boolean => /^https?:$/.test(url.protocol);

/** An address without its query or fragment, and without a trailing slash. */
const endpointOf = (url: URL): string =>
  `${url.origin}${url.pathname.replace(/\/+$/, "")}`;

/**
 * The OIDC sign-in links of the identity providers that SASLogon's login page
 * offers: absolute links to an authorization request (with `client_id` and
 * `response_type`), one per authorization endpoint.
 *
 * A provider keeps a browser session of its own, so after SASLogon's logout
 * the next click on its button signs the same user back in without asking
 * (seen with Keycloak, 2026-12-10). Its logout page ends that session.
 *
 * SAML providers are not found: their links lead to SASLogon itself.
 */
export function identityProviderLinks(loginPageHtml: string): URL[] {
  const links = new Map<string, URL>();
  const hrefs = loginPageHtml.matchAll(/href\s*=\s*"([^"]+)"/gi);
  for (const [, raw] of hrefs) {
    let link: URL;
    try {
      link = new URL(decodeEntities(raw));
    } catch {
      continue;
    }
    if (
      isHttp(link) &&
      link.searchParams.has("client_id") &&
      link.searchParams.has("response_type") &&
      !links.has(endpointOf(link))
    ) {
      links.set(endpointOf(link), link);
    }
  }
  return [...links.values()];
}

/**
 * Where the provider's discovery document may be, most likely first. The
 * issuer is a prefix of the authorization endpoint's path for Keycloak
 * (`/realms/r/protocol/openid-connect/auth`), Okta (`/oauth2/default/v1/
 * authorize`), Auth0, PingFederate and Google. Microsoft Entra ID has the
 * issuer `/{tenant}/v2.0` for the endpoint `/{tenant}/oauth2/v2.0/authorize`.
 */
export function discoveryUrls(authorize: URL): string[] {
  const segments = authorize.pathname.split("/").filter(Boolean);
  const issuers: string[] = [];
  const entra = segments.indexOf("oauth2");
  if (entra > 0 && segments[entra + 1] === "v2.0") {
    issuers.push(`/${[...segments.slice(0, entra), "v2.0"].join("/")}`);
  }
  for (let n = segments.length - 1; n >= 0; n--) {
    issuers.push(n > 0 ? `/${segments.slice(0, n).join("/")}` : "");
  }
  return issuers.map(
    (issuer) => `${authorize.origin}${issuer}/.well-known/openid-configuration`,
  );
}

/**
 * The provider's logout page from its discovery document
 * (`end_session_endpoint`, OpenID Connect RP-Initiated Logout), when the
 * document belongs to the sign-in link: its `authorization_endpoint` is the
 * link's address. `client_id` lets the provider check a post logout redirect
 * without an ID token, which only SASLogon has.
 */
export function logoutFromDiscovery(
  document: unknown,
  authorize: URL,
): string | undefined {
  if (
    !document ||
    typeof document !== "object" ||
    !("authorization_endpoint" in document) ||
    !("end_session_endpoint" in document)
  ) {
    return undefined;
  }
  const auth = document.authorization_endpoint;
  const endSession = document.end_session_endpoint;
  if (typeof auth !== "string" || typeof endSession !== "string") {
    return undefined;
  }
  try {
    if (endpointOf(new URL(auth)) !== endpointOf(authorize)) {
      return undefined;
    }
    const logout = new URL(endSession);
    if (!isHttp(logout)) {
      return undefined;
    }
    return withClientId(logout, authorize);
  } catch {
    return undefined;
  }
}

/**
 * Keycloak's logout page, derived from its sign-in link, for when its
 * discovery document can't be read: `.../protocol/openid-connect/auth`
 * becomes `.../protocol/openid-connect/logout`. Undefined for other links.
 */
export function keycloakLogoutUrl(authorize: URL): string | undefined {
  const marker = "/protocol/openid-connect/auth";
  if (!isHttp(authorize) || !authorize.pathname.endsWith(marker)) {
    return undefined;
  }
  const logout = new URL(authorize.origin);
  logout.pathname =
    authorize.pathname.slice(0, -marker.length) +
    "/protocol/openid-connect/logout";
  return withClientId(logout, authorize);
}

function withClientId(logout: URL, authorize: URL): string {
  const clientId = authorize.searchParams.get("client_id");
  if (clientId) {
    logout.searchParams.set("client_id", clientId);
  }
  return logout.toString();
}

/**
 * The address the identity provider sends the browser back to after the
 * logout: Positron's
 * callback without the window number it adds (`?windowId=6`).
 *
 * The browser is opened through `env.openExternal`, which writes every `?` of
 * a link as `%3F` and then `encodeURI` doubles the `%`. A `?` inside the
 * nested address therefore reaches the provider as `%253F` and the redirect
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
 * A logout URL that sends the browser to `redirectUri` once the logout is
 * confirmed (`state` comes back with it). The provider only accepts an
 * address registered for the client (in Keycloak: "Valid post logout redirect
 * URIs").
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
 * Whether the identity provider accepted the redirect address. Asked without
 * a session, Keycloak redirects at once to an address it accepts and answers
 * 400 ("Invalid redirect uri") for one it does not. The address it redirects
 * to is a normalised form of the one sent: `positron://host?windowId=6` comes
 * back as `positron://host/?windowId=6&state=...`. Anything but a redirect to
 * the address, such as a page that asks which account to sign out (Microsoft
 * Entra ID), counts as not accepted: then the user comes back by themselves.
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
    // The provider adds `state`; everything it was given must come back.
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

/**
 * The profile to sign in to SAS Logon with. A client registered for Positron
 * on a computer redirects to `positron://...`, which a browser opens in a
 * desktop application that isn't there: the code never reaches Positron in the
 * browser (Posit Workbench), and the sign-in waits for a code that can't come.
 * Without `clientId`, the built-in client shows the code, to paste into
 * Positron.
 */
export function profileForSasLogon<
  T extends { clientId?: string; clientSecret?: string },
>(profile: T, options: { browser: boolean }): T {
  if (!options.browser || (!profile.clientId && !profile.clientSecret)) {
    return profile;
  }
  return { ...profile, clientId: undefined, clientSecret: undefined };
}

/**
 * The address of the Posit Workbench homepage, from the address that
 * `env.asExternalUri` gives for a port on this machine (a proxied address on
 * the Workbench server). Undefined when the address is not proxied.
 */
export function workbenchHomeUrl(external: string): string | undefined {
  try {
    const url = new URL(external);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (local || !/^https?:$/.test(url.protocol)) {
      return undefined;
    }
    return `${url.protocol}//${url.host}/`;
  } catch {
    return undefined;
  }
}

/** What the confirmation says the switch does. */
export function switchConsequences(options: {
  workbenchToken: boolean;
  /** The Workbench integration the profile signs in with, and whether it is signed in. */
  workbenchIntegration?: { label: string; signedIn: boolean };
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
    const integration = options.workbenchIntegration;
    const name = integration ? `"${integration.label}"` : "";
    lines.push(
      integration && !integration.signedIn
        ? t(
            "This profile signs in through Posit Workbench. After the logout, Positron opens the Workbench homepage: sign in to {name} there (Settings, Managed Credentials) as the user you want. Positron continues by itself.",
          ).replace("{name}", name)
        : integration
          ? t(
              "This profile signs in through Posit Workbench. After the logout, Positron opens the Workbench homepage: sign out of {name} there (Settings, Managed Credentials) and sign in to it again as the user you want. Positron continues by itself.",
            ).replace("{name}", name)
          : t(
              "This profile signs in through Posit Workbench. After the logout, Positron opens the Workbench homepage: sign out of the SAS Viya integration there (Settings, Managed Credentials) and sign in to it again as the user you want. Positron continues by itself.",
            ),
      t(
        "To sign in with SAS Logon instead, choose Use SAS Logon: it shows an authorization code to paste into Positron, until you reload the window. The Workbench credentials stay as they are.",
      ),
    );
  }
  return lines;
}
