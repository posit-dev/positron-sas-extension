// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The r2sas configuration (sascfg_personal.R) for a connection profile, like
// the saspy one (saspyConfig.ts). r2sas (https://github.com/sol-eng/r2sas) is
// a native R interface to SAS, modelled on saspy: SAS over stdio or SSH, and
// SAS Viya through the Compute REST API. This module does not use the vscode
// API, so it can be unit tested without a VS Code host.
import type { ConnectionType, Profile } from "../components/profile";
import { isWindowsSSHProfile } from "../connection/ssh/platform";
import { SASPY_TOKEN_ENV, rq } from "./saspyConfig";

// ConnectionType values; the enum itself is only imported as a type (see above).
/* eslint-disable @typescript-eslint/consistent-type-assertions */
const REST = "rest" as ConnectionType.Rest;
const SSH = "ssh" as ConnectionType.SSH;
const IOM = "iom" as ConnectionType.IOM;
const COM = "com" as ConnectionType.COM;
const STDIO = "stdio" as ConnectionType.Stdio;
/* eslint-enable @typescript-eslint/consistent-type-assertions */

// Same as DEFAULT_COMPUTE_CONTEXT in components/profile.
const DEFAULT_COMPUTE_CONTEXT = "SAS Job Execution compute context";

/** The file name r2sas looks for in the working directory. */
export const R2SAS_CONFIG_FILE = "sascfg_personal.R";

const R_RESERVED = new Set([
  "if",
  "else",
  "repeat",
  "while",
  "function",
  "for",
  "next",
  "break",
  "TRUE",
  "FALSE",
  "NULL",
  "Inf",
  "NaN",
  "NA",
  "in",
]);

/**
 * r2sas reads each configuration from an R variable of that name, so turn the
 * profile name into an R identifier.
 */
export function r2sasConfigName(profileName: string): string {
  const name = profileName.replace(/\W/g, "_");
  return /^[A-Za-z]/.test(name) && !R_RESERVED.has(name) ? name : `sas_${name}`;
}

/** SAS options as an R value, or undefined when there are none. */
function rOptions(options: string[] | undefined): string | undefined {
  const list = (options ?? []).filter((option) => option.trim());
  if (!list.length) {
    return undefined;
  }
  return list.length === 1
    ? rq(list[0])
    : `c(${list.map((option) => rq(option)).join(", ")})`;
}

type Entry = [key: string, value: string | undefined, comment?: string];

/** An R call with one argument per line; entries without a value are left out. */
function rCall(fn: string, entries: Entry[]): string[] {
  const used = entries.filter(([, value]) => value !== undefined);
  return [
    `${fn}(`,
    ...used.map(
      ([key, value, comment], i) =>
        `  ${key} = ${value}${i < used.length - 1 ? "," : ""}${comment ? `  # ${comment}` : ""}`,
    ),
    `)`,
  ];
}

/**
 * Whether r2sas can connect the way the profile does: SAS Viya, local SAS,
 * and SAS over SSH to UNIX or Linux.
 */
export function isR2sasSupported(profile: Profile): boolean {
  switch (profile.connectionType) {
    case REST:
    case STDIO:
      return true;
    case SSH:
      return !isWindowsSSHProfile(profile);
    default:
      return false;
  }
}

/**
 * The r2sas configuration (sascfg_personal.R) for a connection profile. It
 * never contains secrets: SAS Viya reads its token from the environment, a
 * token file or the Posit Workbench integration, when r2sas connects.
 *
 * r2sas reaches SAS over stdio (local, or over SSH to SAS on UNIX or Linux)
 * and SAS Viya. For the other connection types the file says so.
 */
