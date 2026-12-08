// Copyright © 2022-2024, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { l10n } from "vscode";

import { randomUUID } from "crypto";
import { homedir, hostname } from "os";
import { join } from "path";
import {
  AgentAuthMethod,
  AuthHandlerMiddleware,
  AuthenticationType,
  Client,
  ClientChannel,
  ConnectConfig,
  KeyboardInteractiveAuthMethod,
  NextAuthHandler,
  PasswordAuthMethod,
  PublicKeyAuthMethod,
} from "ssh2";

import { BaseConfig, OnLogFn, RunResult } from "..";
import { updateStatusBarItem } from "../../components/StatusBarItem";
import { AutoExec, toAutoExecLines } from "../../components/profile";
import {
  ENCODING_DETECT_TIMEOUT_MS,
  PUT_SESSION_ENCODING,
  SessionEncoding,
  StreamDecoder,
  decodeHtml,
  parseSessionEncoding,
} from "../encoding";
import { Session } from "../session";
import { StdinDebugger } from "../stdinDebugger";
import { extractListingFileName } from "../listing";
import { extractOutputHtmlFileName } from "../util";
import { AuthHandler } from "./auth";
import {
  CONNECT_READY_TIMEOUT,
  KEEPALIVE_INTERVAL,
  KEEPALIVE_UNANSWERED_THRESHOLD,
  WORK_DIR_END_TAG,
  WORK_DIR_START_TAG,
} from "./const";
import { DEFAULT_SSH_PORT_NUMBER, sshUsername } from "./defaults";
import { findSasOnServer } from "./findSas";
import {
  DEFAULT_KEY_FILE_NAMES,
  KeyAttempt,
  KeyAttempts,
  describeKeyAttempt,
  publicKeyAttempts,
  publicKeyAuth,
} from "./keys";
import {
  DetachReason,
  PersistentChannel,
  PersistentSessionGoneError,
  execText,
} from "./persistent/channel";
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  PERSISTENT_KEEPALIVE_INTERVAL,
  PERSISTENT_KEEPALIVE_UNANSWERED,
  RECONNECT_READY_TIMEOUT,
  RECONNECT_DELAYS_MS,
} from "./persistent/const";
import {
  closeCommand,
  launchCommand,
  parseState,
  parseStatus,
  readStateCommand,
  sasCommandLine,
  statusCommand,
  wrapperScript,
  writeStateCommand,
} from "./persistent/scripts";
import { isPersistentSSH } from "./platform";
import { LineCodes } from "./types";

let sessionInstance: SSHSession;

export interface Config extends BaseConfig {
  host: string;
  /** Default: the user name on this machine. */
  username?: string;
  /** Without it, SAS is looked for on the server (see findSas.ts). */
  saspath?: string;
  /** Default: 22. */
  port?: number;
  privateKeyFilePath?: string;
  /**
   * Run SAS detached from the SSH connection, so it survives a dropped
   * connection and the client can reconnect (UNIX and Linux servers).
   */
  persistent?: boolean;
  /** Minutes without a client after which a persistent session ends. */
  persistentIdleTimeout?: number;
  /** Attach to this persistent session instead of starting SAS. */
  attachTo?: string;
  /** The profile's name, recorded with a persistent session. */
  profileName?: string;
  /** Code that runs once, when SAS starts. Not when attaching to a session. */
  autoExec?: AutoExec[];
}

/** The parts of a shell channel the session writes to. */
interface SasStream {
  write(data: string | Buffer): unknown;
  close(): unknown;
}

/** The config with the user to sign in as, by default the local user. */
function withUsername(c: Config | undefined): Config | undefined {
  return c && { ...c, username: sshUsername(c) };
}

export function getSession(c: Config): Session {
  if (!sessionInstance) {
    sessionInstance = new SSHSession(c, new Client());
  }
  return sessionInstance;
}

/** A new session with its own SSH connection, separate from the shared one. */
export function createSession(c: Config): Session {
  return new SSHSession(c, new Client());
}

