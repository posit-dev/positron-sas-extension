// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { spawnSync } from "child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir, userInfo } from "os";
import { join } from "path";

import { ConnectionType, SSHProfile } from "../../../src/components/profile";
import { KNOWN_SAS_PATHS } from "../../../src/connection/sasLocations";
import {
  SasNotFoundError,
  clearFoundSasPaths,
  findSasCommand,
  findSasOnServer,
  foundSasPath,
  parseFoundSas,
  serverKey,
  withDetectedSasPath,
  withFoundSasPath,
} from "../../../src/connection/ssh/findSas";

// The command runs in `sh` on the server; run it here under each shell this
// machine has, as `sh`.
const SHELLS = ["/bin/sh", "/bin/dash", "/bin/bash"].filter((sh) =>
  existsSync(sh),
);

describe("finding SAS on an SSH server", function () {
  this.timeout(20_000);
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "positron-sas-findsas-"));
    clearFoundSasPaths();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    clearFoundSasPaths();
  });

  const executable = (path: string, mode = 0o755) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n");
    chmodSync(path, mode);
    return path;
  };

  /** Runs the command as the login shell would, with `sh` being `shell`. */
  const run = (command: string, shell: string, path: string[] = []) => {
    const bin = join(dir, `bin-${shell.replace(/\//g, "_")}`);
    if (!existsSync(bin)) {
      mkdirSync(bin);
      symlinkSync(shell, join(bin, "sh"));
    }
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const result = spawnSync(shell, ["-c", command], {
      encoding: "utf8",
      env: {
        PATH: [bin, ...path, "/usr/bin", "/bin"].join(":"),
        HOME: home,
        SHELL: join(bin, "sh"),
      },
    });
    return { code: result.status, stdout: result.stdout };
  };

  for (const shell of SHELLS) {
    describe(`under ${shell}`, () => {
      it("prints the first known location that is an executable file", () => {
        const notExecutable = executable(join(dir, "a/sas"), 0o644);
        const folder = join(dir, "b/sas");
        mkdirSync(folder, { recursive: true });
        const second = executable(join(dir, "c/sas_u8"));
        const third = executable(join(dir, "d/sas"));
        const { code, stdout } = run(
          findSasCommand([notExecutable, folder, second, third]),
          shell,
        );
        expect(code).to.equal(0);
        expect(parseFoundSas(stdout)).to.equal(second);
      });

      it("takes paths with spaces and quotes", () => {
        const odd = executable(join(dir, "it's here/sas"));
        const { stdout } = run(findSasCommand([odd]), shell);
        expect(parseFoundSas(stdout)).to.equal(odd);
      });

      it("falls back to sas on PATH", () => {
        const onPath = executable(join(dir, "path/sas"));
        const { code, stdout } = run(
          findSasCommand([join(dir, "missing/sas")]),
          shell,
          [join(dir, "path")],
        );
        expect(code).to.equal(0);
        expect(parseFoundSas(stdout)).to.equal(onPath);
      });

      it("uses the PATH of a login shell", () => {
        const loginBin = join(dir, "login");
        const sas = executable(join(loginBin, "sas"));
        mkdirSync(join(dir, "home"), { recursive: true });
        writeFileSync(
          join(dir, "home", ".profile"),
          `echo "welcome"\nPATH="${loginBin}:$PATH"; export PATH\n`,
        );
        const { stdout } = run(findSasCommand([]), shell);
        expect(parseFoundSas(stdout)).to.equal(sas);
      });

      it("fails when there is no SAS", () => {
        const { code, stdout } = run(
          findSasCommand([join(dir, "missing/sas")]),
          shell,
        );
        expect(code).to.equal(1);
        expect(parseFoundSas(stdout)).to.equal(undefined);
      });
    });
  }

  it("looks in the same places as the local profile", () => {
    const command = findSasCommand();
    for (const path of KNOWN_SAS_PATHS) {
      expect(command).to.contain(path);
    }
  });

  const server = { host: "sas.example.com", username: "me" };

  it("looks once per server, and remembers the path", async () => {
    const commands: string[] = [];
    const fake = async (command: string) => {
      commands.push(command);
      return { code: 0, stdout: "welcome\n/opt/sas/bin/sas\n" };
    };
    expect(await findSasOnServer(server, fake)).to.equal("/opt/sas/bin/sas");
    expect(await findSasOnServer({ ...server, port: 22 }, fake)).to.equal(
      "/opt/sas/bin/sas",
    );
    expect(commands).to.have.length(1);
    expect(foundSasPath(server)).to.equal("/opt/sas/bin/sas");
    expect(serverKey(server)).to.equal("me@sas.example.com:22");

    const profile: SSHProfile = {
      connectionType: ConnectionType.SSH,
      ...server,
    };
    expect(withFoundSasPath(profile)).to.include({
      saspath: "/opt/sas/bin/sas",
    });
    expect(withFoundSasPath({ ...profile, saspath: "/mine/sas" })).to.include({
      saspath: "/mine/sas",
    });
    // Without username, the local user signs in.
    expect(serverKey({ host: "h" })).to.equal(`${userInfo().username}@h:22`);
    // Another port is another server.
    expect(foundSasPath({ ...server, port: 2222 })).to.equal(undefined);
  });

  it("looks on the server only for SSH profiles to UNIX without saspath", async () => {
    const withPath: SSHProfile = {
      connectionType: ConnectionType.SSH,
      host: "h",
      saspath: "/mine/sas",
    };
    expect(await withDetectedSasPath(withPath)).to.equal(withPath);
    const windows: SSHProfile = {
      connectionType: ConnectionType.SSH,
      host: "h",
      platform: "windows",
    };
    expect(await withDetectedSasPath(windows)).to.equal(windows);
  });

  it("says where it looked when SAS isn't there", async () => {
    try {
      await findSasOnServer(server, async () => ({ code: 1, stdout: "" }));
      expect.fail("found SAS");
    } catch (error) {
      expect(error).to.be.instanceOf(SasNotFoundError);
      expect(String(error)).to.contain("sas.example.com");
      expect(String(error)).to.contain(KNOWN_SAS_PATHS[0]);
      expect(String(error)).to.contain("saspath");
    }
    expect(foundSasPath(server)).to.equal(undefined);
  });
});
