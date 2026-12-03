// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The client side of a persistent SAS session (see scripts.ts): two exec
// channels on an SSH connection, one writing to SAS's input FIFO and one
// following SAS's output file. When the connection drops, SAS keeps running;
// attach() on a new connection goes on at the byte offset reached.
import { EventEmitter } from "events";
import { Client, ClientChannel } from "ssh2";

import { SessionGoneError } from "../../sessionGone";

import {
  EXIT_NO_SESSION,
  heartbeatCommand,
  parseOffset,
  readerCommand,
  writerCommand,
} from "./scripts";

/** Attaching failed: the session ended or its folder is gone. */
export class PersistentSessionGoneError extends SessionGoneError {}

/** How often the client tells the server it is still attached. */
export const HEARTBEAT_INTERVAL_MS = 60_000;

/** Why the output stopped. */
export type DetachReason =
  /** SAS ended. */
  | "ended"
  /** The session folder is gone. */
  | "missing"
  /** Another reader took over the session's output. */
  | "takenOver"
  /** The channel closed for another reason, such as a dropped connection. */
  | "lost";

/**
 * Emits "data" (Buffer) with SAS's output and "detached" (DetachReason) once
 * when the output stops. write() and close() match the parts of a shell
 * ClientChannel that SSHSession uses.
 */
export class PersistentChannel extends EventEmitter {
  private _conn: Client | undefined;
  private _reader: ClientChannel | undefined;
  private _writer: ClientChannel | undefined;
  private _pending: (string | Buffer)[] = [];
  private _heartbeat: ReturnType<typeof setInterval> | undefined;
  private _offset: number | undefined;
  private _attachId = 0;

  constructor(public readonly id: string) {
    super();
  }

  /** Bytes of SAS output read so far, from the start of out.log. */
  get offset(): number | undefined {
    return this._offset;
  }

  get attached(): boolean {
    return !!this._reader && !!this._writer;
  }

  /**
   * Opens the channels on `conn`. Output starts at `offset`, at the offset
   * reached on the last connection, or at the end of the output for a
   * session this client didn't start. Input written while detached is sent
   * now.
   */
  async attach(conn: Client, offset = this._offset): Promise<void> {
    this.detach();
    const attachId = ++this._attachId;
    this._conn = conn;

    const reader = await exec(conn, readerCommand(this.id, offset));
    const start = await readStartOffset(reader);
    if (attachId !== this._attachId) {
      reader.close();
      return;
    }
    if (start === undefined) {
      reader.close();
      throw new Error("The SAS session's output could not be read.");
    }
    this._offset = start;
    this._reader = reader;
    reader.on("data", (data: Buffer) => {
      this._offset = (this._offset ?? 0) + data.length;
      this.emit("data", data);
    });
    reader.on("close", (code: number | null, signal?: string) => {
      if (this._reader !== reader) {
        return; // replaced by a later attach()
      }
      this._reader = undefined;
      this.stopHeartbeat();
      this.emit("detached", detachReason(code, signal));
    });

    const writer = await exec(conn, writerCommand(this.id));
    if (attachId !== this._attachId) {
      writer.close();
      return;
    }
    this._writer = writer;
    writer.on("close", () => {
      if (this._writer === writer) {
        this._writer = undefined;
      }
    });
    // The writer's errors also show as the reader closing.
    writer.on("error", () => {});
    for (const data of this._pending.splice(0)) {
      writer.write(data);
    }

    this.startHeartbeat();
  }

  /** Writes to SAS's input, or keeps it for the next attach(). */
  write(data: string | Buffer): boolean {
    if (this._writer) {
      return this._writer.write(data);
    }
    this._pending.push(data);
    return true;
  }

  /** Closes the channels. SAS keeps running. */
  close(): void {
    this.detach();
  }

  /** Closes the channels without reporting it. */
  detach(): void {
    this._attachId++;
    this.stopHeartbeat();
    const reader = this._reader;
    const writer = this._writer;
    this._reader = undefined;
    this._writer = undefined;
    writer?.end();
    reader?.close();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const beat = () => {
      this._conn?.exec(heartbeatCommand(this.id), (err, channel) => {
        if (!err) {
          channel.on("error", () => {});
          channel.resume();
        }
      });
    };
    beat();
    this._heartbeat = setInterval(beat, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    clearInterval(this._heartbeat);
    this._heartbeat = undefined;
  }
}

/** Runs a command and collects its output. */
export function execText(
  conn: Client,
  command: string,
): Promise<{ code: number | undefined; stdout: string; stderr: string }> {
  return exec(conn, command).then(
    (channel) =>
      new Promise((resolve) => {
        let stdout = "";
        let stderr = "";
        channel.on("data", (data: Buffer) => (stdout += data.toString()));
        channel.stderr.on(
          "data",
          (data: Buffer) => (stderr += data.toString()),
        );
        channel.on("error", () => {});
        channel.on("close", (code?: number) =>
          resolve({ code, stdout, stderr }),
        );
      }),
  );
}

function exec(conn: Client, command: string): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err, channel) =>
      err ? reject(err) : resolve(channel),
    );
  });
}

/**
 * The offset the reader reports on stderr before any output, or undefined if
 * it ends without one (no such session).
 */
function readStartOffset(reader: ClientChannel): Promise<number | undefined> {
  return new Promise((resolve) => {
    let stderr = "";
    const onData = (data: Buffer) => {
      stderr += data.toString();
      const offset = parseOffset(stderr);
      if (offset !== undefined) {
        reader.stderr.off("data", onData);
        resolve(offset);
      }
    };
    reader.stderr.on("data", onData);
    reader.once("close", () => resolve(undefined));
  });
}

function detachReason(code: number | null, signal?: string): DetachReason {
  if (code === 0) {
    return "ended";
  }
  if (code === EXIT_NO_SESSION) {
    return "missing";
  }
  // A reader that starts stops the one before it with SIGTERM.
  if (signal === "TERM" || signal === "SIGTERM" || code === 143) {
    return "takenOver";
  }
  return "lost";
}