export class SSHSession extends Session {
  private _conn: Client;
  private _stream: SasStream | undefined;
  // The identity is the persistent session's id, which stays the same when the
  // connection is re-made, or the shell stream of a plain session.
  private readonly _debugger = new StdinDebugger(
    this,
    () => this._channel?.id ?? this._stream,
  );
  // A persistent session's channel (the same object as _stream).
  private _channel: PersistentChannel | undefined;
  private _reconnecting = false;
  private _closing = false;
  private _connectConfig: ConnectConfig | undefined;
  // Why later runs fail, once a persistent session is gone.
  private _lostMessage: string | undefined;
  // After attaching to a running session: SAS may still be running code
  // from before. Until SAS writes this marker, its output belongs to that
  // code, and new code waits.
  private _syncMarker: string | undefined;
  private _synced: Promise<void> | undefined;
  private _syncResolve: (() => void) | undefined;
  private _config: Config;
  private _resolve: ((value?) => void) | undefined;
  private _reject: ((reason?) => void) | undefined;
  private _html5FileName = "";
  private _listingFileName = "";
  private _sessionReady: boolean;
  private _authHandler: AuthHandler;
  private _workDirectory: string;
  private _authsLeft: AuthenticationType[];
  // The session encoding (#182). Until SAS reports it, right after it
  // starts, output is read as UTF-8.
  private _encoding = SessionEncoding.UTF8;
  private _decoder: StreamDecoder = SessionEncoding.UTF8.streamDecoder();
  // SAS's output from its prompt until it reported its encoding.
  private _startupOutput = "";
  private _encodingTimer: ReturnType<typeof setTimeout> | undefined;
  // Setup has finished: SAS is up and its encoding is known.
  private _connected = false;
  // Where SAS was found on the server, for a profile without saspath.
  private _foundSasPath: string | undefined;

  constructor(c?: Config, client?: Client) {
    super();
    this._config = withUsername(c);
    this._conn = client;
    this._sessionReady = false;
    this._authHandler = new AuthHandler();
    this._authsLeft = [];
  }

  public sessionId? = (): string => {
    throw new Error(l10n.t("Method not implemented."));
  };

  /**
   * Where SAS was found on the server, when the profile has no saspath and
   * this session started SAS.
   */
  public foundSasPath(): string | undefined {
    return this._foundSasPath;
  }

  /** The id of the persistent SAS session on the server, once started. */
  public persistentSessionId(): string | undefined {
    return this._channel?.id;
  }

  set config(newValue: Config) {
    this._config = withUsername(newValue);
  }

  protected establishConnection = (): Promise<void> => {
    return new Promise((pResolve, pReject) => {
      this._resolve = pResolve;
      this._reject = pReject;

      if (this._stream) {
        this._resolve?.({});
        return;
      }

      const authHandlerFn = this.handleSSHAuthentication();
      const cfg: ConnectConfig = {
        host: this._config.host,
        port: this._config.port ?? DEFAULT_SSH_PORT_NUMBER,
        username: this._config.username,
        readyTimeout: CONNECT_READY_TIMEOUT,
        keepaliveInterval: KEEPALIVE_INTERVAL,
        keepaliveCountMax: KEEPALIVE_UNANSWERED_THRESHOLD,
        authHandler: (methodsLeft, partialSuccess, callback) => (
          authHandlerFn(methodsLeft, partialSuccess, callback),
          undefined
        ),
      };

      if (isPersistentSSH(this._config)) {
        this._closing = false;
        this._lostMessage = undefined;
        this.connectPersistent(cfg);
        return;
      }

      if (!this._conn) {
        this._conn = new Client();
      }

      this._conn
        .on("close", this.onConnectionClose)
        .on("ready", () => {
          const conn = this._conn;
          this.sasPath(conn).then(
            (saspath) => conn.shell((err, s) => this.onShell(err, s, saspath)),
            (err) => {
              this._reject?.(err);
              conn.end();
            },
          );
        })
        .on("error", this.onConnectionError);

      this._conn.connect(cfg);
    });
  };

