// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Persistent SSH sessions in Positron (profile "persistent": true): SAS runs
// detached on the server, so a console can reattach to it after a Positron
// reload, and "SAS: Attach to SAS Session..." lists a server's sessions to
// attach to or end.
import {
  ExtensionContext,
  Memento,
  QuickPickItem,
  QuickPickItemKind,
  l10n,
  window,
} from "vscode";

import { Client } from "ssh2";

import { profileConfig } from "../commands/profile";
import { ConnectionType, Profile, SSHProfile } from "../components/profile";
import { Session } from "../connection/session";
import { AuthHandler, AuthPresenter } from "../connection/ssh/auth";
import { sshConnectConfig } from "../connection/ssh/connect";
import { execText } from "../connection/ssh/persistent/channel";
import {
  RemoteSession,
  closeCommand,
  listCommand,
  parseList,
  statusCommand,
} from "../connection/ssh/persistent/scripts";
import {
  isPersistentSSH,
  isWindowsSSHProfile,
} from "../connection/ssh/platform";
import { consoleSessionIds, getPositronApi } from "./index";
import { RemoteSessionState, remoteSessionState } from "./restoreCheck";
import { RestoreGate } from "./restoreGate";

const STATE_KEY = "SAS.persistentSessions";

/** A console's SAS session on the server. */
export interface ConsoleRecord {
  profile: string;
  remoteId: string;
}

let state: Memento | undefined;

// Positron validates and restores saved consoles within seconds of
// activating the extension; this only bounds the wait.
const RESTORE_WAIT_MS = 30_000;

let restores = new RestoreGate([], 0, () => {});

export function initPersistentSessions(context: ExtensionContext): void {
  state = context.workspaceState;
  restores.dispose();
  restores = new RestoreGate(
    Object.keys(records()),
    RESTORE_WAIT_MS,
    (unasked) => {
      for (const sessionId of unasked) {
        void forgetConsole(sessionId);
      }
    },
  );
  context.subscriptions.push({ dispose: () => restores.dispose() });
}

/** Positron will restore this console of a persistent session. */
export function restoreValidated(sessionId: string): void {
  restores.willRestore(sessionId);
}

/** Positron is starting this console, or won't restore it. */
export function restoreSettled(sessionId: string): void {
  restores.settle(sessionId);
}

/**
 * Resolves once Positron has restored the consoles of persistent sessions
 * it is going to restore. Until then a SAS console may be on its way that
 * the extension can't see yet.
 */
export function restoresSettled(): Promise<void> {
  return restores.settled();
}

function records(): Record<string, ConsoleRecord> {
  return state?.get<Record<string, ConsoleRecord>>(STATE_KEY) ?? {};
}

/** Remembers the server session a console runs, for a reload. */
export async function recordConsole(
  sessionId: string,
  record: ConsoleRecord,
): Promise<void> {
  await state?.update(STATE_KEY, { ...records(), [sessionId]: record });
}

export async function forgetConsole(sessionId: string): Promise<void> {
  const all = records();
  if (sessionId in all) {
    delete all[sessionId];
    await state?.update(STATE_KEY, all);
  }
}

export function recordedConsole(sessionId: string): ConsoleRecord | undefined {
  return records()[sessionId];
}

/** The server session id of a session, if it is a persistent one. */
export function persistentSessionIdOf(session: Session): string | undefined {
  const getId = Reflect.get(session, "persistentSessionId");
  return typeof getId === "function" ? getId.call(session) : undefined;
}

/**
 * Where an SSH session found SAS on the server, for a profile without
 * saspath.
 */
export function foundSasPathOf(session: Session): string | undefined {
  const getPath = Reflect.get(session, "foundSasPath");
  return typeof getPath === "function" ? getPath.call(session) : undefined;
}

/** Whether the profile runs SAS detached on a UNIX or Linux server. */
export function isPersistentProfile(
  profile: Profile | undefined,
): profile is SSHProfile {
  return (
    profile?.connectionType === ConnectionType.SSH &&
    isPersistentSSH(profile) &&
    !isWindowsSSHProfile(profile)
  );
}

