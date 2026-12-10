// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  identityProviderLogoutUrls,
  logoutUrl,
  postLogoutReturnUri,
  redirectAccepted,
  returnedFromLogout,
  sameAccount,
  switchConsequences,
  withPostLogoutRedirect,
} from "../../src/components/switchUser";

describe("switch user", () => {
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
    expect(all).to.have.length(4);
    expect(all[0]).to.match(/console is closed/);
    expect(all[3]).to.match(/Posit Workbench/);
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

    it("derives the Keycloak logout page from the login page", () => {
      const html = `<html><a href="/SASLogon/login">Sign in</a>${keycloakLink}</html>`;
      expect(identityProviderLogoutUrls(html)).to.deep.equal([
        "https://keycloak.example.com/realms/pharma/protocol/openid-connect/logout?client_id=sas-viya-logon",
      ]);
    });

    it("lists each provider once", () => {
      expect(
        identityProviderLogoutUrls(keycloakLink + keycloakLink),
      ).to.have.length(1);
    });

    it("finds none on a page without such a link", () => {
      expect(identityProviderLogoutUrls("")).to.deep.equal([]);
      expect(
        identityProviderLogoutUrls(
          '<a href="/SASLogon/login">x</a><a href="not a url">y</a><a href="javascript:void(0)">z</a>',
        ),
      ).to.deep.equal([]);
    });

    it("ignores other schemes", () => {
      expect(
        identityProviderLogoutUrls(
          '<a href="ftp://h/realms/r/protocol/openid-connect/auth?client_id=c">x</a>',
        ),
      ).to.deep.equal([]);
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
