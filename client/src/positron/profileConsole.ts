// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  type LanguageRuntimeMetadata,
  LanguageRuntimeSessionMode,
  type PositronApi,
} from "./positron-types";

/** The connection profile a SAS runtime or session runs, from its metadata. */
function runtimeProfile(runtime: LanguageRuntimeMetadata): string | undefined {
  const extra = runtime.extraRuntimeData;
  if (extra && typeof extra === "object" && "profile" in extra) {
    const value: unknown = Reflect.get(extra, "profile");
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

/**
 * What showConsoleForProfile did: the profile's console was already in front,
 * it brought one forward, it started one, or there is no runtime for the
 * profile to start.
 */
export type ProfileConsoleResult =
  "foreground" | "focused" | "started" | "none";

/** The parts of Positron's runtime API that showConsoleForProfile uses. */
export type ProfileConsoleRuntime = Pick<
  PositronApi["runtime"],
  | "getActiveSessions"
  | "getForegroundSession"
  | "focusSession"
  | "getRegisteredRuntimes"
  | "startLanguageRuntime"
>;

/**
 * Show a SAS console for a connection profile the user just switched to:
 * bring its console to the front when one is running, else start one. Other
 * profiles' consoles keep running.
 */
export async function showConsoleForProfile(
  runtime: ProfileConsoleRuntime,
  profile: string,
): Promise<ProfileConsoleResult> {
  const [sessions, foreground] = await Promise.all([
    runtime.getActiveSessions(),
    runtime.getForegroundSession(),
  ]);
  const consoles = sessions.filter(
    (s) =>
      s.runtimeMetadata.languageId === "sas" &&
      s.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
      runtimeProfile(s.runtimeMetadata) === profile,
  );
  if (
    consoles.some(
      (s) => s.metadata.sessionId === foreground?.metadata.sessionId,
    )
  ) {
    return "foreground";
  }
  if (consoles.length > 0) {
    runtime.focusSession(consoles[0].metadata.sessionId);
    return "focused";
  }

  const runtimes = await runtime.getRegisteredRuntimes();
  const toStart = runtimes.find(
    (r) => r.languageId === "sas" && runtimeProfile(r) === profile,
  );
  if (!toStart) {
    return "none";
  }
  await runtime.startLanguageRuntime(
    toStart.runtimeId,
    toStart.runtimeShortName,
  );
  return "started";
}
