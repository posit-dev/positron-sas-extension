// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  discoveryUrls,
  identityProviderLinks,
  keycloakLogoutUrl,
  logoutFromDiscovery,
  logoutUrl,
  postLogoutReturnUri,
  profileForSasLogon,
  redirectAccepted,
  returnedFromLogout,
  sameAccount,
  switchConsequences,
  withPostLogoutRedirect,
  workbenchHomeUrl,
} from "../../src/components/switchUser";

describe("switch user", () => {
  it("signs in with the built-in client where a redirect to Positron can't arrive", () => {
    const profile = {
      endpoint: "https://viya.example.com",
      clientId: "vscode-positron",
      clientSecret: "",
    };
    const used = profileForSasLogon(profile, { browser: true });
    expect(used.endpoint).to.equal("https://viya.example.com");
    expect(used.clientId).to.equal(undefined);
    expect(used.clientSecret).to.equal(undefined);
    // A computer keeps the client; the profile itself is not changed.
    expect(profileForSasLogon(profile, { browser: false })).to.equal(profile);
    expect(profile.clientId).to.equal("vscode-positron");
  });

  it("tells a Workbench token user how the switch goes", () => {
    const lines = (workbenchToken: boolean) =>
      switchConsequences({ workbenchToken, runningConsole: false });
    expect(
      lines(true).filter((l) => l.includes("Managed Credentials")),
    ).to.have.length(1);
    expect(
      lines(true).filter((l) => l.includes("Use SAS Logon")),
    ).to.have.length(1);
    expect(lines(false).filter((l) => l.includes("Workbench"))).to.have.length(
      0,
    );
  });

  it("names the integration to sign in to", () => {
    const text = (signedIn: boolean) =>
      switchConsequences({
        workbenchToken: true,
        workbenchIntegration: { label: "SAS Viya", signedIn },
        runningConsole: false,
      }).join("\n");
    expect(text(true)).to.contain('sign out of "SAS Viya"');
    expect(text(false)).to.contain('sign in to "SAS Viya"');
    expect(text(false)).to.not.contain("sign out of");
  });

  it("finds the Workbench homepage from a proxied address", () => {
    expect(
      workbenchHomeUrl("https://posit.example.com/s/ab12/p/3f9c/"),
    ).to.equal("https://posit.example.com/");
    expect(
      workbenchHomeUrl("https://posit.example.com:8443/s/x/p/1/"),
    ).to.equal("https://posit.example.com:8443/");
    // Not proxied: Positron on a computer, or something that isn't a web page.
    expect(workbenchHomeUrl("http://localhost:8787/")).to.equal(undefined);
    expect(workbenchHomeUrl("http://127.0.0.1:8787/")).to.equal(undefined);
    expect(workbenchHomeUrl("not a url")).to.equal(undefined);
  });

  it("builds the SASLogon logout URL", () => {
    expect(logoutUrl("https://viya.example.com")).to.equal(
      "https://viya.example.com/SASLogon/logout.do",
    );
    expect(logoutUrl("https://viya.example.com/")).to.equal(
      "https://viya.example.com/SASLogon/logout.do",
    );
  });

  it("compares sign-ins by user id without regard to case", () => {
    expect(sameAccount("Alice", "alice ")).to.equal(true);
    expect(sameAccount("alice", "bob")).to.equal(false);
    // Without a user before the switch there is nothing to warn about.
    expect(sameAccount(undefined, "alice")).to.equal(false);
    expect(sameAccount("alice", undefined)).to.equal(false);
  });

  it("lists what the switch does", () => {
    expect(
      switchConsequences({ workbenchToken: false, runningConsole: false }),
    ).to.have.length(2);
    const all = switchConsequences({
      workbenchToken: true,
      runningConsole: true,
    });
    expect(all).to.have.length(5);
    expect(all[0]).to.match(/console is closed/);
    expect(all[3]).to.match(/Posit Workbench/);
    expect(all[4]).to.match(/Use SAS Logon/);
  });

  it("translates through the function it is given", () => {
    const lines = switchConsequences({
      workbenchToken: false,
      runningConsole: false,
      t: (m) => `<${m}>`,
    });
    expect(lines.every((l) => l.startsWith("<"))).to.equal(true);
  });

  describe("identity provider logout", () => {
    const keycloakLink =
      '<a href="https://keycloak.example.com/realms/pharma/protocol/openid-connect/auth?client_id=sas-viya-logon&amp;response_type=code&amp;redirect_uri=https%3A%2F%2Fviya.example.com%2FSASLogon%2Flogin%2Fcallback%2Fkeycloak&amp;state=abc" class="url">Sign in with Keycloak</a>';

    const keycloakAuth =
      "https://keycloak.example.com/realms/pharma/protocol/openid-connect/auth";
    const linkOf = (html: string) =>
      identityProviderLinks(html).map((url) => `${url.origin}${url.pathname}`);

    it("finds the sign-in links of OIDC providers on the login page", () => {
      const entra =
        '<a href="https://login.microsoftonline.com/t1/oauth2/v2.0/authorize?client_id=c&amp;response_type=code">Entra</a>';
      const html = `<html><a href="/SASLogon/login">Sign in</a>${keycloakLink}${entra}</html>`;
      expect(linkOf(html)).to.deep.equal([
        keycloakAuth,
        "https://login.microsoftonline.com/t1/oauth2/v2.0/authorize",
      ]);
      expect(
        identityProviderLinks(keycloakLink)[0].searchParams.get("client_id"),
      ).to.equal("sas-viya-logon");
    });

    it("lists each provider once", () => {
      expect(identityProviderLinks(keycloakLink + keycloakLink)).to.have.length(
        1,
      );
    });

    it("finds none on a page without such a link", () => {
      expect(identityProviderLinks("")).to.deep.equal([]);
      expect(
        identityProviderLinks(
          '<a href="/SASLogon/login">x</a><a href="not a url">y</a><a href="javascript:void(0)">z</a>' +
            // A SAML provider's link leads to SASLogon, without client_id.
            '<a href="https://viya.example.com/SASLogon/saml/discovery?idp=x">s</a>' +
            '<a href="https://example.com/help?client_id=c">h</a>',
        ),
      ).to.deep.equal([]);
    });

    it("ignores other schemes", () => {
      expect(
        identityProviderLinks(
          '<a href="ftp://h/realms/r/protocol/openid-connect/auth?client_id=c&response_type=code">x</a>',
        ),
      ).to.deep.equal([]);
    });

    it("looks for the discovery document at the issuer", () => {
      const at = (link: string) => discoveryUrls(new URL(link));
      expect(at(`${keycloakAuth}?client_id=c`)[2]).to.equal(
        "https://keycloak.example.com/realms/pharma/.well-known/openid-configuration",
      );
      expect(
        at("https://login.microsoftonline.com/t1/oauth2/v2.0/authorize")[0],
      ).to.equal(
        "https://login.microsoftonline.com/t1/v2.0/.well-known/openid-configuration",
      );
      expect(at("https://dev.okta.com/oauth2/default/v1/authorize")).to.include(
        "https://dev.okta.com/oauth2/default/.well-known/openid-configuration",
      );
      expect(at("https://tenant.auth0.com/authorize")).to.deep.equal([
        "https://tenant.auth0.com/.well-known/openid-configuration",
      ]);
    });

    it("takes the logout page from a discovery document of the link", () => {
      const link = new URL(`${keycloakAuth}?client_id=sas-viya-logon`);
      const document = {
        authorization_endpoint: keycloakAuth,
        end_session_endpoint:
          "https://keycloak.example.com/realms/pharma/protocol/openid-connect/logout",
      };
      expect(logoutFromDiscovery(document, link)).to.equal(
        "https://keycloak.example.com/realms/pharma/protocol/openid-connect/logout?client_id=sas-viya-logon",
      );
      const okta = new URL(
        "https://dev.okta.com/oauth2/default/v1/authorize?client_id=o1&response_type=code",
      );
      expect(
        logoutFromDiscovery(
          {
            authorization_endpoint:
              "https://dev.okta.com/oauth2/default/v1/authorize",
            end_session_endpoint:
              "https://dev.okta.com/oauth2/default/v1/logout",
          },
          okta,
        ),
      ).to.equal("https://dev.okta.com/oauth2/default/v1/logout?client_id=o1");
    });

    it("refuses a discovery document that does not fit", () => {
      const link = new URL(`${keycloakAuth}?client_id=c`);
      // Another issuer on the same host.
      expect(
        logoutFromDiscovery(
          {
            authorization_endpoint:
              "https://keycloak.example.com/realms/other/protocol/openid-connect/auth",
            end_session_endpoint: "https://keycloak.example.com/logout",
          },
          link,
        ),
      ).to.equal(undefined);
      // No logout page (Google), or one that is not a web address.
      expect(
        logoutFromDiscovery({ authorization_endpoint: keycloakAuth }, link),
      ).to.equal(undefined);
      expect(
        logoutFromDiscovery(
          {
            authorization_endpoint: keycloakAuth,
            end_session_endpoint: "file:///etc/passwd",
          },
          link,
        ),
      ).to.equal(undefined);
      expect(logoutFromDiscovery("<html>", link)).to.equal(undefined);
      expect(logoutFromDiscovery(null, link)).to.equal(undefined);
    });

    it("derives Keycloak's logout page when discovery fails", () => {
      expect(
        keycloakLogoutUrl(identityProviderLinks(keycloakLink)[0]),
      ).to.equal(
        "https://keycloak.example.com/realms/pharma/protocol/openid-connect/logout?client_id=sas-viya-logon",
      );
      expect(
        keycloakLogoutUrl(
          new URL("https://tenant.auth0.com/authorize?client_id=c"),
        ),
      ).to.equal(undefined);
    });

    it("tells the user which hosts it opens", () => {
      const lines = switchConsequences({
        workbenchToken: false,
        runningConsole: false,
        identityProviders: ["keycloak.example.com"],
      });
      expect(lines.join("\n")).to.include("keycloak.example.com");
    });
  });

  describe("return to Positron", () => {
    const logout =
      "https://keycloak.example.com/realms/pharma/protocol/openid-connect/logout?client_id=sas-viya-logon";

    it("adds the redirect address and state to the logout URL", () => {
      const url = new URL(
        withPostLogoutRedirect(logout, "positron://posit.positron-sas", "s1"),
      );
      expect(url.searchParams.get("client_id")).to.equal("sas-viya-logon");
      expect(url.searchParams.get("post_logout_redirect_uri")).to.equal(
        "positron://posit.positron-sas",
      );
      expect(url.searchParams.get("state")).to.equal("s1");
    });

    it("accepts a redirect to the address and refuses a 400", () => {
      const cb = "positron://posit.positron-sas";
      expect(redirectAccepted(302, `${cb}?state=probe`, cb)).to.equal(true);
      expect(redirectAccepted(400, undefined, cb)).to.equal(false);
      // Keycloak normalises the address: a slash before the query, and state.
      expect(
        redirectAccepted(
          302,
          "positron://posit.positron-sas/?windowId=6&state=probe",
          "positron://posit.positron-sas?windowId=6",
        ),
      ).to.equal(true);
      // The window number must come back, or the wrong window would answer.
      expect(
        redirectAccepted(
          302,
          "positron://posit.positron-sas/?windowId=7&state=probe",
          "positron://posit.positron-sas?windowId=6",
        ),
      ).to.equal(false);
      expect(
        redirectAccepted(
          302,
          "positron://other.host/?windowId=6",
          "positron://posit.positron-sas?windowId=6",
        ),
      ).to.equal(false);
      expect(redirectAccepted(302, "not a url", cb)).to.equal(false);
      // A redirect somewhere else, such as an error page, is not acceptance.
      expect(redirectAccepted(302, "https://other.example.com/", cb)).to.equal(
        false,
      );
      expect(redirectAccepted(200, cb, cb)).to.equal(false);
    });

    it("recognises the return by its state", () => {
      expect(returnedFromLogout("state=abc", "abc")).to.equal(true);
      expect(returnedFromLogout("state=other", "abc")).to.equal(false);
      expect(returnedFromLogout("", "abc")).to.equal(false);
      expect(returnedFromLogout("code=1&state=abc", "abc")).to.equal(true);
    });

    it("says that Positron continues by itself", () => {
      const lines = switchConsequences({
        workbenchToken: false,
        runningConsole: false,
        identityProviders: ["keycloak.example.com"],
        returnsToPositron: true,
      });
      expect(lines.join("\n")).to.include("Positron continues the sign-in");
    });

    it("returns to Positron's address without its window number", () => {
      expect(
        postLogoutReturnUri("positron://posit.positron-sas?windowId=6"),
      ).to.equal("positron://posit.positron-sas");
      expect(postLogoutReturnUri("positron://posit.positron-sas")).to.equal(
        "positron://posit.positron-sas",
      );
    });

    it("gives up when the address still has a query or fragment", () => {
      expect(
        postLogoutReturnUri("https://wb.example.com/s/abc?windowId=2&x=1"),
      ).to.equal(undefined);
      expect(postLogoutReturnUri("positron://h#frag")).to.equal(undefined);
      expect(postLogoutReturnUri("not a url")).to.equal(undefined);
    });
  });
});
