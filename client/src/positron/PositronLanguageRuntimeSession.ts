// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-unused-vars */
import {
  Disposable,
  EventEmitter,
  Selection,
  Uri,
  authentication,
  l10n,
  window,
  workspace,
} from "vscode";

import { v4 as uuidv4 } from "uuid";

import { profileConfig } from "../commands/profile";
import { userStore } from "../components/effectiveUser";
import { ConnectionType } from "../components/profile";
import {
  type LogLine,
  createSessionForProfile,
  setSessionTags,
} from "../connection";
import {
  appendSessionLogFn,
  setFileName,
} from "../components/logViewer";
import { sasDiagnostic } from "../components/logViewer/sasDiagnostics";
import {
  isSaveNextToProgramEnabled,
  logText,
  saveProgramOutput,
} from "../components/programOutput";
import { listingFromFile } from "../connection/listing";
import { SASCodeDocument } from "../components/utils/SASCodeDocument";
import { getCodeDocumentConstructionParameters } from "../components/utils/SASCodeDocumentHelper";
import { AuditLog } from "./auditLog";
import { interruptNotSupportedMessage } from "./interrupt";
import { locateCodeInDocument } from "./consoleDiagnostics";
import {
  CONSOLE_OPTIONS,
  CONSOLE_POSTAMBLE,
  CONSOLE_POSTAMBLE_WITH_LISTING,
  type LogCategory,
  createLogLineClassifier,
  isWrapperLogLine,
  odsOpenCode,
  stripSubmissionTag,
  usesItcBridge,
} from "./consoleLog";
import { getConsoleLogOutput } from "./consoleLogFilter";
import {
  consoleBanner,
  consoleSessionName,
  effectiveContext,
} from "./consoleContext";
import {
  SasClient,
  type ColumnInfo as SasColumnInfo,
  type DatasetProperties,
  type MacroExpressionResult,
  type SessionSnapshot,
  isSessionSnapshot,
} from "./sasClient";
import { OutputFiles } from "./outputFiles";
import { showHtmlInViewer } from "./viewer";
import { extractPngImages, htmlToText, pngSize } from "./sasOutput";
import {
  type SessionIdentity,
  buildIdentityMacroCode,
  buildJobTags,
  buildSessionTags,
  buildSubmissionComment,
  getSessionIdentity,
  tagCode,
} from "./sessionIdentity";
import { SasConnection } from "./sasConnection";
import {
  buildBase64WriteCode,
  buildWorkSubdirCode,
  findSasErrors,
  splitIntoChunks,
  workPathLiteral,
} from "./xptFormat";
import {
  DEFAULT_PROFILE_SAMPLING,
  ProfileSampleInfo,
  ProfileSampling,
  SasDataExplorer,
} from "./sasDataExplorer";
import { SasVariables, StartupMacros } from "./sasVariables";
import { openServerDataFile } from "./serverDataFiles";
import {
  SasServerFilesConnection,
  ServerFilesBrowser,
} from "./sasServerFilesConnection";
import {
  getDataConnectionsDriver,
  getPositronApi,
  registerConsoleSession,
  setActiveAssistantClient,
  setActiveSession,
  unregisterConsoleSession,
} from "./index";
import { Session } from "../connection/session";
import { sshUsername } from "../connection/ssh/defaults";
import { SessionGoneError } from "../connection/sessionGone";
import {
  forgetConsole,
  foundSasPathOf,
  persistentSessionIdOf,
  recordConsole,
  restoreSettled,
} from "./persistentSessions";
import {
  type SharedStorage,
  probeSharedStorage,
  registerAgentSession,
  setSharedStorageCheck,
} from "./sharedStorage";
import type {
  ConnectionsRpcRequest,
  ConnectionsRpcResponse,
  DebugProtocolRequest,
  DebugProtocolResponse,
  FieldSchema,
  LanguageRuntimeDynState,
  LanguageRuntimeExit,
  LanguageRuntimeInfo,
  LanguageRuntimeMessage,
  LanguageRuntimeMetadata,
  LanguageRuntimeSession,
  MetadataSchema,
  ObjectSchema,
  RuntimeCodeExecutionMode,
  RuntimeErrorBehavior,
  RuntimeSessionMetadata,
} from "./positron-types";
import {
  LanguageRuntimeSessionMode,
  RuntimeClientType,
  RuntimeCodeFragmentStatus,
  RuntimeExitReason,
  RuntimeOnlineState,
  RuntimeState,
} from "./positron-types";

// Type definitions for data viewer filters and sorting
interface RowFilter {
  column_index: number;
  filter_type: string;
  op?: string;
  value?: string | number;
  left_value?: string | number;
  right_value?: string | number;
  term?: string;
}

interface SortKey {
  column_index: number;
  ascending: boolean;
}

/** A SAS graph shown in the Plots pane. */
interface SasPlot {
  id: string;
  name: string;
  /** Base64 PNG data. */
  data: string;
  size: { width: number; height: number };
  code: string;
  executionId: string;
}

/** A plot as a positron.plot render result (also used as its pre_render). */
function renderedPlot(plot: SasPlot) {
  return {
    data: plot.data,
    mime_type: "image/png",
    settings: { size: plot.size, pixel_ratio: 1, format: "png" },
  };
}

// Console submissions are appended here when SAS.audit.logFile is set
// (posit-dev/positron-sas-extension#58).
const auditLog = new AuditLog(
  () => workspace.getConfiguration("SAS").get<string>("audit.logFile"),
  (error, file) => {
    console.error(`SAS audit log: cannot write ${file}:`, error);
    window.showWarningMessage(
      `SAS audit log: cannot write ${file}: ${error.message}`,
    );
  },
);

// ColumnInfo is imported from sasClient
type ColumnInfo = SasColumnInfo;

/** The Data Explorer's profile sampling, from the settings. */
function profileSamplingSetting(): ProfileSampling {
  const config = workspace.getConfiguration("SAS");
  return {
    threshold: Math.max(
      0,
      config.get<number>("dataExplorer.profileSampleThreshold", 1_000_000),
    ),
    rows: Math.max(
      1000,
      config.get<number>("dataExplorer.profileSampleRows", DEFAULT_PROFILE_SAMPLING.rows),
    ),
  };
}

export class SASLanguageRuntimeSession implements LanguageRuntimeSession {
  // Required by ActiveRuntimeSessionMetadata (via BaseLanguageRuntimeSession)
  readonly runtimeMetadata: LanguageRuntimeMetadata;

  private _runtimeMetadata: LanguageRuntimeMetadata;
  private _profileName: string;
  /**
   * The SAS Viya compute context, fixed for this console's life: Positron
   * reads the console's name only when the session is created, so an
   * in-place restart keeps it. Undefined for other connection types.
   */
  private readonly _computeContext: string | undefined;
  private _identity!: SessionIdentity;
  private _sasSession: Session | undefined;
  private _runtimeInfo: LanguageRuntimeInfo | undefined;
  private _state: RuntimeState = RuntimeState.Uninitialized;
  private _disposables: Disposable[] = [];
  private _unregisterAgent: (() => void) | undefined;

  // Track current execution ID for log correlation
  private _currentExecutionId: string = "";

  // Per-execution error/warning counts and text for the summary message
  private _execErrorCount = 0;
  private _execWarningCount = 0;
  private _execErrorLines: string[] = [];

  // Log categories the console shows (SAS.console.logOutput), and the
  // classifier for the current run's log lines. Both reset on each run.
  private _logFilter: Set<LogCategory> = getConsoleLogOutput();
  private _classifyLogLine = createLogLineClassifier();

  // SAS query client - created lazily when the session starts
  private _sasClient: SasClient | undefined;

  // Active connection comm (one per session)
  private _connection: SasConnection | undefined;
  private _connectionListeners: Disposable[] = [];

  // Registration with the Data Connections pane (Positron 2026.10+)
  private _dataConnectionSource: Disposable | undefined;

  // Active server files connection comm (REST/Viya only)
  private _serverConnection: SasServerFilesConnection | undefined;
  private _serverConnectionListeners: Disposable[] = [];

  // Active data explorer comms (one per open dataset)
  private readonly _dataExplorers = new Map<string, SasDataExplorer>();
  /** The change stamp of each open explorer's dataset, by explorer id. */
  private readonly _dataExplorerStamps = new Map<string, string>();
  // The title each open Data Explorer was opened with, by comm id.
  // HTML reports opened in the Viewer as files (#74).
  private readonly _outputFiles = new OutputFiles();
  // Plots sent to the Plots pane as positron.plot comms (#74).
  private readonly _plots = new Map<string, SasPlot>();
  private _plotCount = 0;
  private readonly _dataExplorerListeners = new Map<string, Disposable[]>();

  // The Variables pane's comm: macro variables and WORK tables (#158).
  private _variables: SasVariables | undefined;
  private _variablesListeners: Disposable[] = [];
  /** The GLOBAL macro variables this SAS session started with. */
  private _startupMacros = new StartupMacros();

