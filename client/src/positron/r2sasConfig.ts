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
import {
  CONNECT_COMPUTE_CONTEXT,
  SASPY_CONNECT_CONTEXT_ENV,
  SASPY_CONNECT_INTEGRATION_ENV,
  SASPY_CONNECT_USER_TOKEN_VAR,
  SASPY_TOKEN_ENV,
  rq,
} from "./saspyConfig";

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
 * The R code that finds the SAS Viya token and the compute context when
 * r2sas connects. It follows the saspy configuration (saspyConfig.ts), so
 * the same profile works in the same places: on a workstation, in Posit
 * Workbench and on Posit Connect. Where r2sas finds the token itself, this
 * returns NULL and lets it.
 */
function viyaTokenCode(
  endpoint: string,
  context: string | undefined,
): string[] {
  const server = endpoint.replace(/\/+$/, "");
  const code = String.raw`# Do not put tokens, passwords or client secrets in this file. The token comes
# from the first of these that has one, when r2sas connects:
# 1. the ${SASPY_TOKEN_ENV} or VIYA_TOKEN environment variable
# 2. on Posit Connect, the SAS Viya OAuth integration added to the content (in
#    Connect: Access > Integrations): a Viewer integration with the viewer's
#    session token, or a Service Account integration with the content's
# 3. in Posit Workbench, the SAS Viya (managed) integration or an OAuth
#    integration, which r2sas finds itself (this returns NULL)
# 4. the file that the command "SAS: Export Viya Token for saspy/r2sas" writes from the
#    extension's own sign-in
.viya_context <- function() {
  # A token without a user (client credentials, such as a Posit Connect "Service
  # Account" integration) runs only in a context with a service account (runServerAs).
  if (.viya_is_client_token(.viya_token())) {
    Sys.getenv(${rq(SASPY_CONNECT_CONTEXT_ENV)}, ${rq(CONNECT_COMPUTE_CONTEXT)})
  } else {
    ${rq(context || DEFAULT_COMPUTE_CONTEXT)}
  }
}

.viya_is_client_token <- function(token) {
  # SAS Logon puts user_name into the tokens of users only.
  if (is.null(token)) {
    return(FALSE)
  }
  tryCatch({
    payload <- strsplit(token, ".", fixed = TRUE)[[1]][[2]]
    payload <- chartr("-_", "+/", payload)
    payload <- paste0(payload, strrep("=", (4 - nchar(payload) %% 4) %% 4))
    claims <- jsonlite::fromJSON(rawToChar(jsonlite::base64_dec(payload)))
    !("user_name" %in% names(claims))
  }, error = function(e) FALSE)
}

.viya_shiny_viewer_token <- function() {
  # In a Shiny app, the viewer's Connect session token from the request of the
  # Shiny session that is connecting to SAS. Only if shiny is already loaded;
  # never loads it.
  if (!isNamespaceLoaded("shiny")) {
    return("")
  }
  session <- shiny::getDefaultReactiveDomain()
  token <- if (!is.null(session)) session$request$HTTP_POSIT_CONNECT_USER_SESSION_TOKEN
  if (is.character(token) && length(token) == 1L && nzchar(token)) token else ""
}

.viya_connect_token <- function() {
  # Exchange a session token for the SAS Viya token of the content's OAuth integration:
  # - Viewer integration (interactive content): the viewer's session token. Shiny
  #   apps need no code for it: it is read from the Shiny session that connects.
  #   Other apps set ${SASPY_CONNECT_USER_TOKEN_VAR} in the environment.
  # - Service Account integration: the content session token from Connect
  viewer <- Sys.getenv(${rq(SASPY_CONNECT_USER_TOKEN_VAR)}, "")
  content <- ""
  token_file <- Sys.getenv("CONNECT_CONTENT_SESSION_TOKEN_FILE", "")
  if (nzchar(token_file) && file.exists(token_file)) {
    content <- trimws(paste(readLines(token_file, warn = FALSE), collapse = ""))
  }
  if (!nzchar(content)) {
    content <- Sys.getenv("CONNECT_CONTENT_SESSION_TOKEN", "")
  }
  if (!nzchar(viewer) && !nzchar(content)) {
    return(NULL)
  }
  if (!nzchar(viewer)) {
    viewer <- .viya_shiny_viewer_token()
  }
  server <- Sys.getenv("CONNECT_SERVER", "")
  if (!nzchar(server)) {
    stop("Running on Posit Connect, but CONNECT_SERVER is not set", call. = FALSE)
  }
  body <- list(
    grant_type = "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token_type = paste0("urn:posit:connect:", if (nzchar(viewer)) "user" else "content", "-session-token"),
    subject_token = if (nzchar(viewer)) viewer else content,
    requested_token_type = "urn:ietf:params:oauth:token-type:access_token"
  )
  integration <- Sys.getenv(${rq(SASPY_CONNECT_INTEGRATION_ENV)}, "")
  if (nzchar(integration)) {
    body$audience <- integration
  }
  request <- httr2::request(paste0(sub("/+$", "", server), "/__api__/v1/oauth/integrations/credentials"))
  request <- httr2::req_headers(request, Accept = "application/json")
  api_key <- Sys.getenv("CONNECT_API_KEY", "")
  if (nzchar(api_key)) {
    request <- httr2::req_headers(request, Authorization = paste("Key", api_key))
  }
  request <- do.call(httr2::req_body_form, c(list(request), body))
  request <- httr2::req_timeout(request, 30)
  request <- httr2::req_error(request, is_error = function(response) FALSE)
  response <- httr2::req_perform(request)
  if (httr2::resp_status(response) >= 400) {
    detail <- substr(httr2::resp_body_string(response), 1, 300)
    hint <- if (nzchar(viewer)) {
      paste("In Connect, add the SAS Viya \"Viewer\" OAuth integration to this content",
            "(Access > Integrations), and sign in to SAS Viya when asked.")
    } else if (grepl("subject_token_type", detail, fixed = TRUE)) {
      paste("This content has a Viewer integration, which needs the viewer's session token.",
            "Shiny apps pass it on when they connect to SAS from a reactive context, such as",
            "observeEvent(); other apps set ${SASPY_CONNECT_USER_TOKEN_VAR} (see .viya_connect_token",
            "in sascfg_personal.R). For one shared identity, add a \"Service Account\" integration instead.")
    } else {
      paste("In Connect, add a SAS Viya OAuth integration to this content",
            "(Access > Integrations): \"Service Account\" for rendered content.")
    }
    stop(sprintf("Posit Connect could not provide a SAS Viya token (HTTP %d: %s). %s",
                 httr2::resp_status(response), detail, hint), call. = FALSE)
  }
  httr2::resp_body_json(response)$access_token
}

.viya_find_token <- function() {
  token <- Sys.getenv(${rq(SASPY_TOKEN_ENV)}, Sys.getenv("VIYA_TOKEN", ""))
  if (nzchar(token)) {
    return(token)
  }
  token <- .viya_connect_token()
  if (!is.null(token)) {
    return(token)
  }
  if (nzchar(Sys.getenv("SAS_VIYA_TOKEN_FILE"))) {
    return(NULL)
  }
  saved <- file.path(path.expand("~"), ".positron-sas", "viya-token.json")
  if (!file.exists(saved)) {
    return(NULL)
  }
  saved <- tryCatch(jsonlite::fromJSON(saved), error = function(e) NULL)
  same_server <- identical(sub("/+$", "", saved$endpoint), ${rq(server)})
  fresh <- is.null(saved$expires_at) || saved$expires_at > as.numeric(Sys.time()) + 30
  if (same_server && fresh && is.character(saved$access_token) && nzchar(saved$access_token)) saved$access_token else NULL
}

# The token and the context are both looked up when r2sas connects: remember the
# token for a moment, so that a Connect token is exchanged only once.
.viya_memo <- new.env()
.viya_token <- function() {
  now <- as.numeric(Sys.time())
  if (is.null(.viya_memo$time) || now - .viya_memo$time > 30) {
    .viya_memo$token <- .viya_find_token()
    .viya_memo$time <- now
  }
  .viya_memo$token
}`;
  return code.split("\n");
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
        ["context", ".viya_context", "a function: called when r2sas connects"],
        ["authtoken", ".viya_token", "a function: called when r2sas connects"],
      ]);
      call[0] = `${cfg} <- ${call[0]}`;
      return [
        ...header("SAS Viya, Compute REST API"),
        ...viyaTokenCode(profile.endpoint, profile.context),
        ``,
        ...call,
      ].join("\n");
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
