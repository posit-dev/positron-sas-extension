// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// With the setting SAS.tokenFile.keepFresh, keeps the SAS Viya token file for
// the saspy and r2sas configurations up to date while a SAS Viya profile is
// signed in, and removes it when that stops. Off by default: it leaves an
// access token (user-readable only) on disk for as long as you are signed in.
import { Disposable, authentication, workspace } from "vscode";

import { getSilentViyaSession } from "../components/AuthProvider";
import { ConnectionType, ProfileConfig } from "../components/profile";
import type { ViyaProfile } from "../components/profile";
import { getAuthLog } from "../connection/rest/auth";
import { TokenFileSync } from "./tokenFileSync";

export const KEEP_FRESH_SETTING = "tokenFile.keepFresh";

/** How often to check whether the token is about to expire. */
const CHECK_INTERVAL_MS = 60 * 1000;

export class TokenFileKeeper implements Disposable {
  private readonly sync = new TokenFileSync();
  private readonly disposables: Disposable[];
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  constructor() {
    this.disposables = [
      workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration(`SAS.${KEEP_FRESH_SETTING}`) ||
          event.affectsConfiguration("SAS.connectionProfiles")
        ) {
          void this.check(true);
        }
      }),
      authentication.onDidChangeSessions((event) => {
        if (event.provider.id === "SAS") {
          void this.check(true);
        }
      }),
    ];
    void this.check(true);
  }

  private enabled(): boolean {
    return workspace
      .getConfiguration("SAS")
      .get<boolean>(KEEP_FRESH_SETTING, false);
  }

  private async check(force: boolean): Promise<void> {
    if (!this.enabled()) {
      this.stopTimer();
      this.sync.clear({ onlyIfWritten: true });
      return;
    }
    this.startTimer();
    if (this.busy || (!force && !this.sync.due())) {
      return;
    }
    this.busy = true;
    try {
      const profileConfig = new ProfileConfig();
      const name = profileConfig.getActiveProfile();
      const profile = name
        ? profileConfig.getProfileByName<ViyaProfile>(name)
        : undefined;
      const session =
        profile?.connectionType === ConnectionType.Rest
          ? await getSilentViyaSession()
          : undefined;
      if (profile && session) {
        this.sync.update(profile.endpoint, session.accessToken);
      } else {
        // Signed out, or not a SAS Viya profile: no token stays on disk.
        this.sync.clear();
      }
    } catch (error) {
      // A server that can't be reached for a moment is not a sign-out.
      getAuthLog().warn(
        `Keeping the Viya token file fresh failed: ${error instanceof Error ? error.message : "error"}`,
      );
    } finally {
      this.busy = false;
    }
  }

  private startTimer(): void {
    this.timer ??= setInterval(() => void this.check(false), CHECK_INTERVAL_MS);
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  dispose(): void {
    this.stopTimer();
    this.sync.clear({ onlyIfWritten: true });
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