  // Event emitters
  private _onDidReceiveRuntimeMessage =
    new EventEmitter<LanguageRuntimeMessage>();
  private _onDidChangeRuntimeState = new EventEmitter<RuntimeState>();
  private _onDidEndSession = new EventEmitter<LanguageRuntimeExit>();
  private _onDidUpdateResourceUsage = new EventEmitter<unknown>();

  // Typed event emitters for specific message types (for Positron console)
  private _onDidReceiveRuntimeMessageStream =
    new EventEmitter<LanguageRuntimeMessage>();
  private _onDidReceiveRuntimeMessageOutput =
    new EventEmitter<LanguageRuntimeMessage>();
  private _onDidReceiveRuntimeMessageError =
    new EventEmitter<LanguageRuntimeMessage>();

  readonly onDidReceiveRuntimeMessage = this._onDidReceiveRuntimeMessage.event;
  readonly onDidChangeRuntimeState = this._onDidChangeRuntimeState.event;
  readonly onDidEndSession = this._onDidEndSession.event;
  readonly onDidUpdateResourceUsage = this._onDidUpdateResourceUsage.event;

  // Typed events
  readonly onDidReceiveRuntimeMessageStream = this._onDidReceiveRuntimeMessageStream.event;
  readonly onDidReceiveRuntimeMessageOutput = this._onDidReceiveRuntimeMessageOutput.event;
  readonly onDidReceiveRuntimeMessageError = this._onDidReceiveRuntimeMessageError.event;

  // Store metadata directly as readonly property (like Python runtime does)
  readonly metadata: RuntimeSessionMetadata;

  // Session metadata properties - access through metadata
  get sessionId(): string {
    return this.metadata.sessionId;
  }

  get sessionMode(): RuntimeSessionMetadata["sessionMode"] {
    return this.metadata.sessionMode;
  }

  get notebookUri(): RuntimeSessionMetadata["notebookUri"] {
    return this.metadata.notebookUri;
  }

  get workingDirectory(): RuntimeSessionMetadata["workingDirectory"] {
    return this.metadata.workingDirectory;
  }

  constructor(
    runtimeMetadata: LanguageRuntimeMetadata,
    sessionMetadata: RuntimeSessionMetadata,
    profileName: string,
    // A SAS session on the server to attach to, instead of starting SAS: a
    // persistent SSH session or a SAS Viya compute session, after a reload,
    // or from "Attach to SAS Session".
    private _attachTo?: string,
  ) {
    this._runtimeMetadata = runtimeMetadata;
    this.runtimeMetadata = runtimeMetadata;  // public read-only alias required by Positron API
    this.metadata = sessionMetadata;
    this._profileName = profileName;
    this._computeContext = effectiveContext(
      profileConfig.getProfileByName(profileName),
    );

    // Listen for incoming runtime messages (from Positron to us)
    // This is needed to handle RPC requests for connections
    console.log("Session constructor: setting up message routing");

    // Add a test listener to verify events work
    this.onDidReceiveRuntimeMessage((msg) => {
      console.log(`!!! Event fired and received internally !!!`, msg.type);
    });
    console.log("Test listener added to onDidReceiveRuntimeMessage");
  }

  get runtimeInfo(): LanguageRuntimeInfo | undefined {
    return this._runtimeInfo;
  }

  /** The connection profile this console runs. */
  get profileName(): string {
    return this._profileName;
  }

  /**
   * The SAS Viya compute context this console runs in, fixed for its life;
   * undefined for other connection types and direct connections.
   */
  get computeContext(): string | undefined {
    return this._computeContext;
  }

  /**
   * Start the SAS session
   */
  async start(): Promise<LanguageRuntimeInfo> {
    console.log("SAS Runtime Session: start() called");
    console.log("Session ID:", this.sessionId);
    console.log("Session mode:", this.sessionMode);

    // A restored console: Positron starts it only once it is among its
    // sessions, so other code no longer starts a console in its place.
    restoreSettled(this.sessionId);
    this.setState(RuntimeState.Starting);

    try {
      // Identify the user and session so submissions can be traced (#58).
      const profile = profileConfig.getProfileByName(this._profileName);
      const connectionType =
        profile && "connectionType" in profile ? String(profile.connectionType) : "";
      this._identity = getSessionIdentity(this.sessionId, this._profileName, connectionType);
      setSessionTags(buildSessionTags(this._identity));

      // A SAS session of this runtime's profile, owned by this console
      // (#88, #89).
      this._sasSession = createSessionForProfile(this._profileName, {
        context: this._computeContext,
        attachTo: this._attachTo,
      });
      console.log("SAS session obtained:", !!this._sasSession);

      // Setup session with profile
      let attachNote: string | undefined;
      try {
        await this._sasSession.setup(true);
        if (this._attachTo) {
          attachNote = "Attached to the SAS session that was running on the server.";
        }
      } catch (error) {
        if (!(this._attachTo && error instanceof SessionGoneError)) {
          throw error;
        }
        // The session ended on the server (idle timeout, or ended
        // elsewhere): start a new one.
        attachNote =
          "The SAS session this console was attached to has ended on the server. This is a new SAS session.";
        this._attachTo = undefined;
        this._sasSession = createSessionForProfile(this._profileName, {
          context: this._computeContext,
        });
        await this._sasSession.setup(true);
      }
      // A persistent SSH session or a reconnecting Viya one: remembered, so a
      // reload reattaches.
      const remoteId = persistentSessionIdOf(this._sasSession);
      if (remoteId && this.sessionMode !== LanguageRuntimeSessionMode.Background) {
        await recordConsole(this.sessionId, {
          profile: this._profileName,
          remoteId,
        });
      }

      // Session-log handler (connection/startup messages only).
      this._sasSession.onSessionLogFn = (logs) => {
        logs.forEach((log) => {
          this.emitLogMessage(log.line, log.type, this._currentExecutionId);
        });
      };

      // Execution-log handler is set per-execution in execute() so we can
      // accumulate all log lines for diagnostics. Set a default no-op here so
      // the REST session never calls an undefined handler between executions.
      this._sasSession.onExecutionLogFn = () => {};

      // Warm-up: run a trivial query to ensure the compute session is fully
      // initialized before any real queries hit it. Without this, the first
      // silentExecute often returns empty because the session isn't ready.
      // The extra delay lets the SSH stream fully drain any residual buffered data.
      this._identity.sasUser = await this.getSasUser(profile);
      await this._sasSession.run(
        `options nosource nonotes; ${buildIdentityMacroCode(this._identity)} %put; options notes source;`,
      );
      await new Promise((r) => setTimeout(r, 500));

      // An SSH profile without saspath: say where SAS was found.
      const foundSas = foundSasPathOf(this._sasSession);
      const notes = [
        consoleBanner(this._profileName, this._computeContext),
        ...(foundSas ? [`Using SAS at ${foundSas} on the server.`] : []),
        ...(attachNote ? [attachNote] : []),
      ];
      this._runtimeInfo = {
        banner: notes.join("\n"),
        implementation_version: "9.4+",
        language_version: "9.4+",
        startup_time: Date.now(),
        extra: {
          profile: this._profileName,
        },
      };

      this.setState(RuntimeState.Ready);
      void this.detectSasUser(profile);

      // DISABLED: Auto-execution on session start
      // Enable ODS HTML5 output for plots (now called manually when first plot is needed)
      // console.log("Enabling ODS HTML5 output...");
      // this._sasSession.run(`
      //   ods html5 path='/tmp' file='sas_output.html';
      // `).catch((error) => {
      //   console.error("Failed to enable ODS HTML5:", error);
      // });

      console.log("SAS Runtime Session: start() completed successfully");
      console.log("Returning runtime info:", this._runtimeInfo);

      // Open the Connections pane comm for Console sessions.
      // Background sessions (implicit startup) skip this — index.ts will
      // start a Console session which then opens its own connection.
      if (this.sessionMode !== LanguageRuntimeSessionMode.Background) {
        setTimeout(() => this.openConnection(), 2000);
        registerConsoleSession(this);
        this.activate();
        this.startSharedStorageCheck();
      }

      return this._runtimeInfo;
    } catch (error) {
      this.setState(RuntimeState.Exited);
      throw error;
    }
  }

  /**
   * Make this console reachable by coding agents (file commands), and check
   * in the background whether SAS sees the workspace's files (#155). The
   * check runs once per console; the result is part of
   * SAS.agent.listSessions.
   */
  private startSharedStorageCheck(): void {
    this._unregisterAgent?.();
    this._unregisterAgent = registerAgentSession(this.sessionId, this);
    const folder = workspace.workspaceFolders?.[0];
    let check: Promise<SharedStorage>;
    if (this._identity?.connectionType === ConnectionType.Stdio) {
      check = Promise.resolve({
        shared: true,
        note: "SAS runs on the same machine as Positron.",
      });
    } else if (!folder || folder.uri.scheme !== "file") {
      check = Promise.resolve({
        shared: null,
        note: "No local workspace folder is open, so there was nothing to check.",
      });
    } else {
      check = probeSharedStorage(this, folder.uri.fsPath);
    }
    setSharedStorageCheck(this.sessionId, check);
  }

