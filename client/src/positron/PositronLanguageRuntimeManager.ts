// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
/* eslint-disable @typescript-eslint/no-unused-vars */

import type {
  LanguageRuntimeManager,
  LanguageRuntimeMetadata,
  RuntimeSessionMetadata,
  LanguageRuntimeSession,
} from "./positron-types";
import {
  LanguageRuntimeStartupBehavior,
  LanguageRuntimeSessionLocation,
} from "./positron-types";
import { EventEmitter } from "vscode";
import { ProfileConfig } from "../components/profile";
import type { Profile } from "../components/profile";
import { SASLanguageRuntimeSession } from "./PositronLanguageRuntimeSession";
import {
  forgetConsole,
  isPersistentProfile,
  isRestorableProfile,
  recordedConsole,
  recordedSessionState,
  restoreSettled,
  restoreValidated,
  takePendingAttach,
} from "./persistentSessions";

export class SASLanguageRuntimeManager implements LanguageRuntimeManager {
  private _profileConfig: ProfileConfig;
  private _onDidDiscoverRuntime = new EventEmitter<LanguageRuntimeMetadata>();

  readonly onDidDiscoverRuntime = this._onDidDiscoverRuntime.event;

  constructor() {
    this._profileConfig = new ProfileConfig();
  }

  /**
   * Trigger initial runtime discovery
   * This should be called after the manager is registered to populate the runtime list
   */
  async triggerInitialDiscovery(): Promise<void> {
    const profiles = this._profileConfig.getAllProfiles();

    for (const [profileName, profile] of Object.entries(profiles)) {
      const metadata: LanguageRuntimeMetadata = {
        runtimeId: `sas-${profileName}`,
        runtimeName: `SAS (${profileName})`,
        runtimeShortName: profileName,
        runtimeVersion: "9.4+",
        runtimeSource: "SAS Extension",
        runtimePath: "",
        languageName: "SAS",
        languageId: "sas",
        languageVersion: "9.4+",
        base64EncodedIconSvg: this.getSASIconSvg(),
        startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
        sessionLocation: this.getSessionLocation(profile),
        extraRuntimeData: {
          profile: profileName,
          connectionType: profile.connectionType,
        },
      };

      this._onDidDiscoverRuntime.fire(metadata);
    }
  }

  /**
   * Discover all available SAS runtimes based on configured profiles
   */
  async *discoverAllRuntimes(): AsyncGenerator<LanguageRuntimeMetadata> {
    const profiles = this._profileConfig.getAllProfiles();

    for (const [profileName, profile] of Object.entries(profiles)) {
      const metadata: LanguageRuntimeMetadata = {
        runtimeId: `sas-${profileName}`,
        runtimeName: `SAS (${profileName})`,
        runtimeShortName: profileName,
        runtimeVersion: "9.4+", // SAS version - could be extracted from profile if available
        runtimeSource: "SAS Extension",
        runtimePath: "", // Not applicable for SAS remote connections
        languageName: "SAS",
        languageId: "sas",
        languageVersion: "9.4+",
        base64EncodedIconSvg: this.getSASIconSvg(),
        startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
        sessionLocation: this.getSessionLocation(profile),
        extraRuntimeData: {
          profile: profileName,
          connectionType: profile.connectionType,
        },
      };

      yield metadata;
      this._onDidDiscoverRuntime.fire(metadata);
    }
  }