/** Whether the profile is a SAS Viya one whose consoles reconnect after a reload. */
export function isReconnectingProfile(profile: Profile | undefined): boolean {
  return (
    profile?.connectionType === ConnectionType.Rest &&
    profile.reconnect !== false
  );
}

/**
 * Whether the SAS session of a console of this profile outlives a reload, so
 * Positron can reconnect the console to it: a persistent SSH profile's, or a
 * reconnecting SAS Viya profile's compute session.
 */
export function isRestorableProfile(profile: Profile | undefined): boolean {
  return isPersistentProfile(profile) || isReconnectingProfile(profile);
}

// The next console created for this profile attaches to this session.
let pendingAttach: ConsoleRecord | undefined;

/** The session a new console of `profile` should attach to, once. */
export function takePendingAttach(profile: string): string | undefined {
  if (pendingAttach?.profile !== profile) {
    return undefined;
  }
  const { remoteId } = pendingAttach;
  pendingAttach = undefined;
  return remoteId;
}

/** Runs `fn` on a new SSH connection to the profile's server. */
async function withConnection<T>(
  profile: SSHProfile,
  fn: (conn: Client) => Promise<T>,
): Promise<T> {
  const conn = new Client();
  try {
    await new Promise<void>((resolve, reject) => {
      conn
        .on("ready", () => resolve())
        .on("error", reject)
        .on("close", () =>
          reject(new Error(l10n.t("Could not connect to the SAS server."))),
        )
        .connect(sshConnectConfig(profile, reject));
    });
    return await fn(conn);
  } finally {
    conn.end();
  }
}

/** How long a restored console waits to learn whether its session is there. */
const STATUS_TIMEOUT_MS = 8_000;

/**
 * Presents no prompts: a check at startup must not ask for a password, or a
 * passphrase, that the console would ask for again when it attaches.
 */
const noPrompts: AuthPresenter = {
  presentPasswordPrompt: () => Promise.reject(new Error("no prompts")),
  presentPassphrasePrompt: () => Promise.reject(new Error("no prompts")),
  // Never answered: the timeout ends the connection.
  presentMultiplePrompts: () => new Promise<string[]>(() => {}),
};

/**
 * Whether the SAS session a restored console of an SSH profile ran is still
 * on the server, asked over a connection that can't prompt: with a key or
 * an SSH agent that works without a prompt. Otherwise "unknown".
 */
export function recordedSessionState(
  profile: SSHProfile,
  id: string,
): Promise<RemoteSessionState> {
  let conn: Client | undefined;
  return remoteSessionState(async () => {
    conn = new Client();
    const connecting = conn;
    await new Promise<void>((resolve, reject) => {
      connecting
        .on("ready", () => resolve())
        .on("error", reject)
        .on("close", () => reject(new Error("closed")))
        .connect(sshConnectConfig(profile, reject, new AuthHandler(noPrompts)));
    });
    return (await execText(connecting, statusCommand(id))).stdout;
  }, STATUS_TIMEOUT_MS).finally(() => conn?.end());
}

export function listRemoteSessions(
  profile: SSHProfile,
): Promise<RemoteSession[]> {
  return withConnection(profile, async (conn) =>
    parseList((await execText(conn, listCommand())).stdout),
  );
}

export async function closeRemoteSession(
  profile: SSHProfile,
  id: string,
): Promise<void> {
  await withConnection(profile, (conn) =>
    execText(conn, closeCommand(id, true)),
  );
}

