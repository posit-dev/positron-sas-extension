// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { Disposable, type Event, EventEmitter } from "vscode";

import type {
  DataConnection,
  DataConnectionDriver,
  DataConnectionNode,
  DataConnectionNodeDetails,
  DataConnectionNodeDetailsSection,
  DataConnectionParameterValues,
  DiscoveredDataConnection,
  PositronApi,
} from "./positron-types";
import {
  COLUMN_HEADINGS,
  columnRows,
  columnsAsText,
  propertyList,
} from "./datasetProperties";
import type { ColumnInfo, SasClient } from "./sasClient";
import {
  type ServerFilesBrowser,
  guessLanguage,
} from "./sasServerFilesConnection";
import { serverDataFileKind } from "./dataFileReaders";

export const SAS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <circle cx="50" cy="50" r="45" fill="#0066CC"/>
  <text x="50" y="60" font-family="Arial" font-size="40" fill="white" text-anchor="middle" font-weight="bold">S</text>
</svg>`;

const MECHANISM_ID = "session";
const CONTENT_LIBRARIES = "libraries";
const CONTENT_FILES = "files";

// Files shown inline in the details editor; larger or binary ones are not.
const MAX_INLINE_FILE_BYTES = 512 * 1024;
const BINARY_EXTENSIONS = new Set([
  "sas7bdat",
  "sas7bcat",
  "sas7bvew",
  "sas7bndx",
  "sas7bitm",
  "xpt",
  "cpt",
  "xlsx",
  "xls",
  "zip",
  "gz",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "pdf",
]);

/** A running SAS session whose libraries can be browsed. */
export interface SasDataConnectionSource {
  profileName: string;
  host: string;
  client: Pick<
    SasClient,
    | "getLibraryList"
    | "getLibraryMembers"
    | "getDatasetColumns"
    | "getDatasetProperties"
  >;
  openDataExplorer(lib: string, mem: string): void;
  /** Compute file system of the session (REST/Viya profiles only). */
  serverFiles?: Pick<
    ServerFilesBrowser,
    "listDirectory" | "readFile" | "getProperties"
  >;
  /** Open a dataset, view or transport file of `serverFiles`. */
  openServerDataFile?(segments: string[]): Promise<void>;
}

/**
 * Whether to use the Data Connections pane (Positron 2026.10+). When it is
 * enabled, Positron disposes `positron.connection` comms opened by sessions,
 * so the legacy Connections pane path cannot be used.
 */
export function isDataConnectionsPaneActive(
  api: PositronApi,
  settingEnabled: boolean | undefined,
): boolean {
  return (
    typeof api.dataConnections?.registerDriver === "function" &&
    settingEnabled === true
  );
}

/** How long to wait for Positron to ask what it can discover. */
const DISCOVERY_WAIT_MS = 2000;
/** Time for Positron to disconnect a connection that was left out. */
const DISCONNECT_GRACE_MS = 300;

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const sameNames = (a: string[], b: string[]) =>
  a.length === b.length && a.every((name, index) => name === b[index]);

const formatType = (column: ColumnInfo) =>
  column.type === "char" && column.length
    ? `char(${column.length})`
    : column.type;

/**
 * Data Connections driver exposing the libraries of running SAS sessions.
 * Each session registers itself as a source and shows up as a discovered
 * connection, keyed by profile name.
 */
export class SasDataConnectionsDriver
  implements DataConnectionDriver, Disposable
{
  readonly id = "posit-sas";
  readonly name = "SAS";
  readonly description =
    "Browse the libraries and server files of a running SAS session";
  readonly iconSvg = SAS_ICON_SVG;
  readonly supportedLanguageIds: string[] = [];
  readonly mechanisms = [
    {
      id: MECHANISM_ID,
      label: "SAS Session",
      description: "Connect to the SAS session started for a profile",
      parameters: [
        {
          id: "profile",
          label: "Profile",
          description: "A SAS console session must be running for this profile",
          type: "string" as const,
          required: true,
        },
        {
          id: "content",
          label: "Content",
          description: "Server files are available for SAS Viya profiles only",
          type: "option" as const,
          options: [CONTENT_LIBRARIES, CONTENT_FILES],
          defaultValue: CONTENT_LIBRARIES,
        },
      ],
    },
  ];

  /**
   * @param tableSections whether the details editor shows table sections
   * (Positron 2026.11+); the columns are a text table otherwise.
   */
  constructor(private readonly tableSections = false) {}

  private readonly sources = new Map<string, SasDataConnectionSource>();
  private readonly changeEmitter = new EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  /** Libraries each profile's pane node last listed, to spot new librefs. */
  private readonly listedLibraries = new Map<string, string[]>();
  /**
   * Per profile, the library connection's onDidChangeChildren emitter and how
   * many listeners Positron holds on it. Positron subscribes when it opens the
   * connection if it can refresh it in place.
   */
  private readonly childrenEvents = new Map<
    string,
    { emitter: EventEmitter<void>; listeners: number }
  >();
  /** Profiles whose library connection is left out of discovery for a cycle. */
  private readonly hiddenForRefresh = new Set<string>();
  private discoveryWaiters: Array<() => void> = [];

  /**
   * Register a running session. Dispose the result when the session ends.
   *
   * A console that starts or reconnects for a profile whose libraries the pane
   * still shows replaces the session behind them: other librefs, another WORK.
   * The pane lists them again, without comparing names, because WORK's tables
   * differ even when the library names don't.
   */
  addSource(source: SasDataConnectionSource): Disposable {
    this.sources.set(source.profileName, source);
    this.changeEmitter.fire();
    if (this.listedLibraries.has(source.profileName)) {
      this.requestLibraryRefresh(source.profileName).catch(() => {});
    }
    return new Disposable(() => {
      if (this.sources.get(source.profileName) === source) {
        this.sources.delete(source.profileName);
        // listedLibraries stays: Positron keeps the connection open when a
        // new console registers before it notices this one is gone.
        this.changeEmitter.fire();
      }
    });
  }

  /**
   * Positron lists a connection's libraries once. Ask it to list again when the
   * session's libraries differ from what the pane last showed (a LIBNAME ran).
   * Does nothing when the pane never listed them.
   *
   * A Positron that subscribed to the connection's onDidChangeChildren
   * (posit-dev/positron#17720) re-fetches in place and keeps expanded rows
   * open. Older ones have no such event, but disconnect a discovered connection
   * that stops being reported: leaving it out of one discovery cycle and then
   * reporting it again makes the node reconnect and list afresh. That collapses
   * the node, which is why this runs only when the libraries changed.
   */
  async refreshLibrariesIfChanged(profileName: string): Promise<void> {
    const source = this.sources.get(profileName);
    const listed = this.listedLibraries.get(profileName);
    if (!source || !listed || this.hiddenForRefresh.has(profileName)) {
      return;
    }
    const current = await source.client.getLibraryList("background");
    // The session may have ended, or the pane may have listed again meanwhile.
    const latest = this.listedLibraries.get(profileName);
    if (
      this.sources.get(profileName) === source &&
      latest &&
      !sameNames(current, latest)
    ) {
      await this.requestLibraryRefresh(profileName);
    }
  }

  /** Make the pane list a profile's libraries again: in place if it can. */
  private async requestLibraryRefresh(profileName: string): Promise<void> {
    const children = this.childrenEvents.get(profileName);
    if (children && children.listeners > 0) {
      children.emitter.fire();
    } else {
      await this.reconnectLibraries(profileName);
    }
  }

  /**
   * The library connection's onDidChangeChildren for a profile, counting
   * Positron's listeners so refreshLibrariesIfChanged knows whether it can
   * refresh in place. A reconnect replaces the profile's emitter.
   */
  private childrenEvent(profileName: string): Event<void> {
    this.childrenEvents.get(profileName)?.emitter.dispose();
    const entry = { emitter: new EventEmitter<void>(), listeners: 0 };
    this.childrenEvents.set(profileName, entry);
    return (listener, thisArgs, disposables) => {
      entry.listeners++;
      const subscription = entry.emitter.event(listener, thisArgs);
      // Disposable runs this once, however often it is disposed.
      const result = new Disposable(() => {
        entry.listeners--;
        subscription.dispose();
      });
      disposables?.push(result);
      return result;
    };
  }

  private async reconnectLibraries(profileName: string): Promise<void> {
    if (this.hiddenForRefresh.has(profileName)) {
      return;
    }
    this.hiddenForRefresh.add(profileName);
    // Wait until Positron has asked what is discoverable without the node.
    const asked = new Promise<void>((resolve) =>
      this.discoveryWaiters.push(resolve),
    );
    this.changeEmitter.fire();
    await Promise.race([asked, delay(DISCOVERY_WAIT_MS)]);
    // Positron disconnects the vanished connection after it handled the
    // result. Report it again once that is done.
    await delay(DISCONNECT_GRACE_MS);
    this.listedLibraries.delete(profileName);
    this.hiddenForRefresh.delete(profileName);
    this.changeEmitter.fire();
  }

  async discoverConnections(): Promise<DiscoveredDataConnection[]> {
    const waiters = this.discoveryWaiters;
    this.discoveryWaiters = [];
    waiters.forEach((resolve) => resolve());
    return [...this.sources.values()].flatMap((source) => {
      const description = source.host || undefined;
      const connections: DiscoveredDataConnection[] = this.hiddenForRefresh.has(
        source.profileName,
      )
        ? []
        : [
            {
              id: source.profileName,
              name: `SAS (${source.profileName})`,
              description,
              mechanismId: MECHANISM_ID,
              parameters: {
                profile: source.profileName,
                content: CONTENT_LIBRARIES,
              },
            },
          ];
      if (source.serverFiles) {
        connections.push({
          id: `${source.profileName}/files`,
          name: `SAS Server Files (${source.profileName})`,
          description,
          mechanismId: MECHANISM_ID,
          parameters: { profile: source.profileName, content: CONTENT_FILES },
        });
      }
      return connections;
    });
  }

  async connect(
    _mechanismId: string,
    parameters: DataConnectionParameterValues,
  ): Promise<DataConnection> {
    const profileName = String(parameters.profile ?? "");
    // Look the source up on every call so a restarted session is picked up.
    const getSource = () => {
      const source = this.sources.get(profileName);
      if (!source) {
        throw new Error(
          `No running SAS session for profile "${profileName}". Start a SAS console session first.`,
        );
      }
      return source;
    };
    getSource();

    if (parameters.content === CONTENT_FILES) {
      const getFiles = () => {
        const files = getSource().serverFiles;
        if (!files) {
          throw new Error(
            `Server files are not available for profile "${profileName}".`,
          );
        }
        return files;
      };
      getFiles();
      return {
        isReadOnly: async () => true,
        isConnected: async () => !!this.sources.get(profileName)?.serverFiles,
        disconnect: async () => {},
        getChildren: () => this.directoryChildren(getSource, getFiles, []),
      };
    }

    const onDidChangeChildren = this.childrenEvent(profileName);
    const children = this.childrenEvents.get(profileName);
    return {
      isReadOnly: async () => true,
      isConnected: async () => this.sources.has(profileName),
      // The pane no longer shows these libraries, so there is nothing to
      // refresh until it lists them again. A later connection's listing stays.
      disconnect: async () => {
        if (this.childrenEvents.get(profileName) === children) {
          this.listedLibraries.delete(profileName);
        }
      },
      onDidChangeChildren,
      getChildren: async () => {
        const libraries = await getSource().client.getLibraryList();
        this.listedLibraries.set(profileName, libraries);
        return libraries.map((lib) => this.libraryNode(getSource, lib));
      },
    };
  }

  private async directoryChildren(
    getSource: () => SasDataConnectionSource,
    getFiles: () => NonNullable<SasDataConnectionSource["serverFiles"]>,
    segments: string[],
  ): Promise<DataConnectionNode[]> {
    const entries = await getFiles().listDirectory(segments);
    return entries.map(({ name, isDirectory }) => {
      const path = [...segments, name];
      if (isDirectory) {
        return {
          name,
          kind: "directory" as const,
          path: `/${path.join("/")}`,
          getChildren: () => this.directoryChildren(getSource, getFiles, path),
        };
      }
      const getDetails = () => this.fileDetails(getSource, getFiles, path);
      // Datasets, views and transport files open in the Data Explorer.
      const dataKind = serverDataFileKind(name);
      return dataKind && getSource().openServerDataFile
        ? {
            name,
            kind: dataKind,
            path: `/${path.join("/")}`,
            // The source at the time of the preview: a restarted session
            // replaces it.
            preview: () => getSource().openServerDataFile?.(path),
            getDetails,
          }
        : { name, kind: "file" as const, path: `/${path.join("/")}`, getDetails };
    });
  }

  private async fileDetails(
    getSource: () => SasDataConnectionSource,
    getFiles: () => NonNullable<SasDataConnectionSource["serverFiles"]>,
    segments: string[],
  ): Promise<DataConnectionNodeDetails> {
    const files = getFiles();
    const fileName = segments[segments.length - 1];
    const props = await files.getProperties(segments);
    const properties = [{ name: "Path", value: `/${segments.join("/")}` }];
    if (props.size !== undefined) {
      properties.push({ name: "Size", value: `${props.size} bytes` });
    }
    if (props.modified) {
      properties.push({ name: "Modified", value: props.modified });
    }
    const sections: DataConnectionNodeDetailsSection[] = [
      { kind: "properties", properties },
    ];

    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    if (serverDataFileKind(fileName) && getSource().openServerDataFile) {
      return {
        description: "SAS data file: open it in the Data Explorer to see its rows",
        sections,
      };
    }
    if (BINARY_EXTENSIONS.has(ext)) {
      return { description: "Binary file; content not shown", sections };
    }
    if (props.size !== undefined && props.size > MAX_INLINE_FILE_BYTES) {
      return { description: "File too large to show inline", sections };
    }
    sections.push({
      kind: "code",
      title: "Content",
      languageId: guessLanguage(fileName),
      code: await files.readFile(segments),
    });
    return { sections };
  }

  private libraryNode(
    getSource: () => SasDataConnectionSource,
    lib: string,
  ): DataConnectionNode {
    return {
      name: lib,
      kind: "schema",
      path: lib,
      getChildren: async () => {
        const members = await getSource().client.getLibraryMembers(lib);
        return members.map(({ name, type }) =>
          this.memberNode(getSource, lib, name, type === "VIEW"),
        );
      },
    };
  }

  private memberNode(
    getSource: () => SasDataConnectionSource,
    lib: string,
    mem: string,
    isView: boolean,
  ): DataConnectionNode {
    return {
      name: mem,
      kind: isView ? "view" : "table",
      path: `${lib}.${mem}`,
      getChildren: async () => {
        const columns = await getSource().client.getDatasetColumns(lib, mem);
        return columns.map((column) => ({
          name: column.name,
          kind: "field" as const,
          dataType: formatType(column),
        }));
      },
      preview: async () => {
        getSource().openDataExplorer(lib, mem);
      },
      getDetails: () => this.memberDetails(getSource(), lib, mem),
    };
  }

  /** The properties and columns of a dataset or view. */
  private async memberDetails(
    source: SasDataConnectionSource,
    lib: string,
    mem: string,
  ): Promise<DataConnectionNodeDetails> {
    const [props, columns] = await Promise.all([
      source.client.getDatasetProperties(lib, mem),
      source.client.getDatasetColumns(lib, mem),
    ]);
    const sections: DataConnectionNodeDetailsSection[] = [];
    if (props) {
      sections.push({ kind: "properties", properties: propertyList(props) });
    }
    sections.push(
      this.tableSections
        ? {
            kind: "table",
            title: "Columns",
            columns: COLUMN_HEADINGS,
            rows: columnRows(columns),
          }
        : { kind: "code", title: "Columns", code: columnsAsText(columns) },
    );
    return {
      description: `${props?.memtype === "VIEW" ? "View" : "Dataset"} in ${lib}`,
      sections,
    };
  }

  dispose(): void {
    this.childrenEvents.forEach(({ emitter }) => emitter.dispose());
    this.childrenEvents.clear();
    this.sources.clear();
    this.changeEmitter.dispose();
  }
}