  /**
   * Make this the active SAS session: the one SAS editors and LM tools use.
   */
  activate(): void {
    // Make this session's SasClient available to LM tools.
    setActiveAssistantClient(this.getSasClient(), this._profileName);
    setActiveSession(this);
  }

  /** The SAS-side account: the signed-in Viya user, or the profile username. */
  /**
   * Show who SAS runs as: the profile's user at once, where it names one,
   * then the user SAS reports (&SYSUSERID), which can be someone else (a
   * run-as compute context, a different ssh login). A SAS Viya profile's
   * sign-in is the account, which the status bar tracks separately.
   */
  private async detectSasUser(
    profile: ReturnType<typeof profileConfig.getProfileByName>,
  ): Promise<void> {
    if (this.sessionMode === LanguageRuntimeSessionMode.Background) {
      return;
    }
    const profileName = this._profileName;
    try {
      if (
        profile &&
        "connectionType" in profile &&
        profile.connectionType !== ConnectionType.Rest
      ) {
        const configured = await this.getSasUser(profile);
        if (configured && !userStore.get(profileName)?.session) {
          userStore.setSession(profileName, { user: configured });
        }
      }
      const reported = await this.getSasClient().getSessionUser();
      if (reported && this._sasSession) {
        userStore.setSession(profileName, reported);
      }
    } catch (error) {
      console.warn("Could not read the SAS session user:", error);
    }
  }

  private async getSasUser(
    profile: ReturnType<typeof profileConfig.getProfileByName>,
  ): Promise<string | undefined> {
    if (!profile || !("connectionType" in profile)) {
      return undefined;
    }
    if (profile.connectionType === ConnectionType.Rest) {
      try {
        const session = await authentication.getSession("SAS", [], { silent: true });
        return session?.account.label;
      } catch {
        return undefined;
      }
    }
    // An SSH profile without username signs in as the local user.
    if (profile.connectionType === ConnectionType.SSH) {
      return sshUsername(profile);
    }
    return "username" in profile && typeof profile.username === "string"
      ? profile.username
      : undefined;
  }

  /** Open the Connections Pane comm for this session. */
  private openConnection(): void {
    this.closeConnection();

    const profile = profileConfig.getProfileByName(this._profileName);
    const host = this.getProfileHost(profile);

    // Data Connections pane: register as a source instead of opening comms,
    // which Positron would dispose.
    const dataConnections = getDataConnectionsDriver();
    if (dataConnections) {
      const serverFiles = this.createServerFilesBrowser();
      this._dataConnectionSource = dataConnections.addSource({
        profileName: this._profileName,
        host,
        client: this.getSasClient(),
        openDataExplorer: (lib, mem) => this.openDataExplorer(lib, mem),
        serverFiles,
        openServerDataFile: serverFiles
          ? (segments) => openServerDataFile(this, serverFiles, segments)
          : undefined,
      });
      return;
    }

    const name = `SAS (${this._profileName})`;
    const conn = new SasConnection(
      this.getSasClient(),
      name,
      this._profileName,
      host,
      (lib, mem) => this.openDataExplorer(lib, mem),
    );

    const dataListener = conn.onDidEmitData(({ messageId, data }) => {
      this.fireCommMessage("comm_data", { comm_id: conn.id, parent_id: messageId, data });
    });
    this._connectionListeners = [dataListener];
    this._connection = conn;

    // Pass the same params as the old createClient call so Positron recognises
    // the connection driver.
    this.fireCommMessage("comm_open", {
      comm_id: conn.id,
      target_name: RuntimeClientType.Connection,
      data: {
        name,
        language_id: "sas",
        host,
        type: "SAS",
        code: `/* SAS profile: ${this._profileName} */`,
      },
    });
    // Ask the Connections Pane to focus.
    this.fireCommMessage("comm_data", {
      comm_id: conn.id,
      data: { method: "focus", params: {} },
    });

    // Also open server files connection for REST/Viya profiles.
    this.openServerFilesConnection();
  }

  private closeConnection(): void {
    this._dataConnectionSource?.dispose();
    this._dataConnectionSource = undefined;
    if (!this._connection) {
      return;
    }
    this.fireCommMessage("comm_closed", { comm_id: this._connection.id, data: {} });
    this._connectionListeners.forEach((d) => d.dispose());
    this._connectionListeners = [];
    this._connection.dispose();
    this._connection = undefined;
  }

  /** Open the Server Files connection comm (REST/Viya only). */
  /** File system browser for REST (Viya) profiles; undefined otherwise. */
  private createServerFilesBrowser(): ServerFilesBrowser | undefined {
    const profile = profileConfig.getProfileByName(this._profileName);
    if (!profile || typeof profile !== "object") {
      return undefined;
    }
    if (!("connectionType" in profile) || profile.connectionType !== ConnectionType.Rest) {
      return undefined;
    }

    const sessionId = this._sasSession?.sessionId?.();
    if (!sessionId) {
      return undefined;
    }

    // Determine file navigation root from profile settings
    const fileNavigationRoot =
      "fileNavigationRoot" in profile && typeof profile.fileNavigationRoot === "string"
        ? profile.fileNavigationRoot
        : "USER";
    const fileNavigationCustomRootPath =
      "fileNavigationCustomRootPath" in profile && typeof profile.fileNavigationCustomRootPath === "string"
        ? profile.fileNavigationCustomRootPath
        : "";

    return new ServerFilesBrowser(
      sessionId,
      fileNavigationRoot,
      fileNavigationCustomRootPath,
    );
  }

  private openServerFilesConnection(): void {
    this.closeServerFilesConnection();

    const browser = this.createServerFilesBrowser();
    if (!browser) {
      return;
    }

    const profile = profileConfig.getProfileByName(this._profileName);
    const host = this.getProfileHost(profile);
    const name = `SAS Server Files (${this._profileName})`;

    const conn = new SasServerFilesConnection(
      browser,
      name,
      this._profileName,
      host,
      (segments) => openServerDataFile(this, browser, segments),
    );

    const dataListener = conn.onDidEmitData(({ messageId, data }) => {
      this.fireCommMessage("comm_data", { comm_id: conn.id, parent_id: messageId, data });
    });
    this._serverConnectionListeners = [dataListener];
    this._serverConnection = conn;

    this.fireCommMessage("comm_open", {
      comm_id: conn.id,
      target_name: RuntimeClientType.Connection,
      data: {
        name,
        language_id: "sas",
        host,
        type: "SAS Server Files",
        code: `/* SAS Server Files: ${this._profileName} */`,
      },
    });
  }

  private closeServerFilesConnection(): void {
    if (!this._serverConnection) {
      return;
    }
    this.fireCommMessage("comm_closed", { comm_id: this._serverConnection.id, data: {} });
    this._serverConnectionListeners.forEach((d) => d.dispose());
    this._serverConnectionListeners = [];
    this._serverConnection.dispose();
    this._serverConnection = undefined;
  }

  /** Open a Data Explorer comm for a dataset and return its id. */
  openDataExplorer(lib: string, mem: string, title = `${lib}.${mem}`): string {
    const explorer = new SasDataExplorer(
      this.getSasClient(),
      lib,
      mem,
      title,
      profileSamplingSetting(),
    );
    explorer.onDidSample((info) => this.announceSample(explorer, info));
    this._dataExplorers.set(explorer.id, explorer);

    const dataListener = explorer.onDidEmitData(({ messageId, data }) => {
      this.fireCommMessage("comm_data", { comm_id: explorer.id, parent_id: messageId, data });
    });
    const eventListener = explorer.onDidEmitEvent((data) => {
      this.fireCommMessage("comm_data", { comm_id: explorer.id, data });
    });
    this._dataExplorerListeners.set(explorer.id, [dataListener, eventListener]);

    // Pre-warm: fetch columns and row count before opening the comm so the
    // first get_state / get_data_values from Positron can respond instantly.
    explorer.warmUp().then(() => {
      this.fireCommMessage("comm_open", {
        comm_id: explorer.id,
        target_name: "positron.dataExplorer",
        data: { title },
      });
      // Remember the dataset's state, to refresh the explorer after a run
      // that changes it. Opening read it already, normally.
      if (explorer.stamp !== undefined) {
        this._dataExplorerStamps.set(explorer.id, explorer.stamp);
        return;
      }
      this.getSasClient()
        .getDatasetStamps([explorer])
        .then((stamps) => {
          const stamp = stamps.get(`${explorer.lib}.${explorer.mem}`.toUpperCase());
          if (stamp && this._dataExplorers.has(explorer.id)) {
            this._dataExplorerStamps.set(explorer.id, stamp.stamp);
          }
        })
        .catch(() => {});
    }).catch(() => {
      // Open anyway even if warm-up fails — Positron will retry on demand.
      this.fireCommMessage("comm_open", {
        comm_id: explorer.id,
        target_name: "positron.dataExplorer",
        data: { title },
      });
    });
    return explorer.id;
  }

