// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as sinon from "sinon";
import { AuthenticationType } from "ssh2";

import { AuthHandler } from "../../../src/connection/ssh/auth";
import { sshConnectConfig } from "../../../src/connection/ssh/connect";
import {
  KeyAttempts,
  agentSocket,
  defaultKeyFiles,
  publicKeyAttempts,
  publicKeyAuth,
} from "../../../src/connection/ssh/keys";

describe("SSH public keys to try", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "positron-sas-keys-"));
    mkdirSync(join(home, ".ssh"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("finds the default key files that exist, newest types first", () => {
    writeFileSync(join(home, ".ssh", "id_rsa"), "");
    writeFileSync(join(home, ".ssh", "id_ed25519"), "");
    writeFileSync(join(home, ".ssh", "id_dsa"), "");
    expect(defaultKeyFiles(home)).to.eql([
      join(home, ".ssh", "id_ed25519"),
      join(home, ".ssh", "id_rsa"),
    ]);
  });

  it("tries only the profile's key file when it names one", () => {
    expect(
      publicKeyAttempts({ privateKeyFilePath: "/k" }, "/agent", () => ["/d"]),
    ).to.eql([{ type: "file", path: "/k", configured: true }]);
  });

  it("tries the agent, then the default key files, without one", () => {
    expect(publicKeyAttempts({}, "/agent", () => ["/a", "/b"])).to.eql([
      { type: "agent" },
      { type: "file", path: "/a", configured: false },
      { type: "file", path: "/b", configured: false },
    ]);
    expect(publicKeyAttempts({}, "", () => [])).to.eql([]);
  });

  it("skips an agent socket that is gone, except on Windows", () => {
    expect(agentSocket("")).to.equal(undefined);
    expect(agentSocket("/gone", () => false, false)).to.equal(undefined);
    expect(agentSocket("/here", () => true, false)).to.equal("/here");
    const pipe = "//./pipe/openssh-ssh-agent";
    expect(agentSocket(pipe, () => false, true)).to.equal(pipe);
  });

  it("hands out one attempt per call, and starts over", () => {
    const keys = new KeyAttempts(() =>
      publicKeyAttempts({}, "/agent", () => ["/a"]),
    );
    expect(keys.next()).to.eql({ attempt: { type: "agent" }, more: true });
    expect(keys.next()).to.eql({
      attempt: { type: "file", path: "/a", configured: false },
      more: false,
    });
    expect(keys.next()).to.eql({ attempt: undefined, more: false });
    keys.reset();
    expect(keys.next().attempt).to.eql({ type: "agent" });
  });

  it("skips a default key file it can't use, but not the profile's", async () => {
    const handler = new AuthHandler();
    sinon
      .stub(handler, "privateKeyAuth")
      .rejects(new Error("Unsupported key format"));
    expect(
      await publicKeyAuth(
        { type: "file", path: "/a", configured: false },
        "me",
        handler,
      ),
    ).to.equal(undefined);
    try {
      await publicKeyAuth(
        { type: "file", path: "/k", configured: true },
        "me",
        handler,
      );
      expect.fail("used a broken key file");
    } catch (error) {
      expect(String(error)).to.contain("Unsupported key format");
    }
    expect(await publicKeyAuth(undefined, "me", handler)).to.equal(undefined);
  });

  it("signs in with the agent, then a default key file, then a password", async () => {
    const saved = { home: process.env.HOME, sock: process.env.SSH_AUTH_SOCK };
    process.env.HOME = home;
    // The agent's socket must exist; the stubbed agent never opens it.
    process.env.SSH_AUTH_SOCK = join(home, "agent.sock");
    writeFileSync(join(home, "agent.sock"), "");
    const keyFile = join(home, ".ssh", "id_ecdsa");
    writeFileSync(keyFile, "");
    try {
      const handler = new AuthHandler();
      const agent = sinon.stub(handler, "sshAgentAuth").returns({
        type: "agent",
        agent: "/agent",
        username: "me",
      });
      const key = sinon.stub(handler, "privateKeyAuth").resolves({
        type: "publickey",
        key: "parsed",
        username: "me",
      });
      const password = sinon.stub(handler, "passwordAuth").resolves({
        type: "password",
        password: "pw",
        username: "me",
      });
      const { authHandler } = sshConnectConfig(
        { host: "h", username: "me" },
        () => {},
        handler,
      );
      if (typeof authHandler !== "function") {
        expect.fail("no auth handler");
      }
      // ssh2 calls the handler once per attempt, with the methods the
      // server still allows.
      const ask = (authsLeft: AuthenticationType[] | null) =>
        new Promise((resolve) => {
          void authHandler(authsLeft, false, resolve);
        });
      expect(await ask(null)).to.include({ type: "none" });
      const methods: AuthenticationType[] = ["publickey", "password"];
      expect(await ask(methods)).to.include({ type: "agent" });
      expect(await ask(methods)).to.include({ type: "publickey" });
      expect(key.firstCall.args[0]).to.equal(keyFile);
      expect(await ask(methods)).to.include({ type: "password" });
      expect(agent.calledOnce && password.calledOnce).to.be.true;

      // A new connection tries the keys again.
      expect(await ask(null)).to.include({ type: "none" });
      expect(await ask(methods)).to.include({ type: "agent" });
    } finally {
      process.env.HOME = saved.home;
      if (saved.sock === undefined) {
        delete process.env.SSH_AUTH_SOCK;
      } else {
        process.env.SSH_AUTH_SOCK = saved.sock;
      }
    }
  });
});
