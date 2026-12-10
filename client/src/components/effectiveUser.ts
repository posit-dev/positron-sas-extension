// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Who a SAS connection runs as. This can differ from the local (Positron)
// account: a second Viya account, a run-as compute context, an ssh profile
// with another username, an ITC/IOM login. Nothing here imports `vscode`, so
// the logic is unit-testable.
import { tokenClaim } from "./tokenClaims";

/** The account signed in to SAS Viya (and Clinical Acceleration). */
export interface AccountUser {
  /** The login id. */
  user: string;
  /** The display name, when it differs from the id. */
  name?: string;
  /**
   * Acting as a SAS administrator: the user opted in to the assumable group
   * SASAdministrators when signing in, so the token's scopes carry it.
   */
  sasAdministrator?: boolean;
}

/** The assumable group of SAS Viya administrators. */
export const SAS_ADMINISTRATORS = "SASAdministrators";

/**
 * Whether a SAS Logon token acts as SAS administrator. SASAdministrators is an
 * assumable group: it is a scope of the token only when the user opted in at
 * sign-in, so membership alone doesn't make this true.
 */
export function isSasAdministratorToken(
  accessToken: string | undefined,
): boolean {
  return tokenClaim(accessToken, "scope", { splitString: true }).includes(
    SAS_ADMINISTRATORS,
  );
}

/** The user SAS reports for a running session (&SYSUSERID). */
export interface SessionUser {
  user: string;
  host?: string;
  /** The operating system SAS runs on (&SYSSCP). */
  os?: string;
}

/** What is known about the user of one profile. */
export interface ProfileUsers {
  account?: AccountUser;
  session?: SessionUser;
}

const sameUser = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The user the connection runs as: the user SAS reports, else the signed-in
 * account.
 */
export function effectiveUserName(
  users: ProfileUsers | undefined,
): string | undefined {
  return users?.session?.user || users?.account?.user || undefined;
}

/**
 * The header of the SAS Viya views: the effective user, marked when the
 * sign-in acts as SAS administrator.
 */
export function viyaHeader(
  users: ProfileUsers | undefined,
  adminLabel = "Viya Admin",
): string | undefined {
  const user = effectiveUserName(users);
  if (!users?.account?.sasAdministrator) {
    return user;
  }
  return user ? `${user} · ${adminLabel}` : adminLabel;
}

/** Whether the effective user is not the local account. */
export function differsFromLocal(
  users: ProfileUsers | undefined,
  localUser: string,
): boolean {
  const user = effectiveUserName(users);
  return !!user && !!localUser && !sameUser(user, localUser);
}

/** Whether the sign-in and the SAS session are two different users. */
export function accountDiffersFromSession(
  users: ProfileUsers | undefined,
): boolean {
  return (
    !!users?.account?.user &&
    !!users.session?.user &&
    !sameUser(users.account.user, users.session.user)
  );
}

export interface UserDescription {
  /** `label: value` pairs, in display order. */
  rows: Array<[string, string]>;
  /** Plain-text hints, such as a user who is not the local account. */
  notes: string[];
}

/** Text for a tooltip: who the connection runs as, and what to watch for. */
export function describeUsers(
  users: ProfileUsers | undefined,
  localUser: string,
  t: (message: string) => string = (m) => m,
): UserDescription {
  const rows: Array<[string, string]> = [];
  const notes: string[] = [];
  const user = effectiveUserName(users);
  if (!user) {
    return { rows, notes };
  }
  rows.push([t("SAS user"), user]);
  if (users?.account?.name && !sameUser(users.account.name, user)) {
    rows.push([t("Name"), users.account.name]);
  }
  if (users?.session?.host) {
    rows.push([t("SAS host"), users.session.host]);
  }
  if (localUser) {
    rows.push([t("Local account"), localUser]);
  }
  if (accountDiffersFromSession(users)) {
    rows.push([t("Signed in as"), users?.account?.user ?? ""]);
    notes.push(t("SAS runs as a different user than the one signed in."));
  }
  if (users?.account?.sasAdministrator) {
    notes.push(
      t(
        "Viya Admin: this sign-in acts as SAS administrator (SASAdministrators was chosen when signing in).",
      ),
    );
  }
  if (differsFromLocal(users, localUser)) {
    notes.push(t("This is not your local account."));
  }
  return { rows, notes };
}

type Listener = () => void;

/** The users of each profile, with change notification. */
export class UserStore {
  private readonly users = new Map<string, ProfileUsers>();
  private readonly listeners = new Set<Listener>();

  get(profile: string | undefined): ProfileUsers | undefined {
    return profile ? this.users.get(profile) : undefined;
  }

  setAccount(profile: string, account: AccountUser | undefined): void {
    this.update(profile, (u) => ({ ...u, account }));
  }

  setSession(profile: string, session: SessionUser | undefined): void {
    this.update(profile, (u) => ({ ...u, session }));
  }

  /** Forget everything about a profile (its connection ended). */
  clear(profile: string): void {
    if (this.users.delete(profile)) {
      this.notify();
    }
  }

  onDidChange(listener: Listener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private update(
    profile: string,
    change: (users: ProfileUsers) => ProfileUsers,
  ): void {
    const before = this.users.get(profile) ?? {};
    const after = change(before);
    if (JSON.stringify(before) === JSON.stringify(after)) {
      return;
    }
    if (!after.account && !after.session) {
      this.users.delete(profile);
    } else {
      this.users.set(profile, after);
    }
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((l) => l());
  }
}

/** The extension's users, shared by the status bar, the views and sessions. */
export const userStore = new UserStore();
