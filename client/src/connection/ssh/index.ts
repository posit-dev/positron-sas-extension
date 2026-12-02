// Copyright © 2022-2024, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { l10n } from "vscode";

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

import { BaseConfig, RunResult } from "..";
import { updateStatusBarItem } from "../../components/StatusBarItem";
import {
  ENCODING_DETECT_TIMEOUT_MS,
  PUT_SESSION_ENCODING,
  SessionEncoding,
  StreamDecoder,
  decodeHtml,
  parseSessionEncoding,
} from "../encoding";
import { Session } from "../session";
import { extractOutputHtmlFileName } from "../util";
import { AuthHandler } from "./auth";
import {
  CONNECT_READY_TIMEOUT,
  KEEPALIVE_INTERVAL,
  KEEPALIVE_UNANSWERED_THRESHOLD,
  WORK_DIR_END_TAG,
  WORK_DIR_START_TAG,
} from "./const";
import { LineCodes } from "./types";

let sessionInstance: SSHSession;

export interface Config extends BaseConfig {
  host: string;
  username: string;
  saspath: string;
  port: number;
  privateKeyFilePath?: string;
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
  private _stream: ClientChannel | undefined;
  private _config: Config;
  private _resolve: ((value?) => void) | undefined;
  private _reject: ((reason?) => void) | undefined;
  private _html5FileName = "";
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

  constructor(c?: Config, client?: Client) {
    super();
    this._config = c;
    this._conn = client;
    this._sessionReady = false;
    this._authHandler = new AuthHandler();
    this._authsLeft = [];
  }

  public sessionId? = (): string => {
    throw new Error(l10n.t("Method not implemented."));
  };

  set config(newValue: Config) {
    this._config = newValue;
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
        port: this._config.port,
        username: this._config.username,
        readyTimeout: CONNECT_READY_TIMEOUT,
        keepaliveInterval: KEEPALIVE_INTERVAL,
        keepaliveCountMax: KEEPALIVE_UNANSWERED_THRESHOLD,
        authHandler: (methodsLeft, partialSuccess, callback) => (
          authHandlerFn(methodsLeft, partialSuccess, callback),
          undefined
        ),
      };

      if (!this._conn) {
        this._conn = new Client();
      }

      this._conn
        .on("close", this.onConnectionClose)
        .on("ready", () => {
          this._conn.shell(this.onShell);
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
    for (const line of code.split(/\n|\r\n/)) {
      this._html5FileName = extractOutputHtmlFileName(
        line,
        this._html5FileName,
      );
    }

    return new Promise((_resolve, _reject) => {
      this._resolve = _resolve;
      this._reject = _reject;

      if (!this._stream) {
        // The connection dropped after setup; SAS ended with it.
        this._reject(connectionLostError());
        return;
      }
      this._stream.write(this.toSasInput(`${code}\n`));
      this._stream.write(`%put ${LineCodes.RunEndCode};\n`);
    });
  };

  protected _close = (): void | Promise<void> => {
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
    this._stream = undefined;
    this._resolve = undefined;
    this._reject = undefined;
    this._html5FileName = "";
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

  private onConnectionError = (err: Error) => {
    this.clearAuthState();
    this._reject?.(err);
  };

  private getResult = (): void => {
    const runResult: RunResult = {};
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
    this._resolve?.();
    updateStatusBarItem(true);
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

  private onShell = (err: Error, s: ClientChannel): void => {
    if (err) {
      this._reject?.(err);
      return;
    }
    this._stream = s;
    if (!this._stream) {
      this._reject?.(err);
      return;
    }

    this._stream.on("close", this.onStreamClose);
    this._stream.on("data", this.onStreamData);

    const resolvedEnv: string[] = [
      "env",
      '_JAVA_OPTIONS="-Djava.awt.headless=true"',
    ];
    const execArgs: string = resolvedEnv.join(" ");

    // -linesize max: SAS otherwise wraps log lines at about 78 columns, and
    // a wrapped line of the code the Positron console adds around a
    // submission can't be told from the user's log. A -linesize in the
    // profile's sasOptions comes later and wins.
    const resolvedSasOpts: string[] = [
      "-nodms",
      "-noterminal",
      "-nosyntaxcheck",
      "-linesize",
      "max",
    ];

    if (this._config.sasOptions?.length > 0) {
      resolvedSasOpts.push(...this._config.sasOptions);
    }
    const execSasOpts: string = resolvedSasOpts.join(" ");

    // The shell runs in a pty, which echoes every line written to SAS (and
    // wraps the echo at 80 columns) into the output, ahead of SAS's own log.
    // Turn the echo off first.
    this._stream.write(
      `stty -echo; ${execArgs} ${this._config.saspath} ${execSasOpts} \n`,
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
    return async (
      authsLeft: AuthenticationType[],
      partialSuccess: boolean, //used in scenarios which require multiple auth methods to denote partial success
      nextAuth: NextAuthHandler,
    ) => {
      if (!authsLeft) {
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
              //user set a keyfile path in profile config
              if (this._config.privateKeyFilePath) {
                authPayload = await this._authHandler.privateKeyAuth(
                  this._config.privateKeyFilePath,
                  this._config.username,
                );
              } else if (process.env.SSH_AUTH_SOCK) {
                authPayload = this._authHandler.sshAgentAuth(
                  this._config.username,
                );
              }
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
              nextAuth(authMethod);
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
