// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import fs from "fs";
import path from "path";

type ScriptProperties = {
  interopLibraryFolderPath?: string;
  /** PowerShell runs on another machine, without the script's folder. */
  remote?: boolean;
};

const readScriptFile = (name: string): string =>
  fs.readFileSync(path.join(__dirname, name)).toString();

// itc.ps1 reads env.json from the current folder.
const ENV_JSON_LINE =
  '$global:env = (Get-Content -Path "$PWD\\\\env.json" -Raw) | ConvertFrom-Json';

export const getScript = ({
  interopLibraryFolderPath = "",
  remote = false,
}: ScriptProperties) => {
  if (!remote) {
    return `
Set-Location -Path "${__dirname}"
$global:interopLibraryFolderPath="${interopLibraryFolderPath}"

${readScriptFile("itc.ps1")}
`;
  }
  // On a remote machine, env.json is inlined, and itc.ps1 is followed by
  // the remote runner, which sends files over stdout.
  const itc = readScriptFile("itc.ps1");
  if (!itc.includes(ENV_JSON_LINE)) {
    throw new Error("itc.ps1 no longer loads env.json as expected");
  }
  return `
$global:interopLibraryFolderPath="${interopLibraryFolderPath}"
$global:env = @'
${readScriptFile("env.json")}
'@ | ConvertFrom-Json

${itc.replace(ENV_JSON_LINE, "")}

${readScriptFile("itcRemote.ps1")}
`;
};

/** The job folder's files that run a background job, by name. */
export type JobRunnerFiles = Record<string, string>;

/**
 * The files of a background job's runner (itcJob.ps1), written to the job
 * folder and run from there, locally or on a server, with env.json inlined.
 *
 * itc.ps1 is split in two. A script is parsed whole before it runs, and the
 * SASRunner class names SAS types, so SASInterop.dll must be loaded (by the
 * first part) before the class is parsed. (The interactive session feeds
 * the script to PowerShell a statement at a time, which needs no split.)
 * The parts are run as script blocks, which the execution policy, unlike a
 * script file, doesn't apply to.
 */
export const getJobRunnerFiles = ({
  interopLibraryFolderPath = "",
}: ScriptProperties): JobRunnerFiles => {
  const itc = readScriptFile("itc.ps1");
  const classStart = itc.indexOf("class SASRunner");
  if (!itc.includes(ENV_JSON_LINE) || classStart === -1) {
    throw new Error("itc.ps1 no longer has the expected layout");
  }
  const usings = itc.match(/^using .*$/gm) ?? [];
  const run = (name: string) =>
    `. ([ScriptBlock]::Create([System.IO.File]::ReadAllText((Join-Path $global:jobDir "${name}"))))`;
  return {
    "itc-setup.ps1": itc.slice(0, classStart).replace(ENV_JSON_LINE, ""),
    "itc-runner.ps1": [...usings, itc.slice(classStart)].join("\n"),
    "run.ps1": `
$global:interopLibraryFolderPath="${interopLibraryFolderPath}"
$global:env = @'
${readScriptFile("env.json")}
'@ | ConvertFrom-Json
$global:loadError = $null
try {
  ${run("itc-setup.ps1")}
  ${run("itc-runner.ps1")}
} catch {
  $global:loadError = "Could not load SAS Integration Technologies: $($_.Exception.Message)"
}

${readScriptFile("itcJob.ps1")}
`,
  };
};
