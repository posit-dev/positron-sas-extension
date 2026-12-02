// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The background jobs of the active connection profile, when it isn't a
// SAS Viya one: where they run follows from the profile, as for the SAS
// console.
import { env, l10n, window } from "vscode";

import { profileConfig } from "../../commands/profile";
import { getSecretStorage } from "../../components/ExtensionContext";
import {
  AuthType,
  ConnectionType,
  Profile,
  toAutoExecLines,
} from "../../components/profile";
import { ITCProtocol } from "../../connection/itc/types";
import { sshUsername } from "../../connection/ssh/defaults";
import { findSasOnServer } from "../../connection/ssh/findSas";
import {
  isWindowsSSHProfile,
  toWindowsSasOptions,
} from "../../connection/ssh/platform";
import type { JobsPage } from "../JobsModel";
import type { JobsBackend } from "../backend";
import type { ComputeLogLine, ExecutionJob } from "../types";
import { JobHost, ProcessJobs } from "./ProcessJobs";
import { LocalShell, SshShell } from "./shell";
import { UnixHost, sasCommandOf } from "./unix";
import { PowerShellShell, RunnerConfig, WindowsHost } from "./windows";

/** The ITC session's stored passwords (connection/itc). */
const ITC_SECRET_STORAGE = "ITC_SECRET_STORAGE";
const DEFAULT_IOM_PORT = 8591;

/** The connection types whose jobs run as SAS processes. */
export const PROCESS_CONNECTION_TYPES: string[] = [
  ConnectionType.Stdio,
  ConnectionType.SSH,
  ConnectionType.COM,
  ConnectionType.IOM,
];

/** Jobs that can't run for this profile: every call says why. */
export class UnavailableJobs implements JobsBackend {
  constructor(readonly reason: string) {}

  private fail(): never {
    throw new Error(this.reason);
  }
  listJobs(): Promise<JobsPage> {
    this.fail();
  }
  getState(): Promise<string> {
    this.fail();
  }
  getJob(): Promise<ExecutionJob> {
    this.fail();
  }
  cancel(): Promise<void> {
    this.fail();
  }
  deleteJob(): Promise<void> {
    this.fail();
  }
  getLogLines(): Promise<ComputeLogLine[]> {
    this.fail();
  }
  getFileText(): Promise<string> {
    this.fail();
  }
}

/**
 * The jobs of the active profile, kept while the profile stays the same.
 * `onCreated` gets each new ProcessJobs, e.g. to prune old jobs.
 */
export class ProcessJobsSource {
  private current:
    { key: string; jobs: ProcessJobs | UnavailableJobs } | undefined;

  constructor(private readonly onCreated: (jobs: ProcessJobs) => void) {}

  /** Whether the active profile runs jobs as processes. */
  isActive(): boolean {
    const detail = profileConfig.getActiveProfileDetail();
    return PROCESS_CONNECTION_TYPES.includes(
      detail?.profile.connectionType ?? "",
    );
  }

  /** The active profile's jobs, or undefined for a SAS Viya profile. */
  get(): ProcessJobs | UnavailableJobs | undefined {
    const detail = profileConfig.getActiveProfileDetail();
    if (
      !detail ||
      !PROCESS_CONNECTION_TYPES.includes(detail.profile.connectionType ?? "")
    ) {
      return undefined;
    }
    const key = JSON.stringify(detail);
    if (this.current?.key !== key) {
      this.dispose();
      const jobs = this.create(detail.name);
      this.current = { key, jobs };
      if (jobs instanceof ProcessJobs) {
        this.onCreated(jobs);
      }
    }
    return this.current.jobs;
  }

  dispose(): void {
    if (this.current?.jobs instanceof ProcessJobs) {
      this.current.jobs.dispose();
    }
    this.current = undefined;
  }