  /**
   * Say that an explorer's column summaries come from a sample of a large
   * table, and offer to calculate them from every row.
   */
  private announceSample(explorer: SasDataExplorer, info: ProfileSampleInfo): void {
    const useAll = l10n.t("Use all rows");
    void window
      .showInformationMessage(
        l10n.t(
          "Column summaries of {title} use a sample of {sample} of {total} rows.",
          {
            title: explorer.title,
            sample: info.sampleRows.toLocaleString("en-US"),
            total: info.totalRows.toLocaleString("en-US"),
          },
        ),
        useAll,
      )
      .then((choice) => {
        if (choice === useAll && this._dataExplorers.has(explorer.id)) {
          explorer.useAllRows();
        }
      });
  }

  /**
   * Resolves true once the Data Explorer with this id shows its first rows,
   * false if it closed or never existed.
   */
  dataExplorerLoaded(id: string): Promise<boolean> {
    return this._dataExplorers.get(id)?.loaded ?? Promise.resolve(false);
  }

  private closeDataExplorer(id: string): void {
    const explorer = this._dataExplorers.get(id);
    if (!explorer) {
      return;
    }
    this.fireCommMessage("comm_closed", { comm_id: id, data: {} });
    this._dataExplorerListeners.get(id)?.forEach((d) => d.dispose());
    this._dataExplorerListeners.delete(id);
    explorer.dispose();
    this._dataExplorers.delete(id);
    this._dataExplorerStamps.delete(id);
  }

  /**
   * Refresh the open Data Explorers whose datasets changed: their
   * modification time, rows or columns differ from when they were last
   * read. Views have no modification time, so their explorers always reload.
   */
  private async refreshDataExplorers(): Promise<void> {
    const explorers = [...this._dataExplorers.values()];
    if (explorers.length === 0) {
      return;
    }
    const stamps = await this.getSasClient().getDatasetStamps(explorers);
    for (const explorer of explorers) {
      const stamp = stamps.get(`${explorer.lib}.${explorer.mem}`.toUpperCase());
      if (!stamp || !this._dataExplorers.has(explorer.id)) {
        continue;
      }
      const previous = this._dataExplorerStamps.get(explorer.id);
      this._dataExplorerStamps.set(explorer.id, stamp.stamp);
      if (stamp.memtype === "VIEW" || previous !== stamp.stamp) {
        await explorer.refresh();
      }
    }
  }

  /** The datasets open in a Data Explorer of this session, with their titles. */
  listDataExplorers(): Array<{ title: string; lib: string; mem: string }> {
    return [...this._dataExplorers.values()].map((explorer) => ({
      title: explorer.title,
      lib: explorer.lib,
      mem: explorer.mem,
    }));
  }

  /**
   * Send each PNG graph in `html` to the Plots pane as a positron.plot comm.
   * The pre-rendered image is what positron.ai.getCurrentPlotUri() returns,
   * which is how Posit Assistant sees plots. Returns the number of plots.
   */
  private openPlots(html: string, code: string, executionId: string): number {
    let count = 0;
    for (const data of extractPngImages(html)) {
      const size = pngSize(data);
      if (!size) {
        continue;
      }
      const plot: SasPlot = {
        id: uuidv4(),
        name: `SAS plot ${++this._plotCount}`,
        data,
        size,
        code,
        executionId,
      };
      this._plots.set(plot.id, plot);
      this.fireCommMessage("comm_open", {
        comm_id: plot.id,
        target_name: RuntimeClientType.Plot,
        parent_id: executionId,
        data: { pre_render: renderedPlot(plot) },
      });
      count++;
    }
    return count;
  }

  /** Answer Positron's RPCs on a plot comm. SAS can't re-render at a new size. */
  private handlePlotMessage(
    plot: SasPlot,
    messageId: string,
    message: Record<string, unknown>,
  ): void {
    let data: unknown;
    switch (message.method) {
      case "render":
        data = { result: renderedPlot(plot) };
        break;
      case "get_intrinsic_size":
        data = { result: { ...plot.size, unit: "pixels", source: "SAS" } };
        break;
      case "get_metadata":
        data = {
          result: {
            name: plot.name,
            kind: "SAS",
            execution_id: plot.executionId,
            code: plot.code,
          },
        };
        break;
      default:
        data = {
          error: { code: -32601, message: `Unknown method: ${String(message.method)}` },
        };
    }
    this.fireCommMessage("comm_data", { comm_id: plot.id, parent_id: messageId, data });
  }

  private closePlot(id: string): void {
    if (this._plots.delete(id)) {
      this.fireCommMessage("comm_closed", { comm_id: id, data: {} });
    }
  }

  private closeAllClients(): void {
    this.closeVariables();
    for (const id of [...this._plots.keys()]) {
      this.closePlot(id);
    }
    for (const id of [...this._dataExplorers.keys()]) {
      this.closeDataExplorer(id);
    }
    this.closeServerFilesConnection();
    this.closeConnection();
  }

  private fireCommMessage(
    type: "comm_open" | "comm_data" | "comm_closed",
    fields: { comm_id: string; data: unknown; parent_id?: string; target_name?: string },
  ): void {
    const msg = {
      id: uuidv4(),
      parent_id: fields.parent_id ?? "",
      when: new Date().toISOString(),
      type,
      ...fields,
    };
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    this._onDidReceiveRuntimeMessage.fire(msg as unknown as LanguageRuntimeMessage);
  }

  /**
   * Get host/endpoint from profile
   */
  private getProfileHost(profile: unknown): string {
    if (!profile || typeof profile !== "object") {
      return "localhost";
    }
    // ViyaProfile has endpoint
    if ("endpoint" in profile && typeof profile.endpoint === "string") {
      return profile.endpoint;
    }
    // SSH/IOM/COM profiles have host
    if ("host" in profile && typeof profile.host === "string") {
      return profile.host;
    }
    return "localhost";
  }

  /**
   * Execute code in the SAS session
   */
  /**
   * Wrap console code for submission. When the code came from the active SAS
   * editor (Run Selection, or the statement at the cursor), it is submitted
   * through a SASCodeDocument for that range, so SAS log problems map back
   * to the editor and the Problems pane after the run (#68). Code typed into
   * the console or generated by Positron Assistant has no source document,
   * so it gets no editor diagnostics.
   */
  private buildSubmission(
    code: string,
    id: string,
  ): {
    codeDoc: SASCodeDocument | undefined;
    wrappedCode: string;
    /** The saved program this run is all of, for SAS.output.saveNextToProgram. */
    program?: Uri;
  } {
    const hasOdsHtml = /\bods\s+html5?\b/i.test(code);
    // Generate a UUID body filename so the SSH session's extractOutputHtmlFileName
    // can detect it and retrieve the HTML output file after execution.
    const bodyId = uuidv4();
    // Traceability tag (#58): added to an existing line, never as a new one.
    const tag = buildSubmissionComment(this._identity, id);

    const editor = window.activeTextEditor;
    const document = editor?.document;
    const range =
      document?.languageId === "sas"
        ? locateCodeInDocument(
            document.getText(),
            code,
            document.offsetAt(editor!.selection.active),
          )
        : undefined;
    // Only a run of the whole saved program writes files (#255), so running a
    // selection never replaces the output of the full program.
    const program =
      document && range && !document.isUntitled
        && code.trim() === document.getText().trim()
        ? document.uri
        : undefined;
    // SAS in line mode lists to the log, so the listing of a run that is to be
    // saved goes to a file the connection reads back (stdio and SSH).
    const saveListing =
      !!program &&
      !hasOdsHtml &&
      isSaveNextToProgramEnabled() &&
      listingFromFile(this._identity.connectionType);
    const odsOpen = odsOpenCode(
      bodyId,
      saveListing,
      usesItcBridge(profileConfig.getProfileByName(this._profileName)),
    );
    const postamble = saveListing
      ? CONSOLE_POSTAMBLE_WITH_LISTING
      : CONSOLE_POSTAMBLE;

    if (document && range) {
      const codeDoc = new SASCodeDocument({
        ...getCodeDocumentConstructionParameters(document, {
          selections: [
            new Selection(
              document.positionAt(range.start),
              document.positionAt(range.end),
            ),
          ],
          preamble: hasOdsHtml
            ? tag
            : `${CONSOLE_OPTIONS} ${tag}\n${odsOpen}`,
          postamble: hasOdsHtml ? undefined : postamble,
        }),
        // ODS is opened by the preamble above, not by SASCodeDocument.
        outputHtml: false,
      });
      return {
        codeDoc,
        wrappedCode: codeDoc.getWrappedCode(),
        program,
      };
    }

    return {
      codeDoc: undefined,
      wrappedCode: tagCode(
        hasOdsHtml
          ? code
          : `${CONSOLE_OPTIONS}\n${odsOpen}\n${code}\n${postamble}`,
        tag,
      ),
    };
  }

