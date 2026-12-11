// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// SSH profiles to UNIX and Linux servers may leave out `saspath`: SAS is then
// looked for on the server, in the places the automatic `local` profile
// looks on this machine (connection/sasLocations.ts), then on PATH.
import { l10n } from "vscode";

import { SshShell } from "../../backgroundJobs/process/shell";
import { ConnectionType, Profile } from "../../components/profile";
import { KNOWN_SAS_PATHS, SAS_COMMAND } from "../sasLocations";
import { DEFAULT_SSH_PORT_NUMBER, sshUsername } from "./defaults";
import { shellQuote } from "./persistent/scripts";
import { isWindowsSSHProfile } from "./platform";

/** Runs a command on the server. */
export type RunOnServer = (
  command: string,
) => Promise<{ code?: number | null; stdout: string }>;

/** The server an SSH profile connects to, as `user@host:port`. */
export interface ServerAddress {
  host: string;
  username?: string;
  port?: number;
}

export function serverKey(server: ServerAddress): string {
  return `${sshUsername(server)}@${server.host}:${server.port ?? DEFAULT_SSH_PORT_NUMBER}`;
}

/**
 * The command that prints where SAS is on the server: the first known
 * location that is an executable file, else `sas` on PATH. That is the PATH
 * of a command run over SSH, then that of a login shell (the user's, then
 * `sh`), which also reads the profile files that often add SAS to PATH. The
 * script runs in `sh`, whatever the user's login shell is.
 */
export function findSasCommand(
  candidates: readonly string[] = KNOWN_SAS_PATHS,
): string {
  const onPath = shellQuote(`command -v ${SAS_COMMAND}`);
  const script = [
    `for p in ${candidates.map(shellQuote).join(" ")}; do`,
    `  if [ -f "$p" ] && [ -x "$p" ]; then echo "$p"; exit 0; fi`,
    `done`,
    `for p in "$(command -v ${SAS_COMMAND} 2>/dev/null)" \\`,
    `  "$("\${SHELL:-sh}" -lc ${onPath} </dev/null 2>/dev/null | tail -n 1)" \\`,
    `  "$(sh -lc ${onPath} </dev/null 2>/dev/null | tail -n 1)"; do`,
    `  case "$p" in /*) if [ -f "$p" ] && [ -x "$p" ]; then echo "$p"; exit 0; fi;; esac`,
    `done`,
    `exit 1`,
  ].join("\n");
  return `sh -c ${shellQuote(script)}`;
}

/** The path findSasCommand printed, if it found SAS. */
export function parseFoundSas(stdout: string): string | undefined {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("/"))
    .pop();
}

export class SasNotFoundError extends Error {}

// Where SAS was found, by server (serverKey), for this window's lifetime.
const found = new Map<string, string>();

/** Where SAS was found on the server earlier, if it was looked for. */
export function foundSasPath(server: ServerAddress): string | undefined {
  return found.get(serverKey(server));
}

/**
 * The profile, with the path SAS was found at on its server when it is an
 * SSH profile without saspath and SAS was looked for there.
 */
export function withFoundSasPath(profile: Profile): Profile {
  if (profile.connectionType !== ConnectionType.SSH || profile.saspath) {
    return profile;
  }
  const saspath = foundSasPath(profile);
  return saspath ? { ...profile, saspath } : profile;
}

/**
 * Like withFoundSasPath, but looks for SAS on the server when it hasn't been
 * looked for yet in this window (before any session connected). If the server
 * can't be reached or has no SAS, the profile comes back unchanged.
 */
export async function withDetectedSasPath(profile: Profile): Promise<Profile> {
  if (
    profile.connectionType !== ConnectionType.SSH ||
    profile.saspath ||
    isWindowsSSHProfile(profile)
  ) {
    return profile;
  }
  const known = withFoundSasPath(profile);
  if (known.connectionType === ConnectionType.SSH && known.saspath) {
    return known;
  }
  const shell = new SshShell(profile);
  try {
    const saspath = await findSasOnServer(profile, (command) =>
      shell.run(command),
    );
    return { ...profile, saspath };
  } catch {
    return profile;
  } finally {
    shell.dispose();
  }
}

/**
 * Where SAS is on the server: looked for once per server and window.
 * Throws SasNotFoundError, naming the places it looked, if SAS isn't there.
 */
export async function findSasOnServer(
  server: ServerAddress,
  run: RunOnServer,
): Promise<string> {
  const key = serverKey(server);
  const known = found.get(key);
  if (known) {
    return known;
  }
  const { stdout } = await run(findSasCommand());
  const path = parseFoundSas(stdout);
  if (!path) {
    throw new SasNotFoundError(
      l10n.t(
        "SAS was not found on {host}. The extension looked in {paths}, and for {command} on PATH. Set saspath in the connection profile to the SAS executable on the server. For SAS on Windows, set platform to windows.",
        {
          host: server.host,
          paths: KNOWN_SAS_PATHS.join(", "),
          command: SAS_COMMAND,
        },
      ),
    );
  }
  found.set(key, path);
  return path;
}

/** Forgets where SAS was found, for tests. */
export function clearFoundSasPaths(): void {
  found.clear();
}
