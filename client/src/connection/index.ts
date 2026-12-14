// Copyright © 2022-2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { l10n } from "vscode";

import {
  AuthType,
  COMProfile,
  ConnectionType,
  IOMProfile,
  ProfileConfig,
  ProfileDetail,
  ViyaProfile,
  toAutoExecLines,
} from "../components/profile";
import {
  createSession as createITCSession,
  getSession as getITCSession,
} from "./itc";
import { Config as ITCConfig, ITCProtocol } from "./itc/types";
import {
  Config as RestConfig,
  createSession as createRestSession,
  getSession as getRestSession,
} from "./rest";
import {
  Error2 as ComputeError,
  LogLine as ComputeLogLine,
  LogLineTypeEnum as ComputeLogLineTypeEnum,
} from "./rest/api/compute";
import { Session } from "./session";
import {
  createSession as createSSHSession,
  getSession as getSSHSession,
} from "./ssh";
import { isWindowsSSHProfile } from "./ssh/platform";
import {
  createSession as createSSHWindowsSession,
  getSession as getSSHWindowsSession,
} from "./ssh/windows";
import {
  createSession as createStdioSession,
  getSession as getStdioSession,
} from "./stdio";

let profileConfig: ProfileConfig;

export type ErrorRepresentation = ComputeError;
export type LogLine = ComputeLogLine;
export type LogLineTypeEnum = ComputeLogLineTypeEnum;
export type OnLogFn = (logs: LogLine[]) => void;

export interface RunResult {
  html5?: string;
  title?: string;
  /** The SAS listing, when the run was asked for it (#255). */
  listing?: string;
}

export interface BaseConfig {
  sasOptions?: string[];
  autoExecLines?: string[];
  sessionTags?: SessionTags;
}

/** Name, description and attributes recorded on a new SAS Viya compute session. */
export interface SessionTags {
  name?: string;
  description?: string;
  attributes?: { [key: string]: string };
}

let sessionTags: SessionTags | undefined;

/** Set the tags added to SAS Viya compute sessions created from now on. */
export function setSessionTags(tags: SessionTags | undefined): void {
  sessionTags = tags;
}

function getProfileConfig(): ProfileConfig {
  if (!profileConfig) {
    profileConfig = new ProfileConfig();
  }
  return profileConfig;
}

function validate(detail: ProfileDetail | undefined) {
  const validProfile = getProfileConfig().validateProfile(detail);

  if (validProfile.type === AuthType.Error) {
    throw new Error(validProfile.error);
  }
  return validProfile.profile;
}

function invalidConnectionType(): Error {
  return new Error(l10n.t("Invalid connectionType. Check Profile settings."));
}

/** The shared session of the active profile. */
export function getSession(): Session {
  // retrieve active & valid profile
  const profile = validate(getProfileConfig().getActiveProfileDetail());

  switch (profile?.connectionType) {
    case ConnectionType.Rest:
      return getRestSession(toRestConfig(profile));
    case ConnectionType.SSH:
      return isWindowsSSHProfile(profile)
        ? getSSHWindowsSession(profile)
        : getSSHSession(profile);
    case ConnectionType.Stdio:
      return getStdioSession(profile);
    case ConnectionType.COM:
      return getITCSession(toITCConfig(profile), ITCProtocol.COM);
    case ConnectionType.IOM:
      return getITCSession(toITCConfig(profile), ITCProtocol.IOMBridge);
    default:
      throw invalidConnectionType();
  }
}

/**
 * A new session of the named profile, separate from the shared session
 * returned by {@link getSession}. The caller owns and closes it.
 */
/**
 * A new session for a profile. `overrides.context` replaces a SAS Viya
 * profile's compute context, so a SAS console can keep the context it was
 * created with when the profile changes; other connection types ignore it.
 * `overrides.attachTo` attaches the session to that running SAS session on
 * the server instead of starting SAS: a persistent SSH profile's session, or
 * a SAS Viya compute session.
 */
export function createSessionForProfile(
  name: string,
  overrides?: { context?: string; attachTo?: string },
): Session {
  const profile = validate(getProfileConfig().getProfileDetail(name));

  switch (profile?.connectionType) {
    case ConnectionType.Rest:
      return createRestSession({
        ...toRestConfig(profile),
        ...(overrides?.context ? { context: overrides.context } : {}),
        attachTo: overrides?.attachTo,
      });
    case ConnectionType.SSH:
      return isWindowsSSHProfile(profile)
        ? createSSHWindowsSession(profile)
        : createSSHSession({
            ...profile,
            profileName: name,
            attachTo: overrides?.attachTo,
          });
    case ConnectionType.Stdio:
      return createStdioSession(profile);
    case ConnectionType.COM:
      return createITCSession(toITCConfig(profile), ITCProtocol.COM);
    case ConnectionType.IOM:
      return createITCSession(toITCConfig(profile), ITCProtocol.IOMBridge);
    default:
      throw invalidConnectionType();
  }
}

/**
 * Translates a {@link ViyaProfile} interface to a {@link RestConfig} interface.
 * @param profile an input {@link ViyaProfile} to translate.
 * @returns RestConfig instance derived from the input profile.
 */
function toRestConfig(profile: ViyaProfile): RestConfig {
  const mapped: RestConfig = profile;
  mapped.sessionTags = sessionTags;
  if (profile.autoExec) {
    mapped.autoExecLines = toAutoExecLines(profile.autoExec);
  }
  return mapped;
}

/**
 * Translates a {@link COMProfile} or {@link IOMProfile} interface to a {@link ITCConfig} interface.
 * @param profile an input {@link COMProfile} or {@link IOMProfile} to translate.
 * @returns ITCConfig instance derived from the input profile.
 */

function toITCConfig(profile: COMProfile | IOMProfile): Partial<ITCConfig> {
  const mapped: Partial<ITCConfig> = profile;

  if (profile.autoExec) {
    mapped.autoExecLines = toAutoExecLines(profile.autoExec);
  }

  return mapped;
}