  execute(
    code: string,
    id: string,
    _mode: RuntimeCodeExecutionMode,
    _errorBehavior: RuntimeErrorBehavior,
  ): void {
    console.log(`Execute called with code:`, code.substring(0, 100), `... (id: ${id})`);

    if (!this._sasSession) {
      this.emitErrorMessage("SAS session not initialized", id);
      return;
    }

    // Build the submission now, synchronously and before any await, while
    // the active editor is still the one the code was run from.
    const { codeDoc, wrappedCode, program } = this.buildSubmission(code, id);

    // Track execution ID and reset per-execution counters
    this._currentExecutionId = id;
    this._execErrorCount = 0;
    this._execWarningCount = 0;
    this._execErrorLines = [];
    this._logFilter = getConsoleLogOutput();
    this._classifyLogLine = createLogLineClassifier();

    // Clear stale diagnostics from the previous run so squiggles don't linger.
    if (codeDoc?.getUri()) {
      sasDiagnostic.ignoreAll(Uri.parse(codeDoc.getUri()));
    }

    this.setState(RuntimeState.Busy);

    // Send a "state: busy" message on the message stream so the assistant
    // knows execution has started.
    this.fireStateMessage("busy", id);

    // Send "input" message to echo the code (Positron protocol).
    const inputMessage: LanguageRuntimeMessage & { code: string; execution_count: number } = {
      id: uuidv4(),
      parent_id: id,
      when: new Date().toISOString(),
      type: "input",
      code,
      execution_count: 0,
      data: undefined,
    };
    this._onDidReceiveRuntimeMessage.fire(inputMessage);

    const startedAt = Date.now();
    void auditLog.write({
      event: "input",
      ts: new Date(startedAt).toISOString(),
      ...this._identity,
      executionId: id,
      code,
    });
    const auditComplete = (status: "ok" | "error") =>
      void auditLog.write({
        event: "complete",
        ts: new Date().toISOString(),
        positronSessionId: this._identity.positronSessionId,
        executionId: id,
        status,
        errorCount: this._execErrorCount,
        warningCount: this._execWarningCount,
        durationMs: Date.now() - startedAt,
      });

    // Collect every log line so we can run the existing parseLog→diagnostics
    // pipeline after execution. All types are needed: 'source' lines carry
    // the line-number info that parseLog uses to map errors to file positions.
    const executionLogs: LogLine[] = [];

    console.log(`Code wrapping: mapped to editor=${!!codeDoc}`);

    // Wait for any in-flight silent execution to finish, then install our log
    // handler and run user code. User code takes priority: we reject all
    // queued (not yet started) silent executions so we don't loop waiting for
    // an ever-growing queue to drain. We only need to wait for the single
    // currently-running silent execution (if any) to complete.
    const runWhenReady = async () => {
      // Reject all queued-but-not-started silent executions to avoid waiting.
      const pending = this._silentQueue.splice(0);
      for (const item of pending) {
        item.reject(new Error("Preempted by user execution"));
      }
      // Wait for the currently in-flight silent execution (at most one).
      if (this._silentRunning && this._silentDonePromise) {
        await this._silentDonePromise;
      }
      // Console runs append to the SAS Log channel without showing it, so
      // the panel stays on the Console. The editor Run command sets its own
      // file name before each run.
      setFileName("Console");
      this._sasSession!.onExecutionLogFn = (logs) => {
        executionLogs.push(...logs);
        // Show the user's log, without the lines our wrapper code produces.
        const visible = logs
          .filter((log) => !isWrapperLogLine(log.line))
          .map((log) => ({ ...log, line: stripSubmissionTag(log.line) }));
        visible.forEach((log) => {
          this.emitLogMessage(log.line, log.type, this._currentExecutionId);
        });
        appendSessionLogFn(visible);
      };
      // Job tags are REST-only; ITC reads its second run() argument as a
      // skipPageHeaders flag, so don't pass anything there.
      return this._identity.connectionType === ConnectionType.Rest
        ? this._sasSession!.run(wrappedCode, {
            jobTags: buildJobTags(this._identity, id),
          })
        : this._sasSession!.run(wrappedCode);
    };

    runWhenReady()
      .then(async (result) => {
        console.log(`Execution completed. Full result object:`, result);
        console.log(`  - html5 length: ${result.html5?.length || 0}`);
        console.log(`  - html5 value: ${result.html5?.substring(0, 200) || 'empty'}`);
        console.log(`  - title: ${result.title || 'empty'}`);

        auditComplete(this._execErrorCount > 0 ? "error" : "ok");

        // SAS.output.saveNextToProgram (#255): the log the console showed,
        // without the lines of the code the extension adds, and the report.
        if (program) {
          void saveProgramOutput(program, {
            log: logText(
              executionLogs
                .filter((log) => !isWrapperLogLine(log.line))
                .map((log) => ({ line: stripSubmissionTag(log.line) })),
            ),
            listing: result.listing,
            html: result.html5,
          });
        }

        if (result.html5 && result.html5.trim()) {
          // Open the report first and the plots after it, so a run with
          // graphs ends with the Plots pane in front, as in R and Python.
          // Both happen before idle, when Posit Assistant looks for a plot.
          await this.emitOutputMessage(result.html5, "text/html", id);
          const plotCount = this.openPlots(result.html5, code, id);
          // Posit Assistant reads only the text/plain result and Plots-pane
          // plots, so the result carries the output as text (#74). The
          // console shows the short text/html note instead.
          const where =
            plotCount > 0
              ? `the Viewer pane, ${plotCount} plot(s) in the Plots pane`
              : "the Viewer pane";
          this.emitExecuteResult(
            `SAS output (shown in ${where}):\n${htmlToText(result.html5)}`,
            id,
            `<span>SAS output shown in ${where}.</span>`,
          );
        }

        // Update VS Code diagnostics (squiggles + "Fix with Assistant" / "Explain with Assistant")
        // using the same parseLog pipeline as the VS Code run command.
        if (codeDoc) {
          sasDiagnostic.updateDiagnostics(executionLogs, codeDoc).catch(() => {});
        }

        // Emit execution summary. Errors use the structured error message type
        // so Positron shows "Fix / Explain" with the full SAS error text. The
        // individual error lines were already streamed to stderr above, so the
        // error message here serves as the clickable entry point for the assistant.
        if (this._execErrorCount > 0) {
          const warningNote = this._execWarningCount > 0
            ? ` (and ${this._execWarningCount} warning(s))`
            : "";
          const detail = `Code:\n${code}\n\nErrors:\n${this._execErrorLines.join("\n")}`;
          this.emitErrorMessage(detail, id, warningNote);
        } else if (this._execWarningCount > 0) {
          // Shown even when the console hides warning lines.
          this.emitStream(
            `⚠ ${this._execWarningCount} warning(s)`,
            "stderr",
            id,
          );
        }

        // Notify the Connections pane to refresh its tree.
        if (this._connection) {
          this.fireCommMessage("comm_data", {
            comm_id: this._connection.id,
            data: { method: "update", params: {} },
          });
        }

        // Invalidate cached row counts in any open Data Explorers so their
        // next get_state reflects the current table contents.
        for (const explorer of this._dataExplorers.values()) {
          explorer.invalidateCache();
        }

        // Send a "state: idle" message on the message stream so the assistant
        // knows execution is complete. This MUST be sent before setState()
        // — otherwise drainSilentQueue fires and the assistant never receives
        // its completion signal.
        this.fireStateMessage("idle", id);
        console.log(`Sent state:idle message`);

        this.setState(RuntimeState.Idle);
        console.log(`Execution complete, state set to Idle`);

        // Update the Variables pane. First, so its hidden query reads the
        // automatic macro variables before any other hidden step resets them.
        this._variables?.refresh().catch((error) => {
          console.warn("SAS Variables: refresh failed", error);
        });

        // Refresh the Data Explorers whose datasets the run changed. After
        // idle, so it runs after anything queued while the code ran.
        this.refreshDataExplorers().catch(() => {});

        // Show librefs the run assigned (or cleared) in the Data Connections pane.
        getDataConnectionsDriver()
          ?.refreshLibrariesIfChanged(this._profileName)
          .catch(() => {});
      })
      .catch((error) => {
        console.error(`Execution error:`, error);
        auditComplete("error");
        this.emitErrorMessage(error.message || String(error), id);

        // Send "state: idle" so the assistant knows execution finished (even on error).
        this.fireStateMessage("idle", id);

        this.setState(RuntimeState.Idle);
      });
  }

  /**
   * Check if a code fragment is complete
   */
  async isCodeFragmentComplete(
    code: string,
  ): Promise<RuntimeCodeFragmentStatus> {
    // For SAS, we can use simple heuristics
    // A code fragment is complete if it doesn't end with a semicolon continuation
    const trimmed = code.trim();
    if (trimmed.endsWith(";") || trimmed === "") {
      return RuntimeCodeFragmentStatus.Complete;
    }
    return RuntimeCodeFragmentStatus.Incomplete;
  }

