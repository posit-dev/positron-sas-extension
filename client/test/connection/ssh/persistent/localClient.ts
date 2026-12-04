// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Stands in for an SSH server in the persistent session tests: commands that
// ssh2's exec() would run on the server run here, with sh, under a test HOME.
import { ChildProcess, spawn } from "child_process";
import { EventEmitter } from "events";
import { existsSync } from "fs";
import { dirname, join } from "path";
import * as sinon from "sinon";
import { Client } from "ssh2";

/**
 * The command for the fake SAS. The script stays in the source tree (the
 * compiled tests run from client/out), found from the repository root.
 */
const fakeScript = (name: string): string => {
  let dir = __dirname;
  while (!existsSync(join(dir, "package.nls.json"))) {
    dir = dirname(dir);
  }
  return `sh ${join(dir, "client", "test", "connection", "ssh", "persistent", name)}`;
};

export const fakeSas = fakeScript("fakesas.sh");

/** The fake SAS that also speaks the DATA step debugger over stdin. */
export const fakeDebugSas = fakeScript("fakedebugsas.sh");

/** A local process that looks like an ssh2 exec channel. */
class LocalChannel extends EventEmitter {
  readonly stderr = new EventEmitter();
  private _dropped = false;

  constructor(readonly process: ChildProcess) {
    super();
    process.stdout?.on(
      "data",
      (data) => !this._dropped && this.emit("data", data),
    );
    process.stderr?.on(
      "data",
      (data) => !this._dropped && this.stderr.emit("data", data),
    );
    process.stdin?.on("error", () => {});
    process.on("close", (code, signal) => {
      if (!this._dropped) {
        this.emit("close", code, signal ?? undefined);
      }
    });
  }

  write(data: string | Buffer): boolean {
    return this.process.stdin?.write(data) ?? false;
  }
  end(): void {
    this.process.stdin?.end();
  }
  close(): void {
    this.process.kill();
  }
  resume(): void {}

  /**
   * The connection dropped: the channel closes without an exit status, and
   * the command goes on for a while on the server, as after a real drop.
   */
  drop(): void {
    this._dropped = true;
    this.emit("close");
  }
}

/**
 * Makes every ssh2 Client connect at once and run exec() commands locally
 * with HOME set to `home`. drop() simulates a dropped connection.
 */
export class LocalSsh {
  readonly clients: Client[] = [];
  readonly channels = new Map<Client, LocalChannel[]>();

  constructor(
    sandbox: sinon.SinonSandbox,
    private readonly home: string,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const local = this;
    sandbox.stub(Client.prototype, "connect").callsFake(function (
      this: Client,
    ) {
      local.clients.push(this);
      local.channels.set(this, []);
      setImmediate(() => this.emit("ready"));
      return this;
    });
    sandbox.stub(Client.prototype, "exec").callsFake(function (
      this: Client,
      command: string,
      ...args: unknown[]
    ) {
      const callback: unknown = args[args.length - 1];
      const child = spawn("sh", ["-c", command], {
        env: { ...process.env, HOME: local.home },
      });
      const channel = new LocalChannel(child);
      local.channels.get(this)?.push(channel);
      if (typeof callback === "function") {
        callback(undefined, channel);
      }
      return this;
    });
    sandbox.stub(Client.prototype, "end").callsFake(function (this: Client) {
      for (const channel of local.channels.get(this) ?? []) {
        channel.close();
      }
      setImmediate(() => this.emit("close"));
      return this;
    });
  }

  /** The most recent connection. */
  get last(): Client {
    return this.clients[this.clients.length - 1];
  }

  /** Drops a connection: its channels close, their commands keep running. */
  drop(client = this.last): void {
    const channels = this.channels.get(client) ?? [];
    for (const channel of channels) {
      channel.drop();
    }
    client.emit("close");
    // Like sshd some time after the drop, end what the connection ran.
    setTimeout(() => channels.forEach((channel) => channel.close()), 3000);
  }
}