export function profileToR2sasConfig(name: string, profile: Profile): string {
  const cfg = r2sasConfigName(name);
  const header = (kind: string) => [
    `# r2sas configuration for profile ${rq(name)} (${kind})`,
    `# https://github.com/sol-eng/r2sas`,
    `sas_config_names <- ${rq(cfg)}`,
    ``,
  ];
  const unsupported = (why: string) =>
    [
      `# r2sas configuration for profile ${rq(name)}`,
      `# r2sas cannot use this connection: ${why}`,
      `# r2sas reaches SAS over stdio (local, or over SSH to SAS on UNIX or Linux)`,
      `# and SAS Viya (Compute REST API). Use a profile of one of those kinds.`,
    ].join("\n");

  switch (profile.connectionType) {
    case REST: {
      const call = rCall("sas_http", [
        ["url", rq(profile.endpoint)],
        ["context", rq(profile.context || DEFAULT_COMPUTE_CONTEXT)],
        [
          "authtoken",
          ".viya_token",
          "a function: called only when r2sas connects",
        ],
      ]);
      call[0] = `${cfg} <- ${call[0]}`;
      const lines = [
        ...header("SAS Viya, Compute REST API"),
        `# The token is looked up when r2sas connects, from the first of these that`,
        `# has one, so nothing secret is kept in this file:`,
        `# 1. the ${SASPY_TOKEN_ENV} or VIYA_TOKEN environment variable`,
        `# 2. in Posit Workbench, the SAS Viya (managed) integration or an OAuth`,
        `#    integration, which r2sas finds itself`,
        `# 3. the file that the command "SAS: Save Viya Token for saspy" writes`,
        `#    from the extension's own sign-in`,
        `.viya_token <- function() {`,
        `  token <- Sys.getenv(${rq(SASPY_TOKEN_ENV)}, Sys.getenv("VIYA_TOKEN", ""))`,
        `  if (nzchar(token)) {`,
        `    return(token)`,
        `  }`,
        `  if (nzchar(Sys.getenv("SAS_VIYA_TOKEN_FILE"))) {`,
        `    return(NULL)`,
        `  }`,
        `  saved <- file.path(path.expand("~"), ".positron-sas", "viya-token.json")`,
        `  if (!file.exists(saved)) {`,
        `    return(NULL)`,
        `  }`,
        `  saved <- tryCatch(jsonlite::fromJSON(saved), error = function(e) NULL)`,
        `  same_server <- identical(sub("/+$", "", saved$endpoint), ${rq(profile.endpoint.replace(/\/+$/, ""))})`,
        `  fresh <- is.null(saved$expires_at) || saved$expires_at > as.numeric(Sys.time()) + 30`,
        `  if (same_server && fresh && is.character(saved$access_token) && nzchar(saved$access_token)) saved$access_token else NULL`,
        `}`,
        ``,
        ...call,
      ];
      return lines.join("\n");
    }
    case SSH: {
      if (isWindowsSSHProfile(profile)) {
        return unsupported("SAS on Windows over SSH");
      }
      // A profile without saspath: callers pass the path found on the server
      // (withDetectedSasPath). Only when the server can't be reached or has
      // no SAS is it left to the user.
      const call = rCall("sas_stdio", [
        [
          "saspath",
          rq(profile.saspath || "sas"),
          profile.saspath ? undefined : "the path of SAS on the server",
        ],
        ["host", rq(profile.host)],
        ["luser", profile.username ? rq(profile.username) : undefined],
        ["port", profile.port ? String(profile.port) : undefined],
        ["options", rOptions(profile.sasOptions)],
      ]);
      call[0] = `${cfg} <- ${call[0]}`;
      return [...header("SAS over SSH"), ...call].join("\n");
    }
    case STDIO: {
      const call = rCall("sas_stdio", [
        ["saspath", rq(profile.saspath)],
        ["options", rOptions(profile.sasOptions)],
      ]);
      call[0] = `${cfg} <- ${call[0]}`;
      return [...header("local SAS, standard I/O"), ...call].join("\n");
    }
    case IOM:
      return unsupported("SAS 9.4 over IOM");
    case COM:
      return unsupported("SAS on Windows through COM");
    default:
      return `# Unknown connection type for profile ${rq(name)}`;
  }
}