  /**
   * Interrupt the running code
   */
  async interrupt(): Promise<void> {
    if (this._sasSession?.cancel) {
      await this._sasSession.cancel();
      this.setState(RuntimeState.Idle);
      return;
    }
    // SSH and stdio sessions cannot cancel a submission (#90). SAS keeps
    // running it, so the state stays Busy; the run's completion sets Idle.
    // Offer a restart, which ends the SAS process.
    const restart = "Restart Session";
    void window
      .showWarningMessage(
        interruptNotSupportedMessage(this._identity?.connectionType ?? ""),
        restart,
      )
      .then((choice) => {
        if (choice === restart) {
          void getPositronApi()?.runtime.restartSession(this.sessionId);
        }
      });
  }

  /**
   * Restart the session
   */
  async restart(_workingDirectory?: string): Promise<void> {
    await this.shutdown(RuntimeExitReason.Restart);
    await this.start();
  }

  /**
   * Shutdown the session
   */
  async shutdown(exitReason: RuntimeExitReason): Promise<void> {
    this._unregisterAgent?.();
    this._unregisterAgent = undefined;
    this.closeAllClients();
    void this._outputFiles.dispose();
    if (this.sessionMode !== LanguageRuntimeSessionMode.Background) {
      unregisterConsoleSession(this);
    }
    this._sasClient = undefined;
    if (this.sessionMode !== LanguageRuntimeSessionMode.Background) {
      userStore.setSession(this._profileName, undefined);
    }
    // A restart starts a new SAS, so its startup variables are recorded again.
    this._startupMacros = new StartupMacros();

    if (this._sasSession) {
      await this._sasSession.close();
      this._sasSession = undefined;
    }
    // A restart attaches to nothing: it starts a new SAS session.
    this._attachTo = undefined;
    await forgetConsole(this.sessionId);

    this.setState(RuntimeState.Exited);

    const exitMessage = {
      runtime_name: this._runtimeMetadata?.runtimeName || "SAS Session",
      exit_code: 0,
      reason: exitReason,
      message: exitReason === RuntimeExitReason.Restart
        ? "Session restarting"
        : "Session ended",
    };

    console.log(`Firing onDidEndSession with:`, exitMessage);
    console.log(`Exit message fields:`, {
      runtime_name: exitMessage.runtime_name,
      exit_code: exitMessage.exit_code,
      reason: exitMessage.reason,
      message: exitMessage.message,
    });
    console.log(`Exit message as JSON:`, JSON.stringify(exitMessage));

    this._onDidEndSession.fire(exitMessage);
    console.log(`onDidEndSession fired`);
  }

  /**
   * Force quit the session
   */
  async forceQuit(): Promise<void> {
    await this.shutdown(RuntimeExitReason.ForcedQuit);
  }

  /**
   * Get dynamic state
   */
  async getDynState(): Promise<LanguageRuntimeDynState> {
    const dynState: LanguageRuntimeDynState & {
      sessionName: string;
      inputPrompt: string;
      continuationPrompt: string;
    } = {
      online_state:
        this._state === RuntimeState.Ready || this._state === RuntimeState.Idle
          ? RuntimeOnlineState.Online
          : RuntimeOnlineState.Offline,
      // Add additional fields that Positron expects
      sessionName: consoleSessionName(this._profileName, this._computeContext),
      inputPrompt: "sas> ",
      continuationPrompt: "... ",
    };
    console.log("getDynState called, returning:", dynState);
    return dynState;
  }

  async createClient(
    id: string,
    type: RuntimeClientType,
    _params: Record<string, unknown>,
    _metadata?: Record<string, unknown>,
  ): Promise<void> {
    // Positron asks for the Variables comm itself. The other comms are
    // opened from here: openConnection, openDataExplorer, openPlots.
    if (
      type === RuntimeClientType.Variables &&
      workspace.getConfiguration("SAS").get<boolean>("variablesPane.enabled", true)
    ) {
      this.openVariables(id);
    }
  }

  /** Open the Variables comm Positron asked for, replacing an earlier one. */
  private openVariables(id: string): void {
    this.closeVariables();
    const variables = new SasVariables(id, {
      snapshot: () => this.sessionSnapshot(),
      getColumns: (lib, mem) => this.getSasClient().getDatasetColumns(lib, mem),
      deleteMacroVariables: (names) =>
        this.getSasClient().deleteMacroVariables(names),
      deleteWorkTables: (names) => this.getSasClient().deleteWorkTables(names),
      openDataExplorer: (lib, mem) => this.openDataExplorer(lib, mem),
    }, Date.now, this._startupMacros);
    this._variables = variables;
    this._variablesListeners = [
      variables.onDidEmitData(({ messageId, data }) => {
        this.fireCommMessage("comm_data", { comm_id: id, parent_id: messageId, data });
      }),
      variables.onDidEmitEvent((data) => {
        this.fireCommMessage("comm_data", { comm_id: id, data });
      }),
    ];
    // Positron creates this client when the session goes Ready and never
    // asks for the list itself afterwards (its own list requests come before
    // the client exists and are skipped), so send the whole list now. After
    // this call returns, so the comm exists on Positron's side.
    setTimeout(() => {
      if (this._variables === variables) {
        variables.reload().catch((error) => {
          console.warn("SAS Variables: initial list failed", error);
        });
      }
    }, 0);
  }

  private closeVariables(notify = true): void {
    const variables = this._variables;
    if (!variables) {
      return;
    }
    if (notify) {
      this.fireCommMessage("comm_closed", { comm_id: variables.id, data: {} });
    }
    this._variablesListeners.forEach((d) => d.dispose());
    this._variablesListeners = [];
    variables.dispose();
    this._variables = undefined;
  }

  /**
   * The macro variables and WORK tables. Viya reads them through the
   * Compute API, which runs no SAS code and so leaves &SYSERR and the other
   * automatic variables as the user's code set them. Other connections, and
   * Viya when that fails, run a hidden query.
   */
  private async sessionSnapshot(): Promise<SessionSnapshot> {
    const session = this._sasSession;
    if (session && "getSessionSnapshot" in session) {
      const read = session.getSessionSnapshot;
      if (typeof read === "function") {
        try {
          const snapshot: unknown = await read();
          if (isSessionSnapshot(snapshot)) {
            return snapshot;
          }
        } catch (error) {
          console.warn("SAS Variables: Compute API read failed, using SAS code", error);
        }
      }
    }
    return this.getSasClient().getSessionSnapshot();
  }

  async listClients(type?: RuntimeClientType): Promise<Record<string, string>> {
    const all = this.allClients();
    // Only the clients of the type asked for: Positron 2026.11 lists the
    // positron.connection clients when a session starts and disposes each
    // one it gets back, which closed the Variables comm too.
    return type
      ? Object.fromEntries(Object.entries(all).filter(([, t]) => t === type))
      : all;
  }

  private allClients(): Record<string, string> {
    const result: Record<string, string> = {};
    if (this._connection) {
      result[this._connection.id] = RuntimeClientType.Connection;
    }
    if (this._serverConnection) {
      result[this._serverConnection.id] = RuntimeClientType.Connection;
    }
    for (const [id] of this._dataExplorers) {
      result[id] = RuntimeClientType.DataExplorer;
    }
    for (const [id] of this._plots) {
      result[id] = RuntimeClientType.Plot;
    }
    if (this._variables) {
      result[this._variables.id] = RuntimeClientType.Variables;
    }
    return result;
  }

  removeClient(id: string): void {
    if (this._dataExplorers.has(id)) {
      this.closeDataExplorer(id);
    }
    if (this._variables?.id === id) {
      // Positron closed it; no comm_closed back.
      this.closeVariables(false);
    }
    this.closePlot(id);
  }

  /**
   * Called by Positron to send an RPC message to one of our client comms.
   */
  sendClientMessage(
    client_id: string,
    message_id: string,
    message: Record<string, unknown>,
  ): void {
    // Route to the connection comm.
    if (this._connection && client_id === this._connection.id) {
      this._connection.sendMessage(message_id, message);
      return;
    }
    // Route to the server files connection comm.
    if (this._serverConnection && client_id === this._serverConnection.id) {
      this._serverConnection.sendMessage(message_id, message);
      return;
    }
    // Route to a data explorer comm.
    const explorer = this._dataExplorers.get(client_id);
    if (explorer) {
      explorer.sendMessage(message_id, message);
      return;
    }
    const plot = this._plots.get(client_id);
    if (plot) {
      this.handlePlotMessage(plot, message_id, message);
      return;
    }
    if (this._variables && client_id === this._variables.id) {
      this._variables.sendMessage(message_id, message);
    }
  }

  /**
   * Reply to prompt (not implemented for SAS)
   */
  replyToPrompt(_id: string, _reply: string): void {
    // Not implemented for SAS
  }


  // ========== Helper Methods to Access Library Data ==========

