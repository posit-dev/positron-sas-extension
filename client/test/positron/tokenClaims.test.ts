// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  isSasAdministratorToken,
  viyaHeader,
} from "../../src/components/effectiveUser";
import { tokenClaim } from "../../src/components/tokenClaims";

const jwt = (claims: object): string =>
  `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;

describe("tokenClaim", () => {
  it("reads an array claim", () => {
    const token = jwt({ authorities: ["A", 1, "B"] });
    expect(tokenClaim(token, "authorities")).to.deep.equal(["A", "B"]);
  });

  it("splits a space-separated string claim only when asked", () => {
    const token = jwt({ scope: "openid  uaa.user" });
    expect(tokenClaim(token, "scope", { splitString: true })).to.deep.equal([
      "openid",
      "uaa.user",
    ]);
    expect(tokenClaim(token, "scope")).to.deep.equal([]);
  });

  it("reads SASAdministrators from a string scope too", () => {
    expect(
      isSasAdministratorToken(jwt({ scope: "openid SASAdministrators" })),
    ).to.equal(true);
  });

  it("is empty for a missing claim, an opaque token or no token", () => {
    expect(tokenClaim(jwt({}), "scope")).to.deep.equal([]);
    expect(tokenClaim("opaque-token", "scope")).to.deep.equal([]);
    expect(tokenClaim("a.%%%.b", "scope")).to.deep.equal([]);
    expect(tokenClaim(undefined, "scope")).to.deep.equal([]);
  });
});

describe("SAS administrator", () => {
  it("needs SASAdministrators among the token's scopes", () => {
    expect(
      isSasAdministratorToken(
        jwt({ scope: ["openid", "SASAdministrators"], authorities: [] }),
      ),
    ).to.equal(true);
    // Membership alone (authorities) is not opting in.
    expect(
      isSasAdministratorToken(
        jwt({ scope: ["openid"], authorities: ["SASAdministrators"] }),
      ),
    ).to.equal(false);
    expect(isSasAdministratorToken(undefined)).to.equal(false);
  });

  it("marks the header of the Viya views", () => {
    expect(viyaHeader({ account: { user: "michael" } })).to.equal("michael");
    expect(
      viyaHeader({ account: { user: "michael", sasAdministrator: true } }),
    ).to.equal("michael · SAS Administrator");
    expect(
      viyaHeader(
        { account: { user: "michael", sasAdministrator: true } },
        "Admin",
      ),
    ).to.equal("michael · Admin");
    expect(viyaHeader(undefined)).to.equal(undefined);
  });
});
