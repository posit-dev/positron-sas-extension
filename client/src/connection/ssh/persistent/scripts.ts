// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Shell commands for a persistent SAS session on a UNIX or Linux server.
//
// SAS runs detached from the SSH connection, in its own folder
// $HOME/.positron-sas/sessions/<id>/:
//
//   in          a FIFO: SAS's standard input. The wrapper holds it open for
//               reading and writing, so writers can come and go without SAS
//               ever reading end-of-file.
//   out.log     SAS's standard output and error, as the pty shell merged them
//   sas.pid     SAS's process id
//   exitcode    written when SAS ends
//   heartbeat   touched by the client; the wrapper ends an idle session
//   closing     the client ended the session: the wrapper removes the folder
//   reader.pid  the reader that streams out.log to the attached client
//   meta.json   who started the session, and when
//   state.json  SAS's WORK folder and encoding, for clients that attach later
//
// The client writes to `in` and follows out.log from a byte offset, so it can
// reconnect after the SSH connection drops and go on where it stopped. All
// commands are plain POSIX sh.

/** The folder of all sessions, relative to the user's home. */
export const SESSIONS_FOLDER = ".positron-sas/sessions";

/** The SAS options a line-mode session starts with, before the profile's. */
export const LINE_MODE_OPTIONS = [
  "-nodms",
  "-noterminal",
  "-nosyntaxcheck",
  // SAS otherwise wraps log lines at about 78 columns, and a wrapped line of
  // the code the Positron console adds around a submission can't be told
  // from the user's log. A -linesize in the profile's sasOptions comes later
  // and wins.
  "-linesize",
  "max",
];

/** What the reader writes to stderr before the log: its start offset. */
export const OFFSET_TAG = "POSITRON_SAS_OFFSET";

/** The reader's exit status when the session folder is gone. */
export const EXIT_NO_SESSION = 3;

/** Single-quotes a string for sh. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Session ids are made by the client; anything else is refused. */
export function isSessionId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(id);
}

function sessionDir(id: string): string {
  if (!isSessionId(id)) {
    throw new Error(`Invalid SAS session id: ${id}`);
  }
  return `"$HOME/${SESSIONS_FOLDER}/${id}"`;
}

/**
 * The command line that starts SAS in line mode. `saspath` and the options
 * are used as written, so a profile can put a launcher in front of SAS.
 */
export function sasCommandLine(saspath: string, sasOptions?: string[]): string {
  return [
    "env",
    '_JAVA_OPTIONS="-Djava.awt.headless=true"',
    saspath,
    ...LINE_MODE_OPTIONS,
    ...(sasOptions ?? []),
  ].join(" ");
}

/**
 * The wrapper that runs SAS in the session folder, records its pid and exit
 * code, and ends it after `idleMinutes` without a heartbeat (0: never).
 */
export function wrapperScript(
  sasCommand: string,
  idleMinutes: number,
  // Seconds in a "minute": shorter in tests.
  tick = 60,
): string {
  const idle = Math.max(0, Math.floor(idleMinutes));
  return `#!/bin/sh
# A SAS session for the SAS Extension for Positron.
cd "$(dirname "$0")" || exit 1
exec 3<>in || exit 1
${sasCommand} <&3 >>out.log 2>&1 &
sas=$!
echo "$sas" > sas.pid
watchdog=
if [ ${idle} -gt 0 ]; then
  (
    idle=0
    while kill -0 "$sas" 2>/dev/null; do
      sleep ${tick}
      if [ -e heartbeat ]; then
        rm -f heartbeat
        idle=0
      else
        idle=$((idle + 1))
      fi
      if [ "$idle" -ge ${idle} ]; then
        echo "NOTE: No client for ${idle} minutes: ending this SAS session." >>out.log
        echo 'endsas;' >&3
        sleep ${10 * tick}
        kill -TERM "$sas" 2>/dev/null
        exit 0
      fi
    done
  ) &
  watchdog=$!
fi
wait "$sas"
echo $? > exitcode
[ -n "$watchdog" ] && kill "$watchdog" 2>/dev/null
exec 3>&-
rm -f in
if [ -e closing ]; then
  cd .. && rm -rf "$OLDPWD"
fi
`;
}

/** Who started a session, kept in its meta.json. */
export interface SessionMeta {
  profile: string;
  saspath: string;
  createdAt: string;
  client: string;
}

/**
 * Creates the session folder and starts the wrapper detached from the SSH
 * connection: in its own session (setsid) where the server has it, with
 * hangups ignored (nohup) everywhere. Prints "started".
 */
export function launchCommand(
  id: string,
  meta: SessionMeta,
  wrapper: string,
): string {
  const dir = sessionDir(id);
  const detached = "sh session.sh </dev/null >/dev/null 2>&1 &";
  return [
    "umask 077",
    `mkdir -p ${dir} && cd ${dir} || exit 1`,
    `printf '%s' ${shellQuote(JSON.stringify(meta))} > meta.json`,
    `printf '%s' ${shellQuote(wrapper)} > session.sh`,
    ": > out.log",
    // The FIFO exists before the wrapper starts, so a writer that comes
    // first can't create a plain file in its place.
    "mkfifo in || exit 1",
    `if command -v setsid >/dev/null 2>&1; then setsid nohup ${detached} else nohup ${detached} fi`,
    "echo started",
  ].join("\n");
}