  /**
   * Get the recommended workspace runtime: the active profile. It starts only
   * when picked (Explicit), like the discovered runtimes. Positron starts an
   * Implicit recommendation when a .sas file opens, and, because of the
   * `languageRuntimes` contribution, asks for the recommendation at startup,
   * which would connect (and prompt for sign-in) without the user asking.
   */
  async recommendedWorkspaceRuntime(): Promise<
    LanguageRuntimeMetadata | undefined
  > {
    const activeProfileName = this._profileConfig.getActiveProfile();
    if (!activeProfileName) {
      return undefined;
    }

    const profile = this._profileConfig.getProfileByName(activeProfileName);
    if (!profile) {
      return undefined;
    }

    return {
      runtimeId: `sas-${activeProfileName}`,
      runtimeName: `SAS (${activeProfileName})`,
      runtimeShortName: activeProfileName,
      runtimeVersion: "9.4+",
      runtimeSource: "SAS Extension",
      runtimePath: "",
      languageName: "SAS",
      languageId: "sas",
      languageVersion: "9.4+",
      base64EncodedIconSvg: this.getSASIconSvg(),
      startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
      sessionLocation: this.getSessionLocation(profile),
      extraRuntimeData: {
        profile: activeProfileName,
        connectionType: profile.connectionType,
      },
    };
  }

  /**
   * Validate runtime metadata
   */
  async validateMetadata(
    metadata: LanguageRuntimeMetadata,
  ): Promise<LanguageRuntimeMetadata> {
    // Extract profile name from metadata
    const profileName = this.getProfileNameFromMetadata(metadata.extraRuntimeData);
    if (!profileName) {
      throw new Error("No profile specified in runtime metadata");
    }

    const profile = this._profileConfig.getProfileByName(profileName);
    if (!profile) {
      throw new Error(`Profile '${profileName}' not found`);
    }

    // Validate the profile
    const validationResult = this._profileConfig.validateProfile({
      name: profileName,
      profile,
    });

    if (validationResult.type === "error") {
      throw new Error(validationResult.error);
    }

    return metadata;
  }

