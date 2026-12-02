// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// What an SSH profile uses for the settings it leaves out, as the `ssh`
// command does.
import { userInfo } from "os";

/** The SSH port, when a profile doesn't set one. */
export const DEFAULT_SSH_PORT_NUMBER = 22;

/**
 * The user name on this machine, which `ssh` signs in with when it isn't
 * given one. On Windows, it is the account name without the domain.
 */
export function localUsername(): string {
  try {
    return userInfo().username;
  } catch {
    // No entry for this user in the password database (some containers).
    return process.env.USER || process.env.USERNAME || "";
  }
}

/** The user an SSH profile signs in as: its `username`, else the local user. */
export function sshUsername(profile: { username?: string }): string {
  return profile.username?.trim() || localUsername();
}
