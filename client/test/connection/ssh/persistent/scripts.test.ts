// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { execFileSync, spawnSync } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import {
  closeCommand,
  isSessionId,
  launchCommand,
  listCommand,
  parseList,
  parseOffset,
  parseStatus,
  sasCommandLine,
  shellQuote,
  statusCommand,
  wrapperScript,
} from "../../../../src/connection/ssh/persistent/scripts";

const fakeSas = `sh ${resolve(__dirname, "fakesas.sh")}`;

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error("timed out");
    }
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("persistent ssh session scripts", () => {
  it("quotes for sh", () => {
    const value = `it's "$HOME" \`x\` \\ ;`;
    const out = execFileSync("sh", ["-c", `printf '%s' ${shellQuote(value)}`]);
    expect(out.toString()).to.equal(value);
  });

  it("accepts only ids it makes", () => {
    expect(isSessionId("0b6c3f1e-1d2c-4a5b-9e8f-123456789abc")).to.be.true;
    expect(isSessionId("../x")).to.be.false;
    expect(isSessionId("a b")).to.be.false;
    expect(isSessionId("")).to.be.false;
    expect(() => statusCommand("$(rm -rf ~)")).to.throw();
  });

  it("builds the SAS command line as written in the profile", () => {
    expect(sasCommandLine("/opt/sas/sas_u8", ["-memsize", "4G"])).to.equal(
      'env _JAVA_OPTIONS="-Djava.awt.headless=true" /opt/sas/sas_u8 -nodms -noterminal -nosyntaxcheck -linesize max -memsize 4G',
    );
  });

  it("parses the session list", () => {
    const list = parseList(
      [
        'a1\trunning\t{"profile":"P","createdAt":"2026-12-02T10:00:00Z"}',
        "b2\tended\tnot json",
        "../c\trunning\t{}",
        "",
      ].join("\n"),
    );
    expect(list).to.deep.equal([
      {
        id: "a1",
        status: "running",
        meta: { profile: "P", createdAt: "2026-12-02T10:00:00Z" },
      },
      { id: "b2", status: "ended", meta: undefined },
    ]);
  });

  it("parses the reader's offset and the status", () => {
    expect(parseOffset("x\nPOSITRON_SAS_OFFSET 1234\n")).to.equal(1234);
    expect(parseOffset("nothing")).to.be.undefined;
    expect(parseStatus("running\n")).to.equal("running");
    expect(parseStatus("")).to.equal("missing");
  });

  describe("on this machine", function () {
    this.timeout(30_000);
    if (process.platform === "win32") {
      return;
    }
    let home: string;
    const sh = (command: string) =>
      spawnSync("sh", ["-c", command], {
        env: { ...process.env, HOME: home },
      }).stdout.toString();
    const dir = (id: string) => join(home, ".positron-sas", "sessions", id);
    const meta = {
      profile: "It's mine",
      saspath: fakeSas,
      createdAt: "2026-12-02T10:00:00Z",
      client: "laptop",
    };

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "positron-sas-home-"));
    });
    afterEach(() => {
      sh(
        `for p in "$HOME"/.positron-sas/sessions/*/sas.pid; do kill $(cat "$p") 2>/dev/null; done`,
      );
      rmSync(home, { recursive: true, force: true });
    });

    it("starts, lists and closes a session", async () => {
      const id = "s1";
      const out = sh(
        launchCommand(id, meta, wrapperScript(sasCommandLine(fakeSas), 0)),
      );
      expect(out).to.include("started");
      await until(() => sh(statusCommand(id)).trim() === "running");

      expect(parseList(sh(listCommand()))).to.deep.equal([
        { id, status: "running", meta },
      ]);

      sh(closeCommand(id));
      await until(() => !existsSync(dir(id)));
      expect(sh(statusCommand(id)).trim()).to.equal("missing");
    });

    it("records SAS's exit code", async () => {
      const id = "s2";
      sh(launchCommand(id, meta, wrapperScript("sh -c 'exit 4'", 0)));
      await until(() => existsSync(join(dir(id), "exitcode")));
      expect(readFileSync(join(dir(id), "exitcode"), "utf8").trim()).to.equal(
        "4",
      );
      expect(sh(statusCommand(id)).trim()).to.equal("ended");
      expect(existsSync(join(dir(id), "in"))).to.be.false;
    });

    it("ends a session without a client after the idle timeout", async () => {
      const id = "s3";
      sh(launchCommand(id, meta, wrapperScript(sasCommandLine(fakeSas), 2, 1)));
      await until(() => existsSync(join(dir(id), "exitcode")), 15_000);
      expect(readFileSync(join(dir(id), "out.log"), "utf8")).to.include(
        "No client for 2 minutes",
      );
    });

    it("keeps a session with a heartbeat", async () => {
      const id = "s4";
      sh(launchCommand(id, meta, wrapperScript(sasCommandLine(fakeSas), 2, 1)));
      for (let i = 0; i < 8; i++) {
        sh(`: > "$HOME/.positron-sas/sessions/${id}/heartbeat"`);
        await new Promise((r) => setTimeout(r, 500));
      }
      expect(sh(statusCommand(id)).trim()).to.equal("running");
    });

    it("terminates a busy session when forced", async () => {
      const id = "s5";
      sh(launchCommand(id, meta, wrapperScript(sasCommandLine(fakeSas), 0)));
      await until(() => sh(statusCommand(id)).trim() === "running");
      sh(`printf '%%sleep 30;\\n' > "$HOME/.positron-sas/sessions/${id}/in"`);
      sh(closeCommand(id, true, 1));
      await until(() => !existsSync(dir(id)), 10_000);
    });
  });
});