  /**
   * Create a new SAS session
   */
  async createSession(
    runtimeMetadata: LanguageRuntimeMetadata,
    sessionMetadata: RuntimeSessionMetadata,
  ): Promise<LanguageRuntimeSession> {
    console.log("createSession called with:", {
      runtimeMetadata: runtimeMetadata ? "present" : "missing",
      sessionMetadata: sessionMetadata ? "present" : "missing",
      sessionId: sessionMetadata?.sessionId,
    });

    if (!sessionMetadata || !sessionMetadata.sessionId) {
      throw new Error("Invalid session metadata - sessionId is required");
    }

    const profileName = this.getProfileNameFromMetadata(runtimeMetadata.extraRuntimeData);
    if (!profileName) {
      throw new Error("No profile specified in runtime metadata");
    }

    console.log("Creating SAS session with metadata:", {
      sessionId: sessionMetadata.sessionId,
      sessionMode: sessionMetadata.sessionMode,
      profileName: profileName,
    });

    let session: LanguageRuntimeSession;
    try {
      session = new SASLanguageRuntimeSession(
        runtimeMetadata,
        sessionMetadata,
        profileName,
        // "SAS: Attach to SAS Session" starts this console for a session.
        takePendingAttach(profileName),
      );

      console.log("Session object created successfully");
      console.log("  - sessionId:", session.sessionId);
      console.log("  - sessionMode:", session.sessionMode);
      console.log("  - type:", typeof session);
      console.log("  - constructor:", session.constructor.name);
      console.log("  - has required properties:", {
        hasSessionId: 'sessionId' in session && session.sessionId !== undefined,
        hasSessionMode: 'sessionMode' in session && session.sessionMode !== undefined,
        hasStart: 'start' in session && typeof session.start === 'function',
        hasOnDidReceiveRuntimeMessage: 'onDidReceiveRuntimeMessage' in session,
        hasOnDidChangeRuntimeState: 'onDidChangeRuntimeState' in session,
        hasOnDidEndSession: 'onDidEndSession' in session,
      });
    } catch (error) {
      console.error("Failed to create session object:", error);
      throw error;
    }

    // Don't call start() here - Positron will call it when ready
    // This was causing start() to be called twice
    console.log("Returning session object to Positron (Positron will call start())");
    // Helper to check if object has metadata property
    function hasMetadataValue(obj: unknown): obj is { metadata: unknown } {
      return typeof obj === "object" && obj !== null && "metadata" in obj;
    }

    console.log("Session object properties before return:", {
      hasMetadata: hasMetadataValue(session),
      metadataValue: hasMetadataValue(session) ? session.metadata : undefined,
      sessionIdValue: session.sessionId,
      sessionModeValue: session.sessionMode,
      sessionIdIsGetter: Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), 'sessionId')?.get !== undefined,
    });
    return session;
  }

  /**
   * Only consoles of persistent SSH profiles and of SAS Viya profiles with
   * `reconnect` can be reconnected after a reload: their SAS runs on, on the
   * server. Other SAS sessions end with the window; false tells Positron to
   * discard their stored metadata cleanly rather than showing them as
   * terminated sessions.
   */
  async validateSession(sessionId: string): Promise<boolean> {
    const record = recordedConsole(sessionId);
    if (!record) {
      return false;
    }
    if (!isRestorableProfile(this._profileConfig.getProfileByName(record.profile))) {
      await forgetConsole(sessionId);
      restoreSettled(sessionId);
      return false;
    }
    // A persistent SSH session that is gone (the server ended it, or this is
    // a new Workbench session): drop the console instead of restoring it
    // just to say so. When that can't be told without a prompt, restore it:
    // the console then finds out when it attaches.
    const profile = this._profileConfig.getProfileByName(record.profile);
    if (
      isPersistentProfile(profile) &&
      (await recordedSessionState(profile, record.remoteId)) === "gone"
    ) {
      await forgetConsole(sessionId);
      restoreSettled(sessionId);
      return false;
    }
    restoreValidated(sessionId);
    return true;
  }

  /**
   * Reattaches a persistent SSH or reconnecting SAS Viya console after a
   * reload. Positron then calls start(), which attaches to the SAS session on
   * the server, or starts a new one if it has ended.
   */
  async restoreSession(
    runtimeMetadata: LanguageRuntimeMetadata,
    sessionMetadata: RuntimeSessionMetadata,
    _sessionName: string,
  ): Promise<LanguageRuntimeSession> {
    const record = recordedConsole(sessionMetadata.sessionId);
    const profileName =
      record?.profile ??
      this.getProfileNameFromMetadata(runtimeMetadata.extraRuntimeData);
    if (!profileName) {
      throw new Error("No profile specified in runtime metadata");
    }
    return new SASLanguageRuntimeSession(
      runtimeMetadata,
      sessionMetadata,
      profileName,
      record?.remoteId,
    );
  }

  /**
   * Extract profile name from metadata extraRuntimeData
   */
  private getProfileNameFromMetadata(extraData: unknown): string | undefined {
    if (!extraData || typeof extraData !== "object") {
      return undefined;
    }
    if ("profile" in extraData) {
      const profile = extraData.profile;
      return typeof profile === "string" ? profile : undefined;
    }
    return undefined;
  }

  /**
   * Get SAS icon as base64-encoded SVG
   */
  private getSASIconSvg(): string {
    // Simple SAS logo placeholder - in production, use the actual SAS icon
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="45" fill="#0066CC"/>
        <text x="50" y="60" font-family="Arial" font-size="40" fill="white" text-anchor="middle" font-weight="bold">S</text>
      </svg>
    `;
    return Buffer.from(svg.trim()).toString("base64");
  }

  /**
   * Determine session location based on profile type
   */
  private getSessionLocation(
    profile: Profile,
  ): LanguageRuntimeSessionLocation {
    // SSH and stdio sessions are SAS processes on a machine (remote or this one)
    if (profile.connectionType === "ssh" || profile.connectionType === "stdio") {
      return LanguageRuntimeSessionLocation.Machine;
    }
    // REST/Viya connections are workspace-based
    return LanguageRuntimeSessionLocation.Workspace;
  }
}