  protected _run = (code: string): Promise<RunResult> => {
    // Take the ODS HTML5 body file name from the code, as the stdio
    // connection does: with the pty echo off, the log has it only when
    // SAS echoes the source.
    this._html5FileName = "";
    this._listingFileName = "";
    for (const line of code.split(/\n|\r\n/)) {
      this._html5FileName = extractOutputHtmlFileName(
        line,
        this._html5FileName,
      );
      this._listingFileName = extractListingFileName(
        line,
        this._listingFileName,
      );
    }

    return new Promise((_resolve, _reject) => {
      this._resolve = _resolve;
      this._reject = _reject;

      const write = () => {
        if (!this._stream) {
          // The connection dropped after setup; SAS ended with it.
          this._reject?.(
            this._lostMessage
              ? new Error(this._lostMessage)
              : connectionLostError(),
          );
          return;
        }
        this._stream.write(this.toSasInput(`${code}\n`));
        this._stream.write(`%put ${LineCodes.RunEndCode};\n`);
      };
      if (this._synced) {
        void this._synced.then(write);
      } else {
        write();
      }
    });
  };

  /** Starts the DATA step debugger in this session's SAS process. */
  public executeDebuggerCode = (
    code: string,
    onLog: OnLogFn,
  ): Promise<string> => this._debugger.start(code, onLog);

  /** Runs one command in the paused DATA step debugger. */
  public executeDebuggerCommand = (
    command: string,
    checkVariableChanges: boolean,
    onLog: OnLogFn,
  ): Promise<string> =>
    this._debugger.command(command, checkVariableChanges, onLog);

  protected _close = (): void | Promise<void> => {
    if (isPersistentSSH(this._config)) {
      return this.closePersistent();
    }
    if (!this._stream) {
      this.disposeResources();
      return;
    }
    this._stream.write("endsas;\n");
    this._stream.close();
  };

  private onConnectionClose = () => {
    // Settle a pending setup or run: nothing else will once the resources
    // are gone, and the console would stay busy. After close() the run has
    // already been rejected, so this does nothing.
    this._reject?.(
      this._connected
        ? connectionLostError()
        : new Error(l10n.t("Could not connect to the SAS server.")),
    );

    this.disposeResources();
  };

  private disposeResources = () => {
    this._syncMarker = undefined;
    this._synced = undefined;
    this._syncResolve = undefined;
    this._stream = undefined;
    this._resolve = undefined;
    this._reject = undefined;
    this._html5FileName = "";
    this._listingFileName = "";
    this._workDirectory = undefined;
    this._connected = false;
    this._startupOutput = "";
    clearTimeout(this._encodingTimer);
    this._encodingTimer = undefined;
    this.useEncoding(SessionEncoding.UTF8);
    this.clearAuthState();
    if (sessionInstance === this) {
      sessionInstance = undefined;
    }
    this._authsLeft = [];
  };

  // --- Persistent sessions (UNIX and Linux): see persistent/scripts.ts ---

  private connectPersistent = (cfg: ConnectConfig): void => {
    this._connectConfig = {
      ...cfg,
      keepaliveInterval: PERSISTENT_KEEPALIVE_INTERVAL,
      keepaliveCountMax: PERSISTENT_KEEPALIVE_UNANSWERED,
    };
    this.openConnection(this._connectConfig).then(
      (conn) => this.startPersistent(conn),
      (err) => this._reject?.(err),
    );
  };

  /** A new connection, made the session's connection once it's ready. */
  private openConnection = (cfg: ConnectConfig): Promise<Client> =>
    new Promise((resolve, reject) => {
      const conn = new Client();
      let ready = false;
      conn
        .on("ready", () => {
          ready = true;
          this._conn = conn;
          resolve(conn);
        })
        .on("error", (err: Error) => {
          this._authsLeft = [];
          if (!ready) {
            reject(err);
          }
        })
        .on("close", () => {
          if (!ready) {
            reject(new Error(l10n.t("Could not connect to the SAS server.")));
          } else {
            this.onPersistentConnectionClose(conn);
          }
        });
      conn.connect(cfg);
    });