  private async getLibrariesFromSession(): Promise<Array<{ name: string }>> {
    try {
      const names = await this.getSasClient().getLibraryList();
      return names.map((name) => ({ name }));
    } catch {
      return [{ name: "WORK" }, { name: "SASHELP" }, { name: "SASUSER" }];
    }
  }

  private async getTablesFromSession(
    library: string,
  ): Promise<Array<{ name: string }>> {
    try {
      const members = await this.getSasClient().getLibraryMembers(library);
      return members.map((m) => ({ name: m.name }));
    } catch {
      return [];
    }
  }

  private async getColumnsFromSession(
    library: string,
    table: string,
  ): Promise<Array<{ name: string; type: string }>> {
    try {
      const cols = await this.getSasClient().getDatasetColumns(library, table);
      return cols.map((c) => ({ name: c.name, type: c.type }));
    } catch {
      return [];
    }
  }

  /**
   * Set working directory
   */
  async setWorkingDirectory(dir: string): Promise<void> {
    // Could be implemented by running SAS code: x cd 'dir';
    console.log(`Set working directory: ${dir}`);
  }

  /**
   * Update session name
   */
  updateSessionName(_sessionName: string): void {
    // Not applicable for SAS
  }

  /**
   * Show output (optional method for Positron compatibility)
   */
  showOutput(channel?: unknown): void {
    console.log(`showOutput called with channel: ${channel}`);
    // Positron might call this to display a specific output channel
    // For now, just log it - output should appear via onDidReceiveRuntimeMessage
  }

  /**
   * List output channels (optional method for Positron compatibility)
   * Positron console might subscribe to these channels for output display
   */
  listOutputChannels(): unknown[] {
    console.log("⚠️ listOutputChannels called - returning console channels");
    console.log("⚠️ This should be logged if Positron is checking for output channels");
    // Return standard output channels that Positron might use
    // Based on Jupyter protocol: stdout, stderr
    return ['stdout', 'stderr', 'console'];
  }

  /**
   * Show profile (optional method for Positron compatibility)
   */
  async showProfile(): Promise<void> {
    console.log("showProfile called");
  }

  /**
   * Open resource (not implemented for SAS)
   */
  async openResource(_resource: string): Promise<boolean> {
    return false;
  }

  /**
   * Debug (not implemented for SAS)
   */
  async debug(request: DebugProtocolRequest): Promise<DebugProtocolResponse> {
    // SAS doesn't support debugging, but return a proper error response
    // instead of throwing to avoid breaking Positron's debug service
    console.log("Debug request received (not supported):", request);
    return {
      success: false,
      message: "Debug protocol not supported for SAS runtime",
    };
  }

  /**
   * Dispose the session
   */
  dispose(): void {
    this._unregisterAgent?.();
    this._unregisterAgent = undefined;
    this.closeAllClients();
    void this._outputFiles.dispose();
    this._disposables.forEach((d) => d.dispose());
    this._disposables = [];
    if (this._sasSession) {
      this._sasSession.close();
    }
  }

  /**
   * Execute SAS code silently and return captured log output.
   *
   * If the session is currently busy executing user code, the request is
   * queued and runs as soon as the session becomes idle. At most 10 requests
   * may queue; further requests reject immediately to prevent unbounded growth.
   * Each queued request times out after 60 seconds.
   */
  private silentExecute(code: string): Promise<string> {
    if (!this._sasSession) {
      return Promise.resolve("");
    }

    if (this._silentQueue.length >= 10) {
      return Promise.reject(new Error("Silent execution queue full"));
    }

    return new Promise<string>((resolve, reject) => {
      this._silentQueue.push({ code, resolve, reject });
      this.drainSilentQueue();
    });
  }

  private readonly _silentQueue: Array<{
    code: string;
    resolve: (v: string) => void;
    reject: (e: Error) => void;
  }> = [];
  private _silentRunning = false;
  // Resolves when the current silent execution completes; undefined when idle.
  private _silentDonePromise: Promise<void> | undefined;
  private _silentDoneResolve: (() => void) | undefined;

  private drainSilentQueue(): void {
    if (this._silentRunning || this._state === RuntimeState.Busy) {
      return;
    }
    const next = this._silentQueue.shift();
    if (!next || !this._sasSession) {
      return;
    }

    this._silentDonePromise = new Promise<void>((resolve) => {
      this._silentDoneResolve = resolve;
    });

    this._silentRunning = true;
    const session = this._sasSession;
    const originalLogFn = session.onExecutionLogFn;
    const lines: string[] = [];
    let timedOut = false;

    const finish = () => {
      session.onExecutionLogFn = originalLogFn ?? (() => {});
      this._silentRunning = false;
      const resolve = this._silentDoneResolve;
      this._silentDonePromise = undefined;
      this._silentDoneResolve = undefined;
      resolve?.();
      // Run next item if any
      this.drainSilentQueue();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      // Reject the caller immediately so it doesn't wait forever, but do NOT
      // call finish() yet — session.run() is still in-flight. We wait for it
      // to settle (below) before allowing new work on the session.
      next.reject(new Error("SAS silent execution timed out"));
      // Safety net: if session.run() doesn't settle within 10s after timeout,
      // force-finish to unblock the queue. The session may be in a bad state
      // but at least the extension won't lock up permanently.
      setTimeout(() => {
        if (this._silentRunning) {
          console.warn("Silent execution: force-finishing after session.run() failed to settle");
          finish();
        }
      }, 10_000);
    }, 60_000);

    session.onExecutionLogFn = (logs) => {
      if (!timedOut) {
        logs.forEach((log) => lines.push(log.line));
      }
    };

