# Copyright © 2026, Posit Software, PBC. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

# A background job of the SAS Extension for Positron, for COM, IOM and SSH
# to Windows profiles. The end of run.ps1 in the job folder, after itc.ps1;
# started detached, with $global:jobDir set, so it outlives Positron and the
# SSH connection.
#
# It holds a SAS Integration Technologies session while SAS runs
# program.sas, and writes what the folder needs (see the extension's
# backgroundJobs/process/model.ts): pid, started, job.log, job.lst,
# results.html, exitcode, ended, and error.txt when it fails. A
# stop-requested file cancels the run. job-config.json says how to reach
# SAS; the IOM password is in the file "secret", deleted once read.

$ErrorActionPreference = "Stop"
$jobDir = $global:jobDir
$utf8 = New-Object System.Text.UTF8Encoding $false
$endMarker = "--positron-sas-job-end--"
# How long a cancelled run may take to stop before the runner gives up.
$cancelGraceSeconds = 30

function JobPath([string]$name) { return Join-Path $jobDir $name }
function UnixNow { return [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
function WriteJobFile([string]$name, [string]$text) {
  [System.IO.File]::WriteAllText((JobPath $name), $text, $utf8)
}

WriteJobFile "pid" "$PID"
WriteJobFile "started" "$(UnixNow)"

$log = $null
$lst = $null
$runner = $null
$exitCode = 2
try {
  if ($global:loadError) {
    throw $global:loadError
  }
  $config = [System.IO.File]::ReadAllText((JobPath "job-config.json"), $utf8) | ConvertFrom-Json
  $password = ""
  if (Test-Path -LiteralPath (JobPath "secret")) {
    $password = [System.IO.File]::ReadAllText((JobPath "secret"), $utf8)
    Remove-Item -LiteralPath (JobPath "secret") -Force
  }

  $log = New-Object System.IO.StreamWriter((JobPath "job.log"), $false, $utf8)
  $lst = New-Object System.IO.StreamWriter((JobPath "job.lst"), $false, $utf8)

  $runner = New-Object -TypeName SASRunner
  $runner.Setup($config.host, $config.username, $password, [int]$config.port,
    [int]$config.protocol, $config.serverName, $config.displayLang)
  $password = ""
  if ($config.sasOptions -and $config.sasOptions.Count -gt 0) {
    $runner.SetOptions([array]$config.sasOptions)
  }
  $workDir = $runner.GetWorkDir()

  $code = [System.IO.File]::ReadAllText((JobPath "program.sas"), $utf8)
  $language = $runner.objSAS.LanguageService
  $language.Reset()
  $language.Async = $true
  $language.Submit("$code`n%put $endMarker &syscc;`n")

  $syscc = $null
  $stopAt = $null
  $chunk = 1000
  while ($true) {
    if (-not $stopAt -and (Test-Path -LiteralPath (JobPath "stop-requested"))) {
      $language.Cancel()
      $stopAt = Get-Date
    }
    [ref]$carriageControls = [int[]]::new($chunk)
    [ref]$lineTypes = [int[]]::new($chunk)
    [ref]$logLines = [string[]]::new($chunk)
    $language.FlushLogLines($chunk, $carriageControls, $lineTypes, $logLines)
    foreach ($line in $logLines.Value) {
      if ($line -match "^$endMarker (\d+)\s*$") {
        $syscc = [int]$Matches[1]
      } else {
        $log.WriteLine($line)
      }
    }
    $log.Flush()
    $list = $language.FlushList(32768)
    if ($list) {
      $lst.Write($list)
      $lst.Flush()
    }
    if ($null -ne $syscc) {
      break
    }
    if ($stopAt -and ((Get-Date) - $stopAt).TotalSeconds -gt $cancelGraceSeconds) {
      break
    }
    if ($logLines.Value.Length -eq 0 -and -not $list) {
      Start-Sleep -Milliseconds 500
    }
  }
  do {
    $list = $language.FlushList(32768)
    if ($list) { $lst.Write($list) }
  } while ($list)

  # ODS HTML5 wrote results.html to WORK, on the SAS server.
  if ($null -ne $syscc) {
    $separator = if ($workDir.Contains("/")) { "/" } else { "\" }
    try {
      $runner.FetchResultsFile("$workDir$separator" + "results.html", (JobPath "results.html")) | Out-Null
    } catch {
      Remove-Item -LiteralPath (JobPath "results.html") -Force -ErrorAction SilentlyContinue
    }
    # As SAS in batch mode: 0 without warnings, 1 with warnings, 2 errors.
    $exitCode = if ($syscc -eq 0) { 0 } elseif ($syscc -le 4) { 1 } else { 2 }
  }
} catch {
  WriteJobFile "error.txt" ("$($_.Exception.Message)" -replace "</?ITCError>", "")
} finally {
  if ($log) { $log.Close() }
  if ($lst) { $lst.Close() }
  if ($runner) {
    try { $runner.Close() } catch { }
  }
  WriteJobFile "exitcode" "$exitCode"
  WriteJobFile "ended" "$(UnixNow)"
}