  /** Starts SAS on the server, or attaches to `attachTo`. */
  private startPersistent = async (conn: Client): Promise<void> => {
    try {
      const attachTo = this._config.attachTo;
      const id = attachTo ?? randomUUID();
      let state = undefined;
      if (attachTo) {
        const { stdout } = await execText(conn, statusCommand(id));
        if (parseStatus(stdout) !== "running") {
          throw new PersistentSessionGoneError(
            l10n.t("The SAS session {id} is no longer running.", { id }),
          );
        }
        state = parseState((await execText(conn, readStateCommand(id))).stdout);
        const encoding = state?.encoding
          ? SessionEncoding.fromSasName(state.encoding)
          : undefined;
        if (encoding) {
          this.useEncoding(encoding);
        }
      } else {
        const saspath = await this.sasPath(conn);
        const wrapper = wrapperScript(
          sasCommandLine(saspath, this._config.sasOptions),
          this._config.persistentIdleTimeout ?? DEFAULT_IDLE_TIMEOUT_MINUTES,
        );
        const meta = {
          profile: this._config.profileName ?? "",
          saspath,
          createdAt: new Date().toISOString(),
          client: hostname(),
        };
        const { stdout, stderr } = await execText(
          conn,
          launchCommand(id, meta, wrapper),
        );
        if (!stdout.includes("started")) {
          throw new Error(
            l10n.t("Could not start SAS on the server. {message}", {
              message: (stderr || stdout).trim(),
            }),
          );
        }
      }

      const channel = new PersistentChannel(id);
      channel.on("data", this.onStreamData);
      channel.on("detached", this.onPersistentDetached);
      this._channel = channel;
      this._stream = channel;
      // A new session's output is read from its start, with SAS's prompt.
      await channel.attach(conn, attachTo ? undefined : 0);
      if (attachTo) {
        // SAS is up already, so no prompt comes.
        this._sessionReady = true;
        this.beginSync();
        if (state) {
          // Ready now; code waits until SAS finishes what it is running.
          this._workDirectory = state.workDir;
          this._connected = true;
          this._resolve?.();
          updateStatusBarItem(true);
        } else {
          // Ask SAS for WORK and the encoding, after what it is running.
          void this._synced.then(() => this.resolveSystemVars());
        }
      }
    } catch (err) {
      this._reject?.(err);
    }
  };

  /** Asks SAS for a marker that comes after anything it is running. */
  private beginSync = (): void => {
    const marker = `--positron-sas-attach-${randomUUID()}--`;
    this._syncMarker = marker;
    this._synced = new Promise((resolve) => (this._syncResolve = resolve));
    this._stream?.write(`%put ${marker};\n`);
  };

  /** Saves WORK and the encoding on the server, for a later attach. */
  private saveState = (sasEncoding: string | undefined): void => {
    const id = this._channel?.id;
    if (!id || !this._workDirectory) {
      return;
    }
    this._conn?.exec(
      writeStateCommand(id, {
        workDir: this._workDirectory,
        encoding: sasEncoding,
      }),
      (err, channel) => {
        if (!err) {
          channel.on("error", () => {});
          channel.resume();
        }
      },
    );
  };

  private onPersistentDetached = (reason: DetachReason): void => {
    if (reason === "lost") {
      if (!this._closing) {
        void this.reconnect();
      }
      return;
    }
    const conn = this._conn;
    if (reason === "takenOver") {
      this.endPersistent(
        l10n.t(
          "This SAS session was attached from somewhere else. It keeps running on the server.",
        ),
      );
    } else if (this._closing) {
      this.endPersistent(undefined);
    } else {
      this.endPersistent(
        l10n.t(
          "The SAS session on the server ended. Restart the session to continue.",
        ),
      );
    }
    conn?.end();
  };