    // `silent` tells the REST connection not to look for ODS results, which
    // saves a request per job. The ITC connection takes it as skipPageHeaders,
    // which suits hidden queries too; the others ignore it.
    session
      .run(next.code, { silent: true })
      .then(() => {
        clearTimeout(timer);
        finish();
        if (!timedOut) {
          next.resolve(lines.join("\n"));
        }
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        finish();
        if (!timedOut) {
          next.reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
  }

  /**
   * Run SAS code silently (no console output) and return captured log.
   * Used for setup operations like LIBNAME assignments.
   */
  runSilent(code: string): Promise<string> {
    return this.silentExecute(code);
  }

  /**
   * Copy a file into `subdir` under this session's WORK directory and return
   * its location as a SAS string literal. Used for files that aren't on a
   * disk SAS can read, e.g. ones opened from the Clinical Repository or SAS
   * Content views. The bytes go through SAS itself (base64 DATALINES),
   * because SAS can always write to WORK, even in lockdown, while server
   * file APIs may not reach it.
   */
  async uploadToWork(
    subdir: string,
    name: string,
    content: Uint8Array,
  ): Promise<string> {
    const file = workPathLiteral(subdir, name);
    const chunks = splitIntoChunks(content);
    for (let i = 0; i < chunks.length; i++) {
      const code = buildBase64WriteCode(file, chunks[i], i > 0);
      const errors = findSasErrors(
        await this.runSilent(i === 0 ? `${buildWorkSubdirCode(subdir)}\n${code}` : code),
      );
      if (errors.length > 0) {
        throw new Error(
          `Copying ${name} to the SAS server failed: ${errors.join(" ")}`,
        );
      }
    }
    return file;
  }

  /** Return the DATA/VIEW members of a library. */
  listMembers(lib: string): Promise<Array<{ name: string; type: string }>> {
    return this.getSasClient().getLibraryMembers(lib);
  }

  /** Evaluate a macro expression, as on the right side of %LET. */
  evaluateMacroExpression(expression: string): Promise<MacroExpressionResult> {
    return this.getSasClient().evaluateMacroExpression(expression);
  }

  /** Return the librefs assigned in this session. */
  listLibraries(): Promise<string[]> {
    return this.getSasClient().getLibraryList();
  }

  /** Return what dictionary.tables says about a dataset or view. */
  getDatasetProperties(lib: string, mem: string): Promise<DatasetProperties | undefined> {
    return this.getSasClient().getDatasetProperties(lib, mem);
  }

  /** Return the columns of a dataset, in variable-number order. */
  getDatasetColumns(lib: string, mem: string): Promise<SasColumnInfo[]> {
    return this.getSasClient().getDatasetColumns(lib, mem);
  }

  /**
   * Return rows of a dataset as `|value|value` strings of formatted values,
   * from the first row on.
   */
  getDatasetRows(
    lib: string,
    mem: string,
    columns: string[],
    numRows: number,
  ): Promise<string[]> {
    return this.getSasClient().getDatasetRows(lib, mem, columns, 0, numRows);
  }

  /** Show an HTML page in the Viewer, as a file Posit Assistant can read. */
  showHtml(html: string, title: string, fileName: string): Promise<boolean> {
    return showHtmlInViewer(html, this._outputFiles, {
      viewType: "sas.output",
      title,
      preserveFocus: false,
      fileName,
    });
  }

  /** Return (or lazily create) the SasClient bound to this session's silentExecute. */
  private getSasClient(): SasClient {
    if (!this._sasClient) {
      this._sasClient = new SasClient(this.silentExecute.bind(this));
    }
    return this._sasClient;
  }

  /**
   * Helper: Set state and emit event
   */
  private setState(state: RuntimeState): void {
    if (this._state !== state) {
      const oldState = this._state;
      this._state = state;
      console.log(`State transition: ${oldState} -> ${state}`);
      this._onDidChangeRuntimeState.fire(state);
      // When session becomes idle, drain any queued silent executions
      if (state === RuntimeState.Ready || state === RuntimeState.Idle) {
        this.drainSilentQueue();
      }
    }
  }

  /**
   * Helper: Emit a log line to the console.
   *
   * Stream rules (based on SAS REST LogLineTypeEnum):
   *   "error"   → stderr stream, increment error counter
   *   "warning" → stderr stream, increment warning counter
   *   everything else (source, note, normal…) → stdout stream
   *
   * Errors and warnings are always counted for the run summary, but a line is
   * shown only when its category is in SAS.console.logOutput. Callers drop the
   * lines produced by our wrapper code, so the console shows the user's log.
   */
  private emitLogMessage(text: string, type: string, parent_id: string = ""): void {
    // SSH and stdio deliver all lines as type "normal"; the classifier types
    // them by their text and keeps multi-line errors together.
    const { effective, category, continuation } = this._classifyLogLine(
      text,
      type,
    );

    if (effective === "error") {
      if (!continuation) {
        this._execErrorCount++;
      }
      this._execErrorLines.push(text);
    } else if (effective === "warning" && !continuation) {
      this._execWarningCount++;
    }

    if (!this._logFilter.has(category)) {
      return;
    }
    const streamName = (effective === "error" || effective === "warning") ? "stderr" : "stdout";
    this.emitStream(text, streamName, parent_id);
  }

  /** Helper: Emit one line of text to the console's stdout or stderr. */
  private emitStream(
    text: string,
    streamName: "stdout" | "stderr",
    parent_id: string = "",
  ): void {
    const message: LanguageRuntimeMessage & { name: string; text: string } = {
      id: uuidv4(),
      parent_id: parent_id,
      when: new Date().toISOString(),
      type: "stream",
      name: streamName,
      text: text + "\n",
      data: undefined,
    };

    this._onDidReceiveRuntimeMessage.fire(message);
    this._onDidReceiveRuntimeMessageStream.fire(message);
  }

  /**
   * Helper: Emit output message
   */
  private emitOutputMessage(content: string, mimeType: string, parent_id: string = ""): Promise<void> {
    console.log(`emitOutputMessage called with parent_id: ${parent_id}, mime: ${mimeType}`);

    // If HTML output, send to Viewer pane (not console or editor split)
    if (mimeType.includes("html")) {
      console.log(`Sending HTML output to Viewer pane (${content.length} chars)`);
      return this.emitViewerOutput(content, parent_id);
    }

    // For non-HTML output, send to console as before
    this.emitTextOutput(content, mimeType, parent_id);
    return Promise.resolve();
  }

  /**
   * Helper: Emit HTML output to the Viewer pane. The report is opened as an
   * HTML file, which Posit Assistant can read (#74), unlike a webview set to
   * an HTML string. Falls back to that webview if the file can't be shown.
   * Resolves once the report is showing (or after a timeout); never rejects.
   */
  private async emitViewerOutput(htmlContent: string, _parent_id: string = ""): Promise<void> {
    await showHtmlInViewer(htmlContent, this._outputFiles, {
      viewType: "sas.output",
      title: "SAS Output",
      preserveFocus: true, // keep cursor in the console
    });
  }

  /**
   * Helper: Emit text output to console (extracted from emitOutputMessage)
   */
  private emitTextOutput(content: string, mimeType: string, parent_id: string = ""): void {
    // Positron expects kind, data, and output_location as direct properties
    const message: LanguageRuntimeMessage & {
      kind: string;
      output_location?: string;
    } = {
      id: uuidv4(),
      parent_id: parent_id,
      when: new Date().toISOString(),
      type: "output",
      kind: "text",
      data: { [mimeType]: content },
      output_location: undefined,
    };

    console.log(`Emitting text output to console`);

    // Fire generic event (for backwards compatibility)
    this._onDidReceiveRuntimeMessage.fire(message);

    // Also fire typed event (for Positron console to receive)
    this._onDidReceiveRuntimeMessageOutput.fire(message);
    console.log(`Both generic and typed output events fired`);
  }

  /**
   * Helper: Emit a "result" message (Positron protocol).
   * `text` is what callers of executeCode (e.g. Posit Assistant) read. When
   * `html` is given, the console shows it instead of `text`.
   */
  private emitExecuteResult(text: string, parent_id: string, html?: string): void {
    const message: LanguageRuntimeMessage = {
      id: uuidv4(),
      parent_id,
      when: new Date().toISOString(),
      type: "result",
      data: html ? { "text/plain": text, "text/html": html } : { "text/plain": text },
    };
    this._onDidReceiveRuntimeMessage.fire(message);
  }

  /**
   * Helper: Fire a runtime state message on the message stream.
   * The assistant uses these to track busy→idle transitions.
   */
  private fireStateMessage(state: "busy" | "idle", parent_id: string): void {
    const message: LanguageRuntimeMessage & { state: string } = {
      id: uuidv4(),
      parent_id,
      when: new Date().toISOString(),
      type: "state",
      state,
      data: undefined,
    };
    this._onDidReceiveRuntimeMessage.fire(message);
  }

  /**
   * Helper: Emit error message.
   *
   * @param message   Full error text shown in the console and sent to the assistant.
   * @param parent_id Execution ID to correlate with the triggering execute() call.
   * @param note      Optional suffix appended to the name (e.g. warning count).
   */
  private emitErrorMessage(message: string, parent_id: string = "", note = ""): void {
    console.log(`emitErrorMessage called with parent_id: ${parent_id}`);

    // Positron expects name, message, and traceback as direct properties.
    // - message: shown in the console header and passed to the assistant's /fix prompt.
    // - traceback: each entry is one line in the "Show Traceback" panel.
    const runtimeMessage: LanguageRuntimeMessage & {
      name: string;
      message: string;
      traceback: string[];
    } = {
      id: uuidv4(),
      parent_id: parent_id,
      when: new Date().toISOString(),
      type: "error",
      name: `SAS Error${note}`,
      message: message,
      traceback: message.split("\n").filter((l) => l.trim()),
      data: undefined,
    };

    // Fire generic event (for backwards compatibility)
    this._onDidReceiveRuntimeMessage.fire(runtimeMessage);

    // Also fire typed event (for Positron console to receive)
    this._onDidReceiveRuntimeMessageError.fire(runtimeMessage);
    console.log(`Both generic and typed error events fired`);
  }


  private async getTableDimensions(library: string, table: string): Promise<{ num_rows: number; num_columns: number }> {
    try {
      const [num_rows, columns] = await Promise.all([
        this.getSasClient().getDatasetRowCount(library, table),
        this.getSasClient().getDatasetColumns(library, table),
      ]);
      return { num_rows, num_columns: columns.length };
    } catch {
      return { num_rows: 0, num_columns: 0 };
    }
  }

  private getTableColumns(library: string, table: string): Promise<ColumnInfo[]> {
    return this.getSasClient().getDatasetColumns(library, table);
  }

  private async getBatchedNullCounts(
    library: string,
    table: string,
    columnsToFetch: Array<{ column_index: number; column: ColumnInfo }>,
  ): Promise<Array<{ column_index: number; null_count: number }>> {
    if (columnsToFetch.length === 0) {
      return [];
    }
    try {
      const names = columnsToFetch.map(({ column }) => column.name);
      const counts = await this.getSasClient().getColumnNullCounts(library, table, names);
      return columnsToFetch.map(({ column_index }, i) => ({
        column_index,
        null_count: counts[i] ?? 0,
      }));
    } catch {
      return columnsToFetch.map(({ column_index }) => ({ column_index, null_count: 0 }));
    }
  }

  private async getBatchedSummaryStats(
    library: string,
    table: string,
    columnsToFetch: Array<{ column_index: number; column: ColumnInfo }>,
  ): Promise<Array<{ column_index: number; stats: Record<string, unknown> }>> {
    if (columnsToFetch.length === 0) {
      return [];
    }
    try {
      const names = columnsToFetch.map(({ column }) => column.name);
      const statsArr = await this.getSasClient().getColumnSummaryStats(library, table, names);
      return columnsToFetch.map(({ column_index }, i) => {
        const s = statsArr[i];
        if (!s) {
          return { column_index, stats: {} };
        }
        return {
          column_index,
          stats: {
            min_value: s.minValue,
            max_value: s.maxValue,
            mean_value: s.meanValue,
            median_value: s.medianValue,
            std_dev: s.stdevValue,
          },
        };
      });
    } catch {
      return columnsToFetch.map(({ column_index }) => ({ column_index, stats: {} }));
    }
  }
}
