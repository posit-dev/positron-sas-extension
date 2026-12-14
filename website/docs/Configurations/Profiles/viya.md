---
sidebar_position: 1
---

# SAS Viya Connection Profile

## Profile Anatomy

A SAS Viya connection profile includes the following parameters:

`"connectionType": "rest"`

| Name           | Description                                                           | Additional Notes                                                                                                                                           |
| -------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`     | URL for the SAS Viya server. An example is `https://example.sas.com`. | Appears when hovering over the status bar.                                                                                                                 |
| `context`      | Context for Compute Server                                            | Please see [SAS Documentation](https://go.documentation.sas.com/doc/en/sasadmincdc/default/evfun/p1dkdadd9rkbmdn1fpv562l2p5vy.htm) for more information.   |
| `reconnect`    | Reconnect to the previous compute session (optional)                  | On by default: when Positron or VS Code opens again and the SAS compute session from before is still running on the server, the extension uses it instead of starting a new one, so WORK tables and macro variables are kept. Set `false` to always start a new session. |
| `clientId`     | Registered Client ID for SAS Viya                                     | Please contact your SAS administrator. `authorization_code` and `refresh_token` grant types are required.<br /> _Leave blank for Viya4 2022.11 and later._ |
| `clientSecret` | Registered Client Secret for SAS Viya                                 | Please contact your SAS administrator.<br /> _Leave blank for Viya4 2022.11 and later._                                                                    |

Depending on your SAS Viya version, the values for the prompts differ slightly.

- For SAS Viya 2022.11 and later, you can leave Client ID and Client Secret prompts empty and simply press Enter. (The built-in Client ID `vscode` will be used.)

- For SAS Viya 2022.10 and before (including SAS Viya 3.5), you need to provide a Client ID and secret.

For more information about Client IDs and the authentication process, please see the blog post [Authentication to SAS Viya: a couple of approaches](https://blogs.sas.com/content/sgf/2021/09/24/authentication-to-sas-viya/). A SAS administrator can follow the Steps 1 and 2 in the post to register a new client.

## Keeping the Compute Session When Positron Reloads

In Positron, a reload of the window keeps your work in a SAS Viya console by default (`"reconnect": true`): the compute session stays on the server, and the console attaches to it again, with its WORK tables, macro variables, and libraries as you left them.

To turn it off, set `"reconnect": false`. The console is then gone after a reload, and you start a new one:

```json
"SAS.connectionProfiles": {
  "activeProfile": "viyaServer",
  "profiles": {
    "viyaServer": {
      "connectionType": "rest",
      "endpoint": "https://example.sas.com",
      "reconnect": false
    }
  }
}
```

- The console attaches only to the compute session it ran before. If the server has ended that session, because it was idle longer than the server allows while Positron was closed, the console starts a new one and says so.
- Code that was running when the window reloaded keeps running. New code runs after it.
- Restarting the console or ending it deletes the compute session, as usual.
- While Positron is closed, nothing keeps the compute session alive. The server's inactivity timeout, which your SAS administrator sets, decides how long it survives.
- The same setting makes the sidebar views reconnect to their own session.

## Sign In with Posit Workbench

When running in Posit Workbench with a SAS Viya OAuth integration configured by your administrator, the extension can use the SAS Viya token that Posit Workbench already manages for you, so you do not sign in to SAS Viya a second time. Your administrator sets this up as a custom OAuth integration in Posit Workbench, and you sign in to it once from the Posit Workbench homepage (Managed Credentials).

Workbench offers two kinds of SAS Viya integration. The built-in **SAS Viya (managed)** integration (**Managed Credentials**, **SAS Viya**) puts the token in a file for each session and names the server in two environment variables, `SAS_VIYA_TOKEN_FILE` and `SAS_VIYA_URL`; the extension reads that file when `SAS_VIYA_URL` is the `endpoint` of the profile, and again before the token expires. A custom OAuth integration (**Custom OAuth**) is found through Workbench, as described below. The token of the managed integration carries the scopes `openid` and `sas-compute.user_impersonation`; SAS Viya accepted it for the identities, folders and compute services.

Two optional profile settings control this:

| Name                   | Description                                                           | Additional Notes                                                                                        |
| ---------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `authentication`       | How to sign in to SAS Viya: `"auto"`, `"workbench"`, or `"sasLogon"`. | Defaults to `"auto"`.                                                                                   |
| `workbenchIntegration` | GUID of the Posit Workbench OAuth integration to use.                 | Only needed when several integrations point at the same SAS Viya server. Ask your administrator for it. With a GUID, the token file of the managed integration is not used. |

- `"auto"`: in Posit Workbench, use the managed integration's token file, or else the OAuth integration whose token URL is the `SASLogon/oauth/token` URL of `endpoint` (or the integration set in `workbenchIntegration`). If you have not signed in to that integration yet, a message asks you to sign in to it in Posit Workbench, with the option to sign in with SAS Logon instead. Outside Posit Workbench, or when no integration matches, the extension signs in with SAS Logon as before.
- `"workbench"`: always use the Posit Workbench OAuth integration. If none is available, connecting fails with an error that explains why.
- `"sasLogon"`: always sign in with SAS Logon in the browser.

With a Posit Workbench token, the extension keeps the token in memory only and gets a fresh one from Posit Workbench before it expires. Signing out from the Accounts menu stops the extension from using the token until you sign in again; it does not sign you out of the integration in Posit Workbench.

```json
{
  "connectionType": "rest",
  "endpoint": "https://example.sas.com",
  "authentication": "auto"
}
```

## Sign In Without Copying the Code

With the built-in client (`vscode`), SAS Logon ends the browser sign-in on a page that shows an authorization code, and you copy it into the box that Positron opens. A client whose redirect address is the extension skips that step: SAS Logon sends the browser to `positron://posit.positron-sas`, Positron opens, and the extension takes the code itself.

Ask your SAS administrator to register a client like this (the SAS Logon client API, `POST /SASLogon/oauth/clients`):

| Setting                  | Value                                                                  |
| ------------------------ | ---------------------------------------------------------------------- |
| `authorized_grant_types` | `authorization_code`, `refresh_token`                                  |
| `allowpublic`            | `true` (the extension signs in with PKCE and sends no secret)          |
| client secret            | set explicitly to an **empty string** (see below)                      |
| `redirect_uri`           | `positron://posit.positron-sas`, **and no other address**              |
| `scope`                  | `openid`, `uaa.user`, **without `*`** (see below)                      |
| `autoapprove`            | `true`                                                                 |

Setting `allowpublic` is not enough. SAS Logon only accepts the token request of a client without a secret when the client's secret is an empty string, as it is for the built-in `vscode` client. A client created without any secret answers the extension's token request with `401 invalid_client` ("Missing credentials"), even though the browser part of the sign-in worked. Create the client with `"client_secret": ""`, or set it afterwards with `PUT /SASLogon/oauth/clients/<id>/secret` and the body `{"secret": ""}`. To check, send a token request for a made-up code (`grant_type=authorization_code`, `code=x`, a `code_verifier` and the `client_id`, with an empty `client_secret`): a working client answers `400 invalid_grant`, and a client that is not public answers `401`.

Leave `*` out of the scopes. With `*`, the client also requests the assumable group `SASAdministrators`, and SAS Logon asks its members to opt in to it on an "Authorize Access" page, once per browser session. That page is a form, and Chrome does not follow the redirect into Positron that the form answers with, because SAS Logon only allows forms to lead back to SAS Logon itself (`form-action 'self'`). The sign-in then hangs until the browser tab is reloaded. Other group memberships still reach the token without `*`. Members of `SASAdministrators` don't get the opt-in with this client; to act as `SASAdministrators`, sign in with the built-in client (remove `clientId`).

The redirect address has to be the only one, because the extension doesn't send a `redirect_uri` and SAS Logon only picks one for a client that has exactly one. Then set `"clientId"` in the connection profile to the new client's id and leave `clientSecret` out. Positron asks once whether the extension may open the link; tick **Do not ask me again for this extension**.

If the client's redirect address is wrong, SAS Logon has nowhere to send the code and the sign-in doesn't finish; remove `clientId` to use the built-in client again. When several Positron windows are open, the link goes to the window that was active last, which is normally the one you signed in from.

## Sign In as Another User

To work as another SAS Viya user, for example an administrator account, run **SAS: Switch User**, click **Switch User** in the tooltip of the status bar item, or open the **...** menu in the title bar of **SAS Content** or **Clinical Repository**. The status bar item and those views show who you are signed in as.

Switching users:

- closes the profile's SAS console and its SAS session, because they belong to the user who signs out (variables and `WORK` tables in it are lost);
- signs you out of SAS Logon in your browser, which also signs you out of other SAS applications in that browser, because SAS Logon keeps its own session and would otherwise sign the same user straight back in;
- when the SAS Logon login page offers a sign-in with an OpenID Connect identity provider, such as Keycloak, Microsoft Entra ID or Okta, also opens the provider's logout page, where you confirm the logout, because the provider keeps a browser session of its own and would otherwise sign the same user back in when you click its button (see [Return to Positron after the identity provider logout](#return-to-positron-after-the-identity-provider-logout)); and
- asks you to sign in again, then starts a console for the new user.

The extension finds the logout page in the provider's OpenID configuration (`/.well-known/openid-configuration`, its `end_session_endpoint`), and for Keycloak falls back to the realm's standard logout address. It has been tested with Keycloak; other providers that publish an `end_session_endpoint` work the same way.

If the browser signs you in as the same user without asking, the extension says so. That happens when an identity provider keeps a browser session that the extension doesn't know how to end: a SAML provider, whose sign-in link leads to SAS Logon itself, or a provider that publishes no logout page, such as Google. Sign out of it in your browser first, then switch again. The **SAS Authentication** output channel logs which logout pages the extension found.

When the provider accepts SAS Logon's logout address as a post logout redirect URI (in Keycloak, the `SASLogon/*` entry that SAS Viya's own client normally has), the switch opens one tab: the provider's logout, which sends the browser on to SAS Logon's logout. You confirm once. Otherwise it opens two tabs, one for each logout, and you confirm in both; the **SAS Authentication** output channel then logs that the provider does not accept the address. Close the tabs that the switch opened, and any earlier sign-in page, before you sign in. The provider ties a sign-in page to your browser session, so an old tab that is still open makes the sign-in fail (Keycloak logs `RESTART_AUTHENTICATION_ERROR`, `already_logged_in`), and you switch again.

If the user is signed in to Posit Workbench through Keycloak with SAML, the Keycloak client of Workbench must not use front-channel logout. Workbench doesn't answer SAML logout requests, so the provider's logout never finishes, the single sign-on session survives and the next sign-in is silent. Turn off **Front channel logout** on that client and leave its **Master SAML Processing URL** empty. The Keycloak log then no longer shows `Some clients have not been logged out`.

### Return to Positron after the identity provider logout

Without further setup, you come back to Positron yourself after you confirm the logout, and click **Sign In**. To make Positron continue by itself, an administrator of the identity provider registers the address of Positron as a post logout redirect URI of the client that SAS Logon uses for the provider, the client named (`client_id`) in the provider's sign-in link on the SAS Logon login page. In Keycloak, that is the client's **Valid post logout redirect URIs** (in the admin console: **Clients**, the client, `sas-viya-logon` in a typical SAS Viya deployment, **Settings**). The address is:

- Positron on your computer: `positron://posit.positron-sas`. The extension leaves out the window number that Positron adds to this address, so that the logout returns to the window Positron considers active, normally the one you just used.
- Positron inside Posit Workbench: the address that the **SAS Authentication** output channel reports. When you run **SAS: Switch User**, it logs either "The identity provider returns to ... after the logout" or "The identity provider does not accept ... as a post logout redirect URI". The second line contains the exact address to add.

The extension tests this before it opens the browser, so it uses the redirect only when the provider sends the browser straight back to that address, and otherwise asks you to click **Sign In** as before. Providers that first ask which account to sign out, such as Microsoft Entra ID, or that need an ID token for the redirect, such as Okta, fail this test, and you click **Sign In** yourself. The same works for VS Code with `vscode://posit.positron-sas`.

A profile that signs in through Posit Workbench (`"authentication": "workbench"`, or `"auto"` inside Workbench) switches to SAS Logon until you reload the window. The Workbench credentials stay as they are. In Posit Workbench, Positron runs in your browser, and a redirect to `positron://` would open a desktop application that isn't there. So the switch ignores `clientId` and `clientSecret` of the profile and signs in with the built-in client, which shows an authorization code after the sign-in: copy it and paste it into Positron. The profile itself is not changed. To change the user of the Workbench credential itself, sign out of and in to the integration under **Managed Credentials** in Posit Workbench; whether that lets you pick another user depends on your identity provider, because Workbench and SAS Viya may share one single sign-on session that signs the same user in again. Other connection types (SSH, local SAS, IOM, COM) have no account to switch: change the `username` in the profile.

## Context Properties

In SAS Viya environments, SAS administrators have the option to specify the `allowDownload` property on the context definition for the SAS Compute Server. This Boolean property shows or hides the `Download` menu item in these areas:

- Tables in the Libraries pane.

- Files and folders in the SAS Content and SAS Server panes.

- The Results pane.

The following screenshot provides an example context definition setup:

![context definition for allowDownload setting](/images/context-allow-download.png)