  private onPersistentConnectionClose = (conn: Client): void => {
    if (conn !== this._conn || this._closing || this._reconnecting) {
      return;
    }
    if (!this._channel) {
      this._reject?.(new Error(l10n.t("Could not connect to the SAS server.")));
      this.disposeResources();
      return;
    }
    // Normally the output channel closing has started this already.
    void this.reconnect();
  };

  /**
   * Connects again after the connection dropped, and goes on reading SAS's
   * output where it stopped. A pending run stays pending, and code run
   * meanwhile is sent once connected.
   */
  private reconnect = async (): Promise<void> => {
    const channel = this._channel;
    if (this._reconnecting || !channel) {
      return;
    }
    this._reconnecting = true;
    channel.detach();
    this._conn?.end();
    updateStatusBarItem(false);
    this.logNotice(
      "warning",
      l10n.t(
        "WARNING: The connection to {host} was lost. SAS keeps running there. Reconnecting...",
        { host: this._config.host },
      ),
    );

    for (const delay of RECONNECT_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (this._closing || this._channel !== channel) {
        this._reconnecting = false;
        return;
      }
      let conn: Client | undefined;
      try {
        conn = await this.openConnection({
          ...this._connectConfig,
          readyTimeout: RECONNECT_READY_TIMEOUT,
        });
        const { stdout } = await execText(conn, statusCommand(channel.id));
        if (parseStatus(stdout) !== "running") {
          this._reconnecting = false;
          this.endPersistent(
            l10n.t(
              "The SAS session on the server ended while the connection was lost. Restart the session to continue.",
            ),
          );
          conn.end();
          return;
        }
        await channel.attach(conn);
        this._reconnecting = false;
        this.logNotice(
          "note",
          l10n.t("NOTE: Reconnected to {host}.", { host: this._config.host }),
        );
        if (this._connected) {
          updateStatusBarItem(true);
        }
        return;
      } catch (err) {
        conn?.end();
        if (isAuthenticationError(err)) {
          break;
        }
      }
    }

    this._reconnecting = false;
    if (this._channel === channel) {
      this.endPersistent(
        l10n.t(
          "Could not reconnect to {host}. The SAS session may still run there; attach to it with SAS: Attach to SAS Session.",
          { host: this._config.host },
        ),
      );
    }
  };

  /** Ends the session: on the server too. */
  private closePersistent = async (): Promise<void> => {
    this._closing = true;
    const channel = this._channel;
    const conn = this._conn;
    if (channel && conn && !this._reconnecting) {
      try {
        await execText(conn, closeCommand(channel.id, true));
      } catch {
        // The idle timeout ends it.
      }
    }
    this.endPersistent(undefined);
    conn?.end();
  };

  /** Lets go of the persistent session; fails the pending run with `message`. */
  private endPersistent = (message: string | undefined): void => {
    if (message) {
      this._lostMessage = message;
      this._reject?.(new Error(message));
    }
    const channel = this._channel;
    this._channel = undefined;
    channel?.removeAllListeners();
    channel?.detach();
    updateStatusBarItem(false);
    this.disposeResources();
  };

  private logNotice = (type: "note" | "warning", line: string): void => {
    (this._onSessionLogFn ?? this._onExecutionLogFn)?.([{ type, line }]);
  };

  private onConnectionError = (err: Error) => {
    if ("level" in err && err.level === "agent") {
      // The SSH agent failed (a socket left over from an ended session,
      // say); ssh2 goes on with the next method.
      this.logNotice(
        "note",
        l10n.t("Skipped the SSH agent: {error}", { error: err.message }),
      );
      return;
    }
    this.clearAuthState();
    this._reject?.(err);
  };

