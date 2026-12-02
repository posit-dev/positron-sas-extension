// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { userInfo } from "os";
import { ConnectConfig } from "ssh2";

import { sshConnectConfig } from "../../../src/connection/ssh/connect";
import {
  localUsername,
  sshUsername,
} from "../../../src/connection/ssh/defaults";

describe("SSH profile defaults", () => {
  it("signs in as the local user without a username, as ssh does", () => {
    expect(localUsername()).to.equal(userInfo().username);
    expect(sshUsername({})).to.equal(userInfo().username);
    expect(sshUsername({ username: "  " })).to.equal(userInfo().username);
    expect(sshUsername({ username: "sasdemo" })).to.equal("sasdemo");
  });

  it("connects on port 22 as the local user", () => {
    const config: ConnectConfig = sshConnectConfig({ host: "h" }, () => {});
    expect(config).to.include({
      host: "h",
      port: 22,
      username: userInfo().username,
    });
    expect(
      sshConnectConfig(
        { host: "h", port: 2222, username: "sasdemo" },
        () => {},
      ),
    ).to.include({ port: 2222, username: "sasdemo" });
  });
});
