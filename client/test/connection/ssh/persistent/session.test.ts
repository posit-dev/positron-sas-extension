// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A persistent SSH session end to end, against a fake SAS: the "server" is
// this machine (see localClient.ts), so the shell scripts really run.
import { expect } from "chai";
import { execFileSync } from "child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import * as sinon from "sinon";

import { LogLine } from "../../../../src/connection";
import { SSHSession } from "../../../../src/connection/ssh";
import { assertThrowsAsync } from "../../../utils";
import { LocalSsh } from "./localClient";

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

describe("persistent ssh session", function () {
  this.timeout(30_000);
  if (process.platform === "win32") {
    return;
  }

  let sandbox: sinon.SinonSandbox;
  let home: string;
  let ssh: LocalSsh;
  const sessions: SSHSession[] = [];

  const sessionsDir = () => join(home, ".positron-sas", "sessions");

  const newSession = (attachTo?: string) => {
    const session = new SSHSession({
      host: "host",
      username: "user",
      port: 22,
      saspath: fakeSas,
      persistent: true,
      persistentIdleTimeout: 0,
      attachTo,
      profileName: "Test",
    });
    sessions.push(session);
    return session;
  };

  const logOf = (session: SSHSession) => {
    const log: LogLine[] = [];
    session.onExecutionLogFn = (lines) => log.push(...lines);
    session.onSessionLogFn = (lines) => log.push(...lines);
    return log;
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    home = mkdtempSync(join(tmpdir(), "positron-sas-home-"));
    ssh = new LocalSsh(sandbox, home);
  });

  afterEach(async () => {
    for (const session of sessions.splice(0)) {
      await Promise.resolve(session.close()).catch(() => {});
    }
    // End any fake SAS left over.
    if (existsSync(sessionsDir())) {
      for (const id of readdirSync(sessionsDir())) {
        try {
          execFileSync(
            "sh",
            [
              "-c",
              `kill $(cat '${join(sessionsDir(), id, "sas.pid")}' 2>/dev/null) 2>/dev/null`,
            ],
            { stdio: "ignore" },
          );
        } catch {
          // already ended
        }
      }
    }
    sandbox.restore();
    rmSync(home, { recursive: true, force: true });
  });

  it("starts SAS on the server and runs code", async () => {
    const session = newSession();
    const log = logOf(session);
    await session.setup(true);

    const id = session.persistentSessionId();
    expect(id).to.be.a("string");
    expect(existsSync(join(sessionsDir(), id, "out.log"))).to.be.true;

    await session.run("%put HELLO;");
    expect(log.map((l) => l.line)).to.include("HELLO");
  });

  it("goes on with a run after the connection drops", async () => {
    const session = newSession();
    const log = logOf(session);
    await session.setup(true);

    const run = session.run("%sleep 2;\n%put AFTER;");
    await new Promise((r) => setTimeout(r, 300));
    ssh.drop();

    await run;
    const lines = log.map((l) => l.line);
    expect(lines).to.include("AFTER");
    expect(lines.some((l) => l.includes("Reconnected"))).to.be.true;
    // The output read before the drop isn't read again.
    expect(lines.filter((l) => l === "AFTER")).to.have.length(1);

    // The session goes on.
    await session.run("%put AGAIN;");
    expect(log.map((l) => l.line)).to.include("AGAIN");
  });

  it("sends code run while disconnected once connected again", async () => {
    const session = newSession();
    const log = logOf(session);
    await session.setup(true);

    ssh.drop();
    await session.run("%put QUEUED;");
    expect(log.map((l) => l.line)).to.include("QUEUED");
  });

  it("attaches to a running session, which the first client lets go", async () => {
    const first = newSession();
    logOf(first);
    await first.setup(true);
    await first.run("%put FIRST;");
    const id = first.persistentSessionId();

    const second = newSession(id);
    const log = logOf(second);
    await second.setup(true);
    await second.run("%put SECOND;");
    expect(log.map((l) => l.line)).to.include("SECOND");
    // Only the new output: what the first client read isn't shown again.
    expect(log.map((l) => l.line)).not.to.include("FIRST");

    await assertThrowsAsync(
      () => first.run("%put NO;"),
      "attached from somewhere else",
    );
  });

  it("attaches while SAS still runs code from before", async () => {
    const first = newSession();
    logOf(first);
    await first.setup(true);
    await first.run("%put READY;"); // WORK and the encoding are saved
    const firstRun = first.run("%sleep 2;\n%put OLD;");
    firstRun.catch(() => {});
    await new Promise((r) => setTimeout(r, 300));

    const second = newSession(first.persistentSessionId());
    const log = logOf(second);
    await second.setup(true);
    // The first client's run ends first; that is not this run's end.
    await second.run("%put NEW;");
    const lines = log.map((l) => l.line);
    expect(lines).to.include("NEW");
    expect(lines).not.to.include("OLD");
    await second.run("%put NEXT;");
    expect(log.map((l) => l.line)).to.include("NEXT");
  });

  it("removes the session on the server when closed", async () => {
    const session = newSession();
    logOf(session);
    await session.setup(true);
    const dir = join(sessionsDir(), session.persistentSessionId());

    await session.close();
    sessions.splice(sessions.indexOf(session), 1);
    await until(() => !existsSync(dir));
  });

  it("fails a run when SAS ends on the server", async () => {
    const session = newSession();
    logOf(session);
    await session.setup(true);

    await assertThrowsAsync(
      () => session.run("endsas;"),
      "The SAS session on the server ended",
    );
  });

  it("refuses to attach to a session that is gone", async () => {
    const session = newSession("0123456789abcdef");
    await assertThrowsAsync(() => session.setup(true), "is no longer running");
  });
});