  /**
   * The listing the run sent to a file in WORK, when it was asked to
   * (SAS.output.saveNextToProgram, #255); undefined when there is none.
   */
  private readListing = (): Promise<string | undefined> => {
    if (!this._listingFileName || !this._workDirectory) {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      const chunks: Uint8Array[] = [];
      this._conn.exec(
        `cat ${this._workDirectory}/${this._listingFileName}.lst`,
        (err: Error, s: ClientChannel) => {
          if (err) {
            resolve(undefined);
            return;
          }
          s.on("data", (data: Buffer) => {
            chunks.push(new Uint8Array(data));
          }).on("close", (code) => {
            resolve(
              code === 0
                ? this._encoding.decode(Buffer.concat(chunks))
                : undefined,
            );
          });
        },
      );
    });
  };

  private getResult = (): void => {
    void this.readListing().then((listing) => this.getHtmlResult(listing));
  };

  private getHtmlResult = (listing: string | undefined): void => {
    const runResult: RunResult = {};
    if (listing !== undefined) {
      runResult.listing = listing;
    }
    if (!this._html5FileName) {
      this._resolve?.(runResult);
      return;
    }
    const chunks: Uint8Array[] = [];
    this._conn.exec(
      `cat ${this._workDirectory}/${this._html5FileName}.htm`,
      (err: Error, s: ClientChannel) => {
        if (err) {
          this._reject?.(err);
          return;
        }

        s.on("data", (data: Buffer) => {
          chunks.push(new Uint8Array(data));
        }).on("close", (code) => {
          const rc: number = code;

          if (rc === 0) {
            const fileContents = decodeHtml(
              Buffer.concat(chunks),
              this._encoding,
            );
            //Make sure that the html has a valid body
            //TODO #185: should this be refactored into a shared location?
            if (fileContents.search('<*id="IDX*.+">') !== -1) {
              runResult.html5 = fileContents;
              runResult.title = l10n.t("Result");
            }
          }
          this._resolve?.(runResult);
        });
      },
    );
  };

  private onStreamClose = (): void => {
    this._conn.end();
    updateStatusBarItem(false);
  };

  private resolveSystemVars = (): void => {
    const code = `%let wd = %sysfunc(pathname(work));
  %let rc = %sysfunc(dlgcdir("&wd"));
  data _null_; length x $ 4096;
    file STDERR;
    x = resolve('&wd');  put '${WORK_DIR_START_TAG}' x '${WORK_DIR_END_TAG}';
    ${PUT_SESSION_ENCODING}
  run;

  `;
    this._stream.write(code);
    // Setup finishes when SAS reports its encoding, or after the timeout.
    this._encodingTimer = setTimeout(
      () => this.finishSetup(undefined),
      ENCODING_DETECT_TIMEOUT_MS,
    );
  };

  /**
   * Ends setup once the session encoding is known (or not, after the
   * timeout): from now on, SAS's output is read and code is written in it.
   */
  private finishSetup = (sasEncoding: string | undefined): void => {
    clearTimeout(this._encodingTimer);
    this._encodingTimer = undefined;
    if (this._connected || !this._stream) {
      return;
    }
    const encoding = sasEncoding
      ? SessionEncoding.fromSasName(sasEncoding)
      : undefined;
    if (encoding && encoding !== this._encoding) {
      this.useEncoding(encoding);
    }
    this._startupOutput = "";
    this._connected = true;
    this.saveState(encoding ? sasEncoding : undefined);
    if (!encoding) {
      this.logWarning(
        sasEncoding
          ? l10n.t(
              "The SAS session encoding {encoding} is not supported. SAS output is read as UTF-8.",
              { encoding: sasEncoding },
            )
          : l10n.t(
              "SAS did not report its session encoding. SAS output is read as UTF-8.",
            ),
      );
    }
    this.runAutoExec();
    this._resolve?.();
    updateStatusBarItem(true);
  };

  /**
   * Runs the profile's autoExec lines in a session this connection started.
   * Code waits for them to end and their log isn't shown, as for the other
   * output SAS writes while it starts. A session attached to has run them.
   */
  private runAutoExec = (): void => {
    if (this._config.attachTo || !this._config.autoExec || !this._stream) {
      return;
    }
    const lines = toAutoExecLines(this._config.autoExec);
    if (lines.length === 0) {
      return;
    }
    this._stream.write(this.toSasInput(`${lines.join("\n")}\n`));
    this.beginSync();
  };

  /** Reads and writes in this encoding from now on, with a fresh decoder. */
  private useEncoding = (encoding: SessionEncoding): void => {
    this._encoding = encoding;
    this._decoder = encoding.streamDecoder();
  };

  /** Text in the session encoding, with a warning if a character is lost. */
  private toSasInput = (text: string): string | Buffer => {
    const { data, lossy } = this._encoding.input(text);
    if (lossy) {
      this.logWarning(
        l10n.t(
          "Characters that the SAS session encoding {encoding} does not have were replaced with ?.",
          { encoding: this._encoding.name },
        ),
      );
    }
    return data;
  };

  private logWarning = (line: string): void => {
    this._onExecutionLogFn?.([{ type: "warning", line: `WARNING: ${line}` }]);
  };

  private onStreamData = (data: Buffer): void => {
    const text = this._decoder.write(data);
    const output = text.trimEnd();

    if (!this._sessionReady && output.endsWith("?")) {
      this._sessionReady = true;
      this.resolveSystemVars();
      return;
    }

    // Until setup finishes, look for the system variables in all of SAS's
    // output since its prompt, as a chunk can end inside a tag.
    let systemVarsOutput = output;
    if (this._sessionReady && !this._connected) {
      this._startupOutput += text;
      systemVarsOutput = this._startupOutput;
    }

    if (this._sessionReady && !this._workDirectory) {
      const match = systemVarsOutput.match(
        `${WORK_DIR_START_TAG}(/[\\s\\S]*?)${WORK_DIR_END_TAG}`,
      );
      if (match && match.length > 1) {
        this._workDirectory = match[1].trimEnd().replace(/(\r\n|\n|\r)/gm, "");
      }
    }

    const outputLines = output.split(/\n|\r\n/);
    outputLines.forEach((line) => {
      if (!line) {
        return;
      }
      const trimmedLine = line.trimEnd();
      if (this._syncMarker) {
        // Output of code from before attaching: not a run of ours.
        if (trimmedLine.endsWith(this._syncMarker)) {
          this._syncMarker = undefined;
          this._synced = undefined;
          this._syncResolve?.();
        }
        return;
      }
      if (trimmedLine.endsWith(LineCodes.RunEndCode)) {
        // run completed
        this.getResult();
      }
      if (!(trimmedLine.endsWith("?") || trimmedLine.endsWith(">"))) {
        this._html5FileName = extractOutputHtmlFileName(
          line,
          this._html5FileName,
        );
        this._onExecutionLogFn?.([{ type: "normal", line }]);
      }
    });

    if (this._sessionReady && !this._connected) {
      const sasEncoding = parseSessionEncoding(this._startupOutput);
      if (sasEncoding) {
        this.finishSetup(sasEncoding);
      }
    }
  };

  /** The profile's saspath, or where SAS is on the server. */
  private sasPath = async (conn: Client): Promise<string> => {
    if (this._config.saspath) {
      return this._config.saspath;
    }
    const saspath = await findSasOnServer(this._config, (command) =>
      execText(conn, command),
    );
    this._foundSasPath = saspath;
    this.logNotice(
      "note",
      l10n.t("Using SAS at {saspath} on {host}.", {
        saspath,
        host: this._config.host,
      }),
    );
    return saspath;
  };

  private onShell = (
    err: Error | undefined,
    s: ClientChannel,
    saspath: string,
  ): void => {
    if (err) {
      this._reject?.(err);
      return;
    }
    this._stream = s;
    if (!this._stream) {
      this._reject?.(err);
      return;
    }

    s.on("close", this.onStreamClose);
    s.on("data", this.onStreamData);

    // The shell runs in a pty, which echoes every line written to SAS (and
    // wraps the echo at 80 columns) into the output, ahead of SAS's own log.
    // Turn the echo off first.
    this._stream.write(
      `stty -echo; ${sasCommandLine(saspath, this._config.sasOptions)} \n`,
    );
  };

  /**
   * Resets the SSH auth state.
   */
  private clearAuthState = (): void => {
    this._sessionReady = false;
    this._authsLeft = [];
  };

  private handleSSHAuthentication = (): AuthHandlerMiddleware => {
    //The ssh2 library supports sending false to stop the authentication process
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const END_AUTH = false as unknown as AuthenticationType;
    const keys = new KeyAttempts(() => publicKeyAttempts(this._config));
    // The key last sent: when ssh2 asks again, the server turned it down.
    let offered: KeyAttempt | undefined;
    return async (
      authsLeft: AuthenticationType[],
      partialSuccess: boolean, //used in scenarios which require multiple auth methods to denote partial success
      nextAuth: NextAuthHandler,
    ) => {
      if (offered && authsLeft) {
        this.logNotice(
          "note",
          l10n.t("{host} did not accept the key from {source}.", {
            host: this._config.host,
            source: describeKeyAttempt(offered),
          }),
        );
      }
      offered = undefined;
      if (!authsLeft) {
        // A new connection (also a reconnect): start over with the keys.
        keys.reset();
        this._authsLeft = [];
        return nextAuth({ type: "none", username: this._config.username }); //sending none will prompt the server to send supported auth methods
      } else {
        if (authsLeft.length === 0) {
          return nextAuth(END_AUTH);
        }

        if (this._authsLeft.length === 0 || partialSuccess) {
          this._authsLeft = authsLeft;
        }

        const authMethod = this._authsLeft.shift();

        try {
          let authPayload:
            | PublicKeyAuthMethod
            | AgentAuthMethod
            | PasswordAuthMethod
            | KeyboardInteractiveAuthMethod;

          switch (authMethod) {
            case "publickey": {
              // The profile's key file, else the SSH agent, then the
              // default key files, one per call (see keys.ts).
              const { attempt, more } = keys.next();
              if (more) {
                this._authsLeft.unshift("publickey");
              }
              if (!attempt) {
                this.logNotice(
                  "note",
                  l10n.t(
                    "No SSH key to sign in with: no SSH agent, and none of {files} in {folder}.",
                    {
                      files: DEFAULT_KEY_FILE_NAMES.join(", "),
                      folder: join(homedir(), ".ssh"),
                    },
                  ),
                );
              }
              authPayload = await publicKeyAuth(
                attempt,
                this._config.username,
                this._authHandler,
                (path, error) =>
                  this.logNotice(
                    "note",
                    l10n.t("Skipped the key file {path}: {error}", {
                      path,
                      error:
                        error instanceof Error ? error.message : String(error),
                    }),
                  ),
              );
              offered = authPayload ? attempt : undefined;
              break;
            }
            case "password": {
              authPayload = await this._authHandler.passwordAuth(
                this._config.username,
              );
              break;
            }
            case "keyboard-interactive": {
              authPayload = await this._authHandler.keyboardInteractiveAuth(
                this._config.username,
              );
              break;
            }
            default:
              // Methods without a prompt here (gssapi, hostbased): let ssh2
              // try or skip them, and answer only once.
              return nextAuth(authMethod);
          }
          return nextAuth(authPayload);
        } catch (e) {
          this._reject?.(e);
          return nextAuth(END_AUTH);
        }
      }
    };
  };
}

/** A run failed because the SSH connection closed, ending SAS with it. */
function connectionLostError(): Error {
  return new Error(
    l10n.t(
      "The connection to the SAS server closed, and SAS ended with it. Restart the session to continue.",
    ),
  );
}

function isAuthenticationError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "level" in err &&
    err.level === "client-authentication"
  );
}
