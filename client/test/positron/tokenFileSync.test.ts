// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { removeViyaTokenFile } from "../../src/positron/saspyToken";
import {
  TOKEN_REFRESH_LEAD_SECONDS,
  TokenFileSync,
} from "../../src/positron/tokenFileSync";

/** An unsigned JWT with the given expiry, for the expiry the file records. */
function jwt(exp: number | undefined, extra = ""): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(exp === undefined ? {} : { exp })}.${extra}`;
}

describe("TokenFileSync", () => {
  let dir: string;
  let file: string;
  let clock: number;
  let sync: TokenFileSync;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "token-sync-"));
    file = path.join(dir, ".positron-sas", "viya-token.json");
    clock = 1_000_000;
    sync = new TokenFileSync(file, () => clock);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));

  it("writes a private file with the access token and its expiry only", () => {
    const token = jwt(clock + 3600);
    expect(sync.update("https://viya.example.com/", token)).to.equal(true);
    expect(saved()).to.deep.equal({
      endpoint: "https://viya.example.com",
      access_token: token,
      expires_at: clock + 3600,
    });
    expect(fs.statSync(file).mode & 0o777).to.equal(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).to.equal(0o700);
  });

  it("does not write the same token for the same server again", () => {
    const token = jwt(clock + 3600);
    expect(sync.update("https://v", token)).to.equal(true);
    expect(sync.update("https://v/", token)).to.equal(false);
    expect(sync.update("https://v", jwt(clock + 7200))).to.equal(true);
    expect(saved().expires_at).to.equal(clock + 7200);
    expect(sync.update("https://other", jwt(clock + 7200))).to.equal(true);
    expect(saved().endpoint).to.equal("https://other");
  });

  it("asks for a new session when the token is about to expire", () => {
    expect(sync.due()).to.equal(true);
    sync.update("https://v", jwt(clock + 3600));
    expect(sync.due()).to.equal(false);
    clock += 3600 - TOKEN_REFRESH_LEAD_SECONDS - 1;
    expect(sync.due()).to.equal(false);
    clock += 2;
    expect(sync.due()).to.equal(true);
  });

  it("looks again after a while at a token with no known expiry", () => {
    sync.update("https://v", "not-a-jwt");
    expect(saved()).not.to.have.property("expires_at");
    expect(sync.due()).to.equal(false);
    clock += 301;
    expect(sync.due()).to.equal(true);
  });

  it("deletes the file it wrote, and any file when not told otherwise", () => {
    sync.update("https://v", jwt(clock + 3600));
    expect(sync.clear({ onlyIfWritten: true })).to.equal(true);
    expect(fs.existsSync(file)).to.equal(false);
    expect(sync.due()).to.equal(true);
    expect(sync.clear()).to.equal(false);
  });

  it("leaves a file it did not write, such as one from the export command", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    expect(sync.clear({ onlyIfWritten: true })).to.equal(false);
    expect(fs.existsSync(file)).to.equal(true);
    // While signed out and the setting is on, the file is the keeper's to remove.
    expect(sync.clear()).to.equal(true);
    expect(fs.existsSync(file)).to.equal(false);
  });
});

describe("removeViyaTokenFile", () => {
  it("returns whether there was a file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "token-rm-"));
    try {
      const file = path.join(dir, "viya-token.json");
      expect(removeViyaTokenFile(file)).to.equal(false);
      fs.writeFileSync(file, "{}");
      expect(removeViyaTokenFile(file)).to.equal(true);
      expect(fs.existsSync(file)).to.equal(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
