// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Where a job's commands run: a local shell, or a shell on an SSH server.
import { spawn } from "child_process";
import { Client, ClientChannel } from "ssh2";

import {
  SSHConnectionConfig,
  sshConnectConfig,
} from "../../connection/ssh/connect";

export interface ShellResult {
  code: number | undefined;
  stdout: string;
  stderr: string;
}

export interface Shell {
  /** Runs a command, with `input` on its standard input. */
  run(command: string, input?: string): Promise<ShellResult>;
  dispose(): void;
}

/** Output is decoded whole, so a character split across chunks survives. */
function resultOf(
  code: number | null | undefined,
  stdout: Buffer[],
  stderr: Buffer[],
): ShellResult {
  return {
    code: code ?? undefined,
    stdout: Buffer.concat(stdout.map((b) => new Uint8Array(b))).toString(
      "utf8",
    ),
    stderr: Buffer.concat(stderr.map((b) => new Uint8Array(b))).toString(
      "utf8",
    ),
  };
}

/**
 * Runs commands with a local program, `sh -c` by default. Each runs in its
 * own process group, so what it starts in the background isn't stopped with
 * the extension host.
 */
export class LocalShell implements Shell {
  constructor(
    private readonly program = "sh",
    private readonly args: string[] = ["-c"],
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  run(command: string, input?: string): Promise<ShellResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.program, [...this.args, command], {
        detached: true,
        env: this.env,
        windowsHide: true,
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (data: Buffer) => stdout.push(data));
      child.stderr.on("data", (data: Buffer) => stderr.push(data));
      child.on("error", reject);
      child.on("close", (code) => resolve(resultOf(code, stdout, stderr)));
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });
  }

  dispose(): void {}
}

/**
 * Runs commands on an SSH server, over one connection that is opened when
 * needed and reopened after it closes.
 */
export class SshShell implements Shell {
  private connection: Promise<Client> | undefined;

  constructor(private readonly config: SSHConnectionConfig) {}

  async run(command: string, input?: string): Promise<ShellResult> {
    const conn = await this.connect();
    const channel = await new Promise<ClientChannel>((resolve, reject) =>
      conn.exec(command, (err, ch) => (err ? reject(err) : resolve(ch))),
    );
    return new Promise((resolve) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      channel.on("data", (data: Buffer) => stdout.push(data));
      channel.stderr.on("data", (data: Buffer) => stderr.push(data));
      channel.on("error", () => {});
      channel.on("close", (code?: number) =>
        resolve(resultOf(code, stdout, stderr)),
      );
      channel.end(input ?? "");
    });
  }

  private connect(): Promise<Client> {
    if (!this.connection) {
      const connection = new Promise<Client>((resolve, reject) => {
        const conn = new Client();
        const fail = (error: unknown) => {
          if (this.connection === connection) {
            this.connection = undefined;
          }
          reject(error);
        };
        conn
          .on("ready", () => resolve(conn))
          .on("error", fail)
          .on("close", () => fail(new Error("The SSH connection closed.")))
          .connect(sshConnectConfig(this.config, fail));
      });
      this.connection = connection;
      connection.catch(() => {});
    }
    return this.connection;
  }

  dispose(): void {
    const connection = this.connection;
    this.connection = undefined;
    connection?.then((conn) => conn.end()).catch(() => {});
  }
}