/** "SAS: Attach to SAS Session...": attach to or end a server's sessions. */
export async function attachToSasSession(): Promise<void> {
  const names = Object.entries(profileConfig.getAllProfiles())
    .filter(([, profile]) => isPersistentProfile(profile))
    .map(([name]) => name);
  if (names.length === 0) {
    window.showInformationMessage(
      l10n.t(
        'No connection profile keeps its SAS session on the server. A SAS 9.4 (remote - SSH) profile for a UNIX or Linux server does, unless it sets "persistent": false.',
      ),
    );
    return;
  }
  const active = profileConfig.getActiveProfile();
  const profileName =
    names.length === 1
      ? names[0]
      : await window.showQuickPick(
          [...names].sort((a, b) =>
            a === active ? -1 : b === active ? 1 : a.localeCompare(b),
          ),
          { placeHolder: l10n.t("Choose a connection profile") },
        );
  if (!profileName) {
    return;
  }
  const profile = profileConfig.getProfileByName<SSHProfile>(profileName);

  let sessions: RemoteSession[];
  try {
    sessions = await window.withProgress(
      {
        location: { viewId: "workbench.panel.positronConsole" },
        title: l10n.t("Listing SAS sessions on {host}", { host: profile.host }),
      },
      () => listRemoteSessions(profile),
    );
  } catch (error) {
    window.showErrorMessage(
      l10n.t("Could not list the SAS sessions on {host}. {message}", {
        host: profile.host,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return;
  }
  if (sessions.length === 0) {
    window.showInformationMessage(
      l10n.t("There are no SAS sessions on {host}.", { host: profile.host }),
    );
    return;
  }

  // Records of consoles that are gone (a window closed without a reload)
  // stay behind; only this window's consoles count.
  const all = records();
  const attachedHere = new Set(
    consoleSessionIds()
      .map((id) => all[id]?.remoteId)
      .filter((id): id is string => !!id),
  );
  type Item = QuickPickItem & { session?: RemoteSession };
  const describe = (session: RemoteSession): Item => {
    const created = session.meta?.createdAt
      ? new Date(session.meta.createdAt).toLocaleString()
      : "";
    const details = [
      session.meta?.profile &&
        l10n.t("profile {profile}", { profile: session.meta.profile }),
      session.meta?.client &&
        l10n.t("from {client}", { client: session.meta.client }),
      attachedHere.has(session.id) && l10n.t("attached in this window"),
    ].filter(Boolean);
    return {
      label: `$(${session.status === "running" ? "vm-running" : "circle-slash"}) ${created || session.id}`,
      description:
        session.status === "running" ? l10n.t("running") : l10n.t("ended"),
      detail: [...details, session.id].join(" · "),
      session,
    };
  };
  const running = sessions.filter((s) => s.status === "running");
  const ended = sessions.filter((s) => s.status === "ended");
  const items: Item[] = [
    ...running.map(describe),
    ...(ended.length
      ? [
          { label: l10n.t("Ended"), kind: QuickPickItemKind.Separator },
          ...ended.map(describe),
        ]
      : []),
  ];
  const picked = await window.showQuickPick(items, {
    placeHolder: l10n.t("SAS sessions on {host}", { host: profile.host }),
    matchOnDetail: true,
  });
  const session = picked?.session;
  if (!session) {
    return;
  }

  const attach = l10n.t("Attach");
  const end = l10n.t("End Session");
  const remove = l10n.t("Remove");
  const action =
    session.status === "running"
      ? await window.showQuickPick([attach, end], {
          placeHolder: l10n.t(
            "Attach a new console to this SAS session, or end it?",
          ),
        })
      : await window.showQuickPick([remove], {
          placeHolder: l10n.t("This SAS session has ended. Remove its files?"),
        });
  if (!action) {
    return;
  }

  if (action === attach) {
    if (attachedHere.has(session.id)) {
      const proceed = await window.showWarningMessage(
        l10n.t(
          "A console in this window is attached to this SAS session. Attaching another console detaches that one.",
        ),
        { modal: true },
        attach,
      );
      if (proceed !== attach) {
        return;
      }
    }
    const api = getPositronApi();
    if (!api) {
      return;
    }
    pendingAttach = { profile: profileName, remoteId: session.id };
    try {
      const started = await api.runtime.startLanguageRuntime(
        `sas-${profileName}`,
        profileName,
      );
      api.runtime.focusSession(started.metadata.sessionId);
    } finally {
      pendingAttach = undefined;
    }
    return;
  }

  if (action === end && attachedHere.has(session.id)) {
    const proceed = await window.showWarningMessage(
      l10n.t(
        "A console in this window is attached to this SAS session. Ending it loses its WORK tables and macro variables.",
      ),
      { modal: true },
      end,
    );
    if (proceed !== end) {
      return;
    }
  }
  try {
    await closeRemoteSession(profile, session.id);
  } catch (error) {
    window.showErrorMessage(
      l10n.t("Could not end the SAS session. {message}", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