/**
 * Streams out.log from a byte offset (from its end when `offset` is
 * undefined) until SAS ends, then exits 0. Writes `OFFSET_TAG <offset>` to
 * stderr first. A reader that starts stops the one before it, which belonged
 * to a connection that dropped, or to another client.
 */
export function readerCommand(id: string, offset?: number): string {
  const start =
    offset === undefined
      ? "n=$(( $(wc -c < out.log) + 1 ))"
      : `n=${Math.max(0, Math.floor(offset)) + 1}`;
  return [
    `cd ${sessionDir(id)} 2>/dev/null || exit ${EXIT_NO_SESSION}`,
    "if [ -f reader.pid ]; then kill $(cat reader.pid) 2>/dev/null; fi",
    start,
    `echo "${OFFSET_TAG} $((n - 1))" >&2`,
    'tail -c +"$n" -f out.log & t=$!',
    'echo "$$ $t" > reader.pid',
    "while [ ! -e exitcode ]; do",
    '  kill -0 "$t" 2>/dev/null || exit 1',
    "  sleep 1",
    "done",
    "sleep 1",
    'kill "$t" 2>/dev/null',
    "exit 0",
  ].join("\n");
}

/** Copies its input to SAS's standard input. */
export function writerCommand(id: string): string {
  return `cd ${sessionDir(id)} 2>/dev/null && [ -p in ] || exit ${EXIT_NO_SESSION}\nexec cat > in`;
}

/** Tells the wrapper that a client is attached. */
export function heartbeatCommand(id: string): string {
  return `: > ${sessionDir(id)}/heartbeat`;
}

/**
 * Ends the session: SAS gets `endsas;` after anything it is running, and
 * the wrapper removes the folder once SAS ends. With `force`, SAS is also
 * terminated if it hasn't ended after `graceSeconds`. A session that has
 * already ended is removed at once.
 */
export function closeCommand(
  id: string,
  force = false,
  graceSeconds = 15,
): string {
  const dir = sessionDir(id);
  const lines = [
    `cd ${dir} 2>/dev/null || exit 0`,
    `if [ -e exitcode ] || [ ! -p in ]; then cd .. && rm -rf ${dir}; exit 0; fi`,
    ": > closing",
    "printf 'endsas;\\n' > in",
  ];
  if (force) {
    lines.push(
      `(sleep ${graceSeconds}; [ -e exitcode ] || kill -TERM "$(cat sas.pid)") >/dev/null 2>&1 &`,
    );
  }
  return lines.join("\n");
}

/** What a client that attaches later needs to know about the session. */
export interface SessionState {
  workDir: string;
  /** SAS's name for the session encoding, if SAS reported it. */
  encoding?: string;
}

/** Saves the session's state (state.json) for clients that attach later. */
export function writeStateCommand(id: string, state: SessionState): string {
  return `cd ${sessionDir(id)} 2>/dev/null && printf '%s' ${shellQuote(JSON.stringify(state))} > state.json`;
}

/** Prints state.json, if the session has one. */
export function readStateCommand(id: string): string {
  return `cat ${sessionDir(id)}/state.json 2>/dev/null; true`;
}

export function parseState(stdout: string): SessionState | undefined {
  try {
    const state = JSON.parse(stdout);
    return typeof state?.workDir === "string" && state.workDir
      ? {
          workDir: state.workDir,
          encoding:
            typeof state.encoding === "string" ? state.encoding : undefined,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

export type SessionStatus = "running" | "ended" | "missing";

/** Prints running, ended or missing. */
export function statusCommand(id: string): string {
  return [
    `cd ${sessionDir(id)} 2>/dev/null || { echo missing; exit 0; }`,
    'if [ ! -e exitcode ] && [ -f sas.pid ] && kill -0 "$(cat sas.pid)" 2>/dev/null; then echo running; else echo ended; fi',
  ].join("\n");
}

export function parseStatus(stdout: string): SessionStatus {
  const status = stdout.trim();
  return status === "running" || status === "ended" ? status : "missing";
}

/** Prints one line per session: id, status, meta.json, tab-separated. */
export function listCommand(): string {
  return [
    `for d in "$HOME/${SESSIONS_FOLDER}"/*/; do`,
    '  [ -f "$d/meta.json" ] || continue',
    "  st=ended",
    '  if [ ! -e "$d/exitcode" ] && [ -f "$d/sas.pid" ] && kill -0 "$(cat "$d/sas.pid")" 2>/dev/null; then st=running; fi',
    `  printf '%s\\t%s\\t' "$(basename "$d")" "$st"`,
    `  tr -d '\\n\\t' < "$d/meta.json"`,
    "  echo",
    "done",
  ].join("\n");
}

export interface RemoteSession {
  id: string;
  status: "running" | "ended";
  meta?: Partial<SessionMeta>;
}

export function parseList(stdout: string): RemoteSession[] {
  const sessions: RemoteSession[] = [];
  for (const line of stdout.split("\n")) {
    const [id, status, metaText] = line.split("\t");
    if (
      !id ||
      !isSessionId(id) ||
      (status !== "running" && status !== "ended")
    ) {
      continue;
    }
    let meta: Partial<SessionMeta> | undefined;
    try {
      meta = metaText ? JSON.parse(metaText) : undefined;
    } catch {
      meta = undefined;
    }
    sessions.push({ id, status, meta });
  }
  return sessions;
}

/** The start offset the reader reports, from its stderr. */
export function parseOffset(stderr: string): number | undefined {
  const match = stderr.match(new RegExp(`${OFFSET_TAG} (\\d+)`));
  return match ? Number(match[1]) : undefined;
}