  private create(name: string): ProcessJobs | UnavailableJobs {
    const valid = profileConfig.validateProfile(
      profileConfig.getProfileDetail(name),
    );
    if (valid.type === AuthType.Error || !valid.profile) {
      return new UnavailableJobs(valid.error);
    }
    try {
      return new ProcessJobs(hostFor(valid.profile), name);
    } catch (error) {
      return new UnavailableJobs(
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

function hostFor(profile: Profile): JobHost {
  const windows = process.platform === "win32";
  switch (profile.connectionType) {
    case ConnectionType.Stdio:
      if (windows) {
        throw new Error(
          l10n.t(
            "Background jobs for local SAS profiles need macOS or Linux. Use a COM profile for SAS on this Windows machine.",
          ),
        );
      }
      return new UnixHost(
        new LocalShell(),
        sasCommandOf(profile.saspath, profile.sasOptions, true),
        toAutoExecLines(profile.autoExec ?? []),
      );
    case ConnectionType.SSH: {
      if (!isWindowsSSHProfile(profile)) {
        const shell = new SshShell(profile);
        const { saspath, sasOptions } = profile;
        return new UnixHost(
          shell,
          saspath
            ? sasCommandOf(saspath, sasOptions)
            : async () =>
                sasCommandOf(
                  await findSasOnServer(profile, (command) =>
                    shell.run(command),
                  ),
                  sasOptions,
                ),
        );
      }
      const iom = profile.windowsProtocol === "iom";
      const protocol = iom ? ITCProtocol.IOMBridge : ITCProtocol.COM;
      return new WindowsHost(
        new PowerShellShell(new SshShell(profile)),
        runnerConfig({
          host: "localhost",
          port: iom ? profile.iomPort || DEFAULT_IOM_PORT : 0,
          protocol,
          username: iom ? sshUsername(profile) : "",
          sasOptions: toWindowsSasOptions(profile.sasOptions).options,
          interopLibraryFolderPath: profile.interopLibraryFolderPath,
        }),
        // The stored IOM password belongs to the SSH host (ssh/windows.ts).
        () =>
          iom
            ? password(`ssh:${profile.host}${protocol}${sshUsername(profile)}`)
            : Promise.resolve(""),
      );
    }
    case ConnectionType.COM:
    case ConnectionType.IOM: {
      if (!windows) {
        throw new Error(
          l10n.t(
            "Background jobs for COM and IOM profiles need Positron on Windows, as the SAS console does.",
          ),
        );
      }
      const iom = profile.connectionType === ConnectionType.IOM;
      const protocol = iom ? ITCProtocol.IOMBridge : ITCProtocol.COM;
      const host = profile.host || "localhost";
      const username = iom ? profile.username : "";
      return new WindowsHost(
        new PowerShellShell(
          new LocalShell("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
          ]),
          true,
        ),
        runnerConfig({
          host,
          port: iom ? profile.port : 0,
          protocol,
          username,
          sasOptions: profile.sasOptions ?? [],
          // Not in the profile's type, but the ITC session takes it.
          interopLibraryFolderPath:
            "interopLibraryFolderPath" in profile &&
            typeof profile.interopLibraryFolderPath === "string"
              ? profile.interopLibraryFolderPath
              : undefined,
        }),
        // The key of connection/itc's stored password.
        () =>
          iom ? password(`${host}${protocol}${username}`) : Promise.resolve(""),
      );
    }
    default:
      throw new Error(
        l10n.t("This connection profile can't run background jobs."),
      );
  }
}

function runnerConfig(
  config: Omit<RunnerConfig, "serverName" | "displayLang">,
): RunnerConfig {
  return {
    ...config,
    serverName:
      config.protocol === ITCProtocol.COM ? "ITC Local" : "ITC IOM Bridge",
    displayLang: env.language,
  };
}

/**
 * The IOM password the SAS console stored for the profile, or one the user
 * enters. A job can't ask later, so an empty one cancels the submit.
 */
async function password(key: string): Promise<string> {
  const stored = await getSecretStorage<string>(ITC_SECRET_STORAGE).get(key);
  if (stored) {
    return stored;
  }
  const entered = await window.showInputBox({
    ignoreFocusOut: true,
    password: true,
    prompt: l10n.t("Enter your password for this connection."),
    title: l10n.t("Enter your password"),
  });
  if (!entered) {
    throw new Error(l10n.t("A password is needed to run the job."));
  }
  return entered;
}
