// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Which keys public key authentication tries. A profile's
// `privateKeyFilePath` is the only key, as before. Without it, the keys in
// the SSH agent, then the key files `ssh` tries by default, so a key set up
// for `ssh` works without naming it.
import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { AgentAuthMethod, PublicKeyAuthMethod } from "ssh2";

import type { AuthHandler } from "./auth";

/**
 * The key files to try, in `~/.ssh`, newest key types first. ssh2 can't use
 * security-key (`_sk`) keys, and DSA keys are obsolete.
 */
export const DEFAULT_KEY_FILE_NAMES: readonly string[] = [
  "id_ed25519",
  "id_ecdsa",
  "id_rsa",
];

/** The default key files that exist on this machine. */
export function defaultKeyFiles(
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync,
): string[] {
  return DEFAULT_KEY_FILE_NAMES.map((name) => join(home, ".ssh", name)).filter(
    exists,
  );
}

export type KeyAttempt =
  | { type: "agent" }
  /** `configured`: the profile names the file, so its errors are reported. */
  | { type: "file"; path: string; configured: boolean };

/**
 * The SSH agent's socket, unless it is gone: a stale SSH_AUTH_SOCK (one
 * forwarded by a session that has ended, say) would fail the sign-in. On
 * Windows, the agent is a named pipe, which is used as it is.
 */
export function agentSocket(
  socket: string | undefined = process.env.SSH_AUTH_SOCK,
  exists: (path: string) => boolean = existsSync,
  windows = process.platform === "win32",
): string | undefined {
  return socket && (windows || exists(socket)) ? socket : undefined;
}

/** The public key attempts for a profile, in order. */
export function publicKeyAttempts(
  config: { privateKeyFilePath?: string },
  agent: string | undefined = agentSocket(),
  keyFiles: () => string[] = defaultKeyFiles,
): KeyAttempt[] {
  if (config.privateKeyFilePath) {
    return [
      { type: "file", path: config.privateKeyFilePath, configured: true },
    ];
  }
  return [
    ...(agent ? [{ type: "agent" as const }] : []),
    ...keyFiles().map((path) => ({
      type: "file" as const,
      path,
      configured: false,
    })),
  ];
}

/**
 * The ssh2 auth method for one attempt; undefined skips it. A default key
 * file that can't be used (an unsupported key type, or a passphrase that
 * wasn't given) is skipped, as `ssh` does.
 */
export async function publicKeyAuth(
  attempt: KeyAttempt | undefined,
  username: string,
  authHandler: AuthHandler,
  onSkip?: (path: string, error: unknown) => void,
): Promise<PublicKeyAuthMethod | AgentAuthMethod | undefined> {
  if (!attempt) {
    return undefined;
  }
  if (attempt.type === "agent") {
    return authHandler.sshAgentAuth(username);
  }
  if (attempt.configured) {
    return authHandler.privateKeyAuth(attempt.path, username);
  }
  try {
    return await authHandler.privateKeyAuth(attempt.path, username);
  } catch (error) {
    onSkip?.(attempt.path, error);
    return undefined;
  }
}

/** Where a key attempt's key comes from, for messages. */
export function describeKeyAttempt(attempt: KeyAttempt): string {
  return attempt.type === "agent" ? "the SSH agent" : attempt.path;
}

/**
 * Hands out a profile's public key attempts across ssh2's calls of the auth
 * handler. `next` also says whether another attempt is left, so the caller
 * offers "publickey" again; `reset` starts over, for a new connection.
 */
export class KeyAttempts {
  private attempts: KeyAttempt[] | undefined;

  constructor(private readonly make: () => KeyAttempt[]) {}

  next(): { attempt: KeyAttempt | undefined; more: boolean } {
    this.attempts ??= this.make();
    const attempt = this.attempts.shift();
    return { attempt, more: this.attempts.length > 0 };
  }

  reset(): void {
    this.attempts = undefined;
  }
}
