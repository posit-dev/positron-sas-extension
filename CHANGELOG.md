# Changelog

## Unreleased

### Features

- In Positron, the Data Explorer calculates the column summaries of a large table from a sample, so they appear quickly. For a table with more than `SAS.dataExplorer.profileSampleThreshold` rows (default 1,000,000), the missing-value counts, statistics, histograms and frequency tables come from about `SAS.dataExplorer.profileSampleRows` rows (default 100,000), and a notification says so and offers **Use all rows**. The grid, sorting, filtering and row counts still use the whole table. A data set is sampled by reading every k-th row from a random start, without a scan; a view, or a data set that doesn't allow that, is read once, keeping rows at random. The sample is a hidden `_SASDVP` table in `WORK`, deleted when the Data Explorer closes. Set the threshold to 0 to turn sampling off ([#184](https://github.com/posit-dev/positron-sas-extension/issues/184))

### Improvements

- In Positron, opening a `.sas7bdat` or `.xpt` file from the Explorer left a tab beside the Data Explorer that said "Opened in Data Explorer" and asked you to close it. The tab is still there while the file loads, but now closes by itself once the Data Explorer shows its first rows. If the data can't be shown, the tab stays ([#175](https://github.com/posit-dev/positron-sas-extension/issues/175))
- In the Positron **Variables** pane, the macro variables SAS sets itself were listed with your own. The ones PROC SQL leaves behind (`SQLOBS`, `SQLRC`, `SQLXOBS` and the like), the ones a CAS session creates (`_CASNAME_`, `_SESSREF_`, `_IOCASUUID_`, `CASSTMTERR`), `SYS_COMPUTE_SESSION_ID` and `_SASPROGRAMFILE` are now grouped under **Automatic macro variables** with the AUTOMATIC ones, so your own macro variables stand out. Variables are recognized by name, so one of yours such as `SQLQUERY` stays in the list ([#176](https://github.com/posit-dev/positron-sas-extension/issues/176))

### Bug Fixes

- In Positron's Data Explorer, scrolling the summary panel or expanding and collapsing columns while the histograms were still loading could end with "Some summaries unavailable". Each such action makes Positron abandon the profile request it was waiting for and send a new one, but SAS still ran the jobs of every abandoned request first, so after a few of them the current request outlasted Positron's 10 second limit and Positron stopped loading summaries. The extension now drops the queued jobs of an abandoned request, and those of a Data Explorer that is closed. A job SAS has already started still runs to the end ([#191](https://github.com/posit-dev/positron-sas-extension/issues/191))
- With the Quarto extension 1.140.0 or later, `{sas}` chunks in Quarto documents showed two **Run Cell** lenses, and two **Run Above** and **Run Next Cell** lenses: Quarto's own, since that release runs `{sas}` cells itself ([quarto-dev/quarto#1237](https://github.com/quarto-dev/quarto/pull/1237)), and the extension's. The extension now adds its lenses only for earlier Quarto versions, and not while Quarto's inline output is on, since Positron then runs the chunks itself. The **SAS: Run Quarto SAS Cell** commands and the `SAS.inQuartoSasCell` context key stay, so keybindings that use them keep working ([#157](https://github.com/posit-dev/positron-sas-extension/issues/157))
- In Positron, the chunk-option lines of a `{sas}` chunk in a Quarto document, such as `*| label: sas;`, were coloured all over as a SAS comment, unlike the `#|` lines of `{r}` and `{python}` chunks. To SAS each one is a comment statement, and the extension's colouring overrode Quarto's. The leading `*|` lines of a chunk are now coloured like `#|` lines: `*|` and `;` as a comment, the option as YAML. `*|` lines after the first SAS statement, and in `.sas` files and SAS notebooks, are comments as before ([#212](https://github.com/posit-dev/positron-sas-extension/issues/212))

## 1.4.0 - 2026-12-02

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- SAS 9.4 (remote - SSH) profiles need only `host`. `username` defaults to your user name on the machine where Positron runs, as with the `ssh` command, and `port` to 22; before, a profile without them failed with "Missing username in active profile" or "Missing port in active profile". On UNIX and Linux servers, `saspath` is optional too: the extension finds SAS on the server in the places the automatic `local` profile looks on this machine (SAS Analytics Pro, then the common SAS 9.4 install folders), then on the server's `PATH`, including a login shell's. The console banner shows the path it found, the profile's background jobs and persistent sessions use it, and **SAS: Export saspy Configuration** writes it. If SAS isn't found, the session doesn't start and the message lists where the extension looked. For SAS on Windows over SSH, set `"platform": "windows"` instead of a `saspath`. Without `privateKeyFilePath`, sign-in tries the keys in the SSH agent, then the key files `ssh` uses by default (`~/.ssh/id_ed25519`, `~/.ssh/id_ecdsa`, `~/.ssh/id_rsa`), then a password; before, it went from the agent straight to the password. An `SSH_AUTH_SOCK` whose socket is gone no longer makes sign-in fail. With `privateKeyFilePath`, only that key is used, as before. Before a password prompt, the console says which keys were tried: that there was no key, which key files were skipped and why, and which keys the server didn't accept. The documentation shows how to create an SSH key without a passphrase and add it to the server, with `ssh-copy-id` or, with a home directory shared with the server, through `authorized_keys` ([#208](https://github.com/posit-dev/positron-sas-extension/issues/208))
- SAS 9.4 (remote - SSH) profiles for UNIX and Linux servers can keep their SAS session when the SSH connection drops: set `"persistent": true`. SAS then runs on the server detached from the connection, reading its input from a named pipe and writing its log to a file in `~/.positron-sas/sessions/<id>/`. When the connection drops, the console says so and reconnects for about 11 minutes, and the log goes on from where it stopped. Code that was running keeps running, and code run meanwhile is sent once connected. A dropped connection is now noticed within about a minute, instead of 15. After the Positron window reloads, the console reattaches to its SAS session; if SAS is still running code from before, new code waits for it. After Positron is closed, SAS keeps running until the idle timeout. **SAS: Attach to SAS Session...** lists a profile's SAS sessions on the server, to attach a new console to one, end it, or remove one that has ended. Restarting or ending the console ends the SAS session; one with no client for `persistentIdleTimeout` minutes (default 480) ends by itself
- Background jobs now work with SAS 9.4 and local SAS: **Submit as Background Job** and the **Background Jobs** view are there for local SAS (`stdio`, on macOS and Linux), SSH to UNIX, Linux and Windows (`ssh`), and COM and IOM (`com`, `iom`, on Windows). Each job runs in a SAS session of its own on the machine where the profile's SAS runs: SAS in batch mode on UNIX and Linux, and a PowerShell process that holds a SAS Integration Technologies session on Windows. The job keeps running when Positron or the SSH connection closes. Its folder, `.positron-sas/jobs/<job id>` in the home folder, holds the code, the log, the listing and the ODS HTML5 report, so **Open Results** shows the HTML report. The SAS exit code sets the state (warnings make **Completed with warnings**, errors **Failed**), **Cancel** stops SAS, and jobs older than `SAS.backgroundJobs.keepResultsFor` are deleted. SAS jobs and schedules still need SAS Viya. Jobs on Windows haven't been tested against SAS 9.4 yet; the SSH-to-Windows probe script now checks that a job's process can outlive the SSH login

### Bug Fixes

- A SAS 9.4 (remote - SSH) session that connected again, such as a persistent session reconnecting, could skip the SSH key and ask for a password, though the key had worked the first time. The extension kept the list of sign-in methods left over from the earlier connection. An SSH agent that fails, for example a socket left behind by an ended login, no longer ends the sign-in either: the extension notes it in the console and goes on with the key files and the password. Sign-in methods the extension has no prompt for, such as `gssapi-with-mic`, were answered twice, which could skip the next method
- The **Clinical Workspace** view showed nothing below its top-level folders on SAS Clinical Acceleration servers whose repository service is 1.23, such as SAS Viya stable 2026.11, which ships it with the 1.24 web app. Creating a folder below the top level failed too. The extension put workspace paths into the URL (`items/<path>`), a form the 1.23 service doesn't know, and the server answered with a 404 "No static resource". The extension now falls back to the `path` query parameter (`items?path=<path>`) on that error and keeps using it for the server. This covers listing folders, reading file details, saving, creating folders, renaming and uploading
- In Positron, a SAS 9.4 (remote - SSH) console to a UNIX or Linux server stayed busy forever when the SSH connection closed while code was running, for example after a network outage, and later runs never finished either. SAS ends with the connection, but the extension never told the console. The run now fails with "The connection to the SAS server closed, and SAS ended with it", as do later runs, so you can restart the session. A SAS 9.4 (local - stdio) console had the same problem when the SAS process ended during a run, and now reports "The SAS process ended"

## 1.3.1 - 2026-11-27

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- Posit Workbench: SAS programs can run as Workbench Jobs. **Run Script in a Workbench Job** on a `.sas` file (in the editor's run menu or the **Explorer**) runs the program on SAS Viya with `sasjob`, and the **Workbench Jobs** view shows its SAS log while it runs. The program keeps running when Positron is closed, and can be stopped from the view. The job dialog starts with the arguments from the active SAS Viya profile (`--viya-url`, and `--context`, `--integration`, `--sas-option` and `--autoexec-line` when the profile sets them), and the job signs in with the same Workbench OAuth integration as the console. This needs a Posit Workbench extension that lets other extensions add script types, and `sasjob` where jobs run (**SAS: Workbench Jobs: Sasjob Path** sets its location)
- **SAS: Export saspy Configuration** for SAS Viya profiles now works in rendered content on Posit Connect. On Connect, the configuration gets the SAS Viya token from the content's "Service Account" OAuth integration. It exchanges the content session token with Connect through Python's standard library, so the content needs no extra package. Such a token has no user, and SAS Viya only runs it in a compute context with a service account, so the configuration uses the context `Posit Connect compute context` for tokens without a user (`SAS_VIYA_CONNECT_CONTEXT` names another one). This applies to a token from any source, such as `SAS_VIYA_TOKEN` set from `connectapi::get_oauth_content_credentials()`. Without an integration, connecting fails with a message that says so; before, saspy asked for a user ID, which a Quarto render on Connect reports as `EOFError: EOF when reading a line`. The documentation describes the SAS Viya setup that a Service Account integration needs
- **SAS: Export saspy Configuration** for SAS Viya profiles finds the Posit Workbench OAuth integration without an integration ID: it uses the one integration whose token URL is the server's SAS Logon token URL, as the extension does for its own sign-in. `SAS_VIYA_INTEGRATION_ID` is now needed only when several integrations have that token URL
- The exported saspy configuration also supports Posit Connect "Viewer" OAuth integrations, for interactive content such as Shiny apps, where SAS runs as each viewer. Shiny apps need no code for it: when saspy connects from a reactive context, the configuration reads the viewer's session token from the Shiny session, in R through reticulate and in Shiny for Python from `get_current_session()`, and exchanges it with Connect, without connectapi or posit-sdk. Other apps pass the token on as `CONNECT_USER_SESSION_TOKEN` on the Python main module. If the content has a Viewer integration but the app passes no viewer token, the error says so, instead of asking for a Service Account integration

### Bug Fixes

- **SAS Server** for SAS 9.4 (remote - IOM) and SAS 9.4 (local) profiles failed with `Cannot read properties of undefined (reading 'parentFolderUri')` and showed nothing when the start folder was empty, such as a new home folder with the default `fileNavigationRoot` (`USER`) or an empty `CUSTOM` folder. The extension took the folder's path from its first file. It now gets the path from SAS, so an empty start folder is shown and files can be created in it or uploaded to it ([#196](https://github.com/posit-dev/positron-sas-extension/issues/196))
- The saspy configuration that **SAS: Export saspy Configuration** writes never got a token from the Posit Workbench OAuth integration, even with `SAS_VIYA_INTEGRATION_ID` set. It called `Client().oauth.get_credentials()` on a temporary posit-sdk client, which fails with `ReferenceError: weakly-referenced object no longer exists` because posit-sdk's resources hold only a weak reference to their client (posit-sdk 0.17.0), and the error was swallowed. saspy then asked for a user ID. The configuration now keeps the client in a variable. The Python examples in the documentation had the same problem
- The extension now calls itself the SAS Extension for Positron in the **SAS Content** and **SAS Server** views (the sign-in message and the message for connections without SAS content navigation, in all languages), in the documentation, and in the application name that SAS 9.4 IOM and local connections report to SAS. These places still said "SAS Extension for Visual Studio Code"

## 1.3.0 - 2026-11-25

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- SAS 9.4 on Windows over SSH: an `ssh` profile can now connect to a SAS server that runs on Windows, from Positron on Linux or macOS. SAS on Windows can't be driven through stdin and stdout as on UNIX (it has no `-stdio` or interactive line mode), so the SSH connection used to fail there. Now the extension runs the PowerShell bridge of the SAS 9.4 local (COM) connection on the server, over SSH. It starts SAS through SAS Integration Technologies, which comes with SAS on Windows, and the SAS session keeps its WORK tables and macro variables between runs. The log, results, interrupting a run and the **Libraries** and **Server Files** views work as with a COM connection. A `saspath` such as `D:\SAS\sas.exe` is detected as Windows; `"platform": "windows"` says so explicitly, and then `saspath` isn't needed. Starting SAS through COM over SSH needs a DCOM launch permission that Windows only gives desktop logins by default; the documentation shows how an administrator grants it. Without it, `"windowsProtocol": "iom"` connects to the server's SAS object spawner instead. A probe script checks a server and reports which of the two works. SAS options that only work when SAS starts, such as `-nosplash`, are ignored with a warning in the log. **Export Profile for saspy** writes these profiles as saspy IOM configurations, since saspy's SSH access method only reaches SAS on Linux

## 1.2.2 - 2026-11-23

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- Positron: coding agents outside Positron, such as Claude Code, can run SAS code in the SAS console through Positron's MCP server ([#156](https://github.com/posit-dev/positron-sas-extension/issues/156)). The MCP server's session tools only reach Python and R sessions, so agents didn't see the SAS console and started their own SAS session with saspy. New agent commands fill that gap. `SAS.agent.runCode` runs code in the console as if you had typed it, with your WORK tables and macro variables, and gives the agent the log and the text copy of the report. `SAS.agent.listSessions` lists the SAS consoles and connection profiles, and `SAS.agent.startConsole` starts a console after the agent asks you, which may include signing in to SAS Viya. Turn on `ai.mcp.enabled` and run **Positron MCP: Add to Coding Agent**. Needs Positron 2026.11 or later
- Positron: the **Variables** pane groups the GLOBAL macro variables a SAS session already had when it started, such as `&POSIT_USER` and the ones an autoexec sets, under **Startup macro variables**, as it groups the AUTOMATIC ones. The variables your code sets, such as `%let x=1;`, are listed on their own at the top. A startup variable your code gives a new value moves out of the group. **Delete all objects** keeps the startup variables
- Positron: Quarto reports that Posit Assistant writes with `{sas}` chunks now highlight the SAS code when rendered ([#174](https://github.com/posit-dev/positron-sas-extension/issues/174)). sasquatch labels the code of `{sas}` chunks as plain text, so the report's `setup` chunk now has a few lines that label it as SAS. Highlighting needs Quarto 1.12 or later, or a SAS syntax definition with Quarto 1.11 and earlier. The documentation shows how to add the same lines to your own documents
- SAS 9.4 stdio and SSH connections work with any session encoding, not only UTF-8 ([#182](https://github.com/posit-dev/positron-sas-extension/issues/182)). When SAS starts, the extension asks it for its encoding (`&SYSENCODING`) and from then on reads the log and the results and writes your code in that encoding. Sites whose data is in WLATIN1 or LATIN1 can use their own `sas` script or `bin/sas_en` instead of `bin/sas_u8`, or set `-encoding` in `sasOptions`, and avoid CEDA and transcoding problems. A character the session encoding doesn't have is sent as `?`, with a warning in the log. The automatic `local` profile now prefers the SAS 9.4 `sas` script, which starts the encoding the site configured, over `bin/sas_u8`. Non-ASCII text split across two chunks of SAS output is no longer garbled, in UTF-8 sessions too. Setup also waits until SAS has reported its WORK folder, so the first run's results always show

### Bug Fixes

- Positron: the Data Explorer opens SAS datasets faster, whether from the **Variables**, **Connections** or **Data Connections** pane ([#177](https://github.com/posit-dev/positron-sas-extension/issues/177)). Opening a dataset took four SAS jobs before the first rows appeared; it now takes one. Its column lookup no longer reads the metadata of every assigned library. The grid keeps the rows it has read in blocks of 50, so scrolling back needs no new query. After a sort or filter, the query that reads the first rows also saves the sorted and filtered rows in a hidden WORK table, so the first rows show as soon as before and scrolling doesn't sort the dataset again for every page. The summary panel's statistics take two queries instead of six and wait until the rows the grid needs have been read. On SAS Viya, each hidden query also makes one request fewer, as it no longer asks for ODS results. With SAS 9 IOM and COM connections, a hidden query no longer takes at least 2 seconds, because the extension now polls the log sooner after a run starts
- Positron 2026.11: the **Variables** pane stayed empty for SAS, and its reload button spun forever. When a session starts, Positron 2026.11 closes the session's `positron.connection` clients, and the extension answered its request for them with all of its clients, so the **Variables** pane's was closed too. The extension now returns only the clients of the type asked for. Positron 2026.12 doesn't close these clients, so it wasn't affected

## 1.2.1 - 2026-11-20

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- Positron: the **Variables** pane shows the SAS session's macro variables and WORK datasets, like the macro variable viewer in SAS Enterprise Guide ([#158](https://github.com/posit-dev/positron-sas-extension/issues/158)). GLOBAL macro variables are listed with their values. The AUTOMATIC ones, such as `&SYSERR` and `&SYSLAST`, are grouped under **Automatic macro variables**. WORK datasets and views are listed with their observations, variables and label; they expand to their columns and open in the Data Explorer. The pane updates after each console run and highlights what changed. Copying a macro variable gives a `%let` statement. Posit Assistant sees the same list, as it does for R and Python variables. On SAS Viya the extension reads the session through the Compute API without running SAS code, so `&SYSERR` keeps the value your code left. On other connections, a short hidden query runs after each run. The new `SAS.variablesPane.enabled` setting turns the pane off for SAS
- Positron: **SAS: Evaluate Macro Expression...** evaluates anything that can follow `%let name=` in the SAS console and shows the result with any warnings or errors from the log, like the macro expression quick view in SAS Enterprise Guide ([#158](https://github.com/posit-dev/positron-sas-extension/issues/158)). It is in the Command Palette and in the title bar of the **Variables** pane

### Bug Fixes

- Positron, local SAS (`stdio` profiles): the console no longer shows the code the extension adds around a submission, such as the `/* positron: user=... */` comment, or the code and output of its own queries, such as the one that fills the **Variables** pane. The SAS log of a run now also goes to the **SAS Log** channel and to the **Problems** pane, as with SSH. SAS writes its log to stderr in this mode, and the extension treated all of it as connection messages. A run also ended too early, at the echo of the extension's end-of-run marker instead of its output, and the marker that followed then ended the next run before it had produced its log. SAS now starts with `-linesize max`, so log lines aren't wrapped at about 78 columns, where the console couldn't recognize the wrapped pieces of its own code
- Positron, SSH profiles: the console no longer shows every submitted line twice, first as the terminal's echo of the code the extension sends (including its own code around the submission) and then in the SAS log. The extension now turns off the echo of the remote shell with `stty -echo`, and starts SAS with `-linesize max` as for local SAS, so the console can hide its own code. HTML results no longer depend on the echo either
- Positron: the automatic `local` connection profile now also finds SAS in SAS Viya-based installations that have only the UTF-8 launcher `/opt/sas/viya/home/SASFoundation/bin/sas_u8`, without the `sas` script in `/opt/sas/viya/home/SASFoundation`. Before, no profile was added there unless the launcher was listed in `SAS.localSasPaths`
- Positron: the automatic `local` connection profile is added again when there are no connection profiles at all. The extension adds it only once, so a deleted profile stays deleted, but a profile lost from `settings.json` (for example in Posit Workbench, which writes `settings.json` when a session starts) was never added again: on Posit Workbench the record that it was added outlives sessions and browsers. The new **SAS: Add Local SAS Profile** command adds the profile on request, and the **SAS Local Profile** output channel shows where the extension looked for SAS and why it added a profile or did not

## 1.2.0 - 2026-11-19

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- SAS Life Science Analytics Framework (LSAF) support, through the LSAF REST API 1.0. Set `SAS.lsaf.url` (or the `SAS_LSAF_URL` environment variable) to your LSAF server: when it answers like LSAF, an **LSAF** sidebar appears, with **Repository**, **Workspace**, and **Jobs** views; without it, nothing LSAF shows. **Sign In** asks for your LSAF user ID and password once and keeps only the password encrypted by LSAF, in Positron's secret storage, so expired LSAF sessions renew without asking. Browse the repository and open files, earlier versions, and datasets (in the Data Explorer); see a file's properties, versions, and signatures in the Viewer; compare versions; and download files or folders. Edit files in your workspace, create files and folders, upload files, check files out (keeping or replacing your workspace copy) and in (with a comment and the next major, minor, or a specific version), undo check-outs, copy repository files to the workspace, and add new files to the repository. **Run Job** runs a `.job` file, optionally with parameter values, and **Run on LSAF** runs a workspace `.sas` program as a job created next to it. The **Jobs** view follows these runs and opens their manifest, log, and listing. The documentation lists what the LSAF REST API can't do (such as delete, rename, list or cancel runs) and the workarounds. When LSAF is detected and there is no SAS connection profile, the **SAS** sidebar no longer shows a **Sign In** that can only ask for a profile. **Built from the API specification and a local stand-in for it; not yet tested with a live LSAF server**
- Positron: run `{sas}` chunks of a Quarto document in the SAS console, one at a time, as for `{r}` and `{python}` chunks. The Quarto extension only runs R, Python, Julia, and C# cells, so `{sas}` chunks had no **Run Cell** and the shortcuts did nothing there. Each `{sas}` chunk now shows **Run Cell**, **Run Next Cell**, and **Run Above**. Quarto's shortcuts still do nothing in a `{sas}` chunk; the documentation shows how to bind them to the new **SAS: Run Quarto SAS Cell** and **SAS: Run Selection or Quarto SAS Cell** commands. The console is a different SAS session from the one sasquatch uses to render the document
- Positron: the extension declares its SAS runtime in its manifest (the `languageRuntimes` contribution), as the R, Python, and ggsql extensions do. Positron, and a coming Quarto release ([quarto-dev/quarto#1237](https://github.com/quarto-dev/quarto/pull/1237)), use it to tell which Quarto cells can run, so `{sas}` cells are runnable before a connection profile exists. With it, Positron asks the extension for a recommended SAS runtime at startup; the recommendation, the active connection profile, starts only when you pick it, like the other profiles, so Positron doesn't connect or ask you to sign in when it starts or when you open a `.sas` file
- The extension is published on [Open VSX](https://open-vsx.org/extension/posit/positron-sas), so you can install and update it from the Extensions view in Positron: search for `Positron SAS`. Installing from the VSIX file of a GitHub release still works
- The extension's homepage on Open VSX and in the Extensions view now links to the [documentation site](https://posit-dev.github.io/positron-sas-extension/) instead of sas.com
- The extension's icon on Open VSX and in the Extensions view is now the Posit logo instead of the SAS logo
- Positron: choose the compute context of a SAS console on SAS Viya. A SAS Viya console now shows its compute context: the console tab and the header of **Console Information** read, for example, **Viya · SAS Studio**, and the console prints the full name when it starts. The new server icon in the title bar of the **Console** pane, or **SAS: Choose Compute Context...** in the Command Palette, lists the server's compute contexts and saves the choice as the connection profile's `context`, which SAS notebooks, the SAS views, new consoles, and background jobs use. A running console keeps the compute context it started with, also when restarted, so a message offers **Restart Now** to replace it with a console in the new context (this loses WORK and macro variables). Not available for SAS 9.4 or for profiles with a `serverId`

## 1.1.0 - 2026-11-18

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- SAS Viya: submit a SAS program as a background job, as with **Background Submit** in SAS Studio ([#150](https://github.com/posit-dev/positron-sas-extension/issues/150)). **Submit as Background Job** is in the Run menu next to the running man, in the editor context menu, and in the Command Palette. The job runs on the SAS Viya server in a compute server of its own, through the SAS Job Execution service, so the SAS console stays free, and it keeps running when you close Positron. The new **Background Jobs** view in the SAS view container lists your background jobs on the server, newest first, so jobs from before a restart show up too; running jobs update while the view is visible. Open a finished job's **Log**, colored like the SAS log, and its **Listing**; a background job gives the SAS listing, not the HTML report of a console run. You can also show the submitted code, run a job again, cancel a running job, and delete jobs. A message tells you when a job you submitted ends. A whole program is stored as a SAS job in a **Positron Jobs** folder in your **My Folder** in SAS Content, and later submits update it instead of adding copies; a selection runs once without one. A background job does not share WORK, librefs, or macro variables with the console. The new `SAS.backgroundJobs.computeContext` setting picks the compute context (by default the profile's, as for console runs), and `SAS.backgroundJobs.keepResultsFor` sets how long the server keeps a finished job (seven days by default), after which it deletes the job with its log and listing. Background jobs need a SAS Viya server with the SAS Job Execution service; the command and the view don't appear for SAS 9.4 or local SAS, or when the server lacks the service
- SAS Viya: save a SAS program as a named SAS job with parameters, and run any of your SAS jobs with prompts for them ([#150](https://github.com/posit-dev/positron-sas-extension/issues/150)). **Save as SAS Job...** in the Run menu, the editor context menu, and the Command Palette saves the whole program in **My Folder** or in a SAS Content folder you give by path, and offers the macro variables the program reads but does not set, such as `&cutoff`, as job parameters with defaults. The new **SAS Jobs** view lists all your SAS jobs, including those made in SAS Studio and the ones **Submit as Background Job** keeps; hover over one to see its folder and parameters. **Run...** asks for each parameter, starting from its default; **Run with Defaults** doesn't ask. Runs show in **Background Jobs**. A SAS job that names its own compute context, as SAS Studio's do, runs there. **Run Again** in **Background Jobs** now repeats a run with the same parameter values and compute context. A background job whose program wrote a SAS warning now shows as **Completed with warnings** instead of as a plain success
- SAS Viya: schedule SAS jobs ([#150](https://github.com/posit-dev/positron-sas-extension/issues/150)). **Schedule...** on a SAS job in the **SAS Jobs** view, or **New Schedule...** in the title bar of the new **SAS Job Schedules** view, asks for the parameter values the runs use, a name, and when to run: every day, every weekday, every week on chosen days, every month on a day or the last day, every few hours or minutes, once, or on several dates, in the local time zone. The schedule runs on the server through the SAS Viya Scheduler, so Positron does not need to be running, and each run is a background job in **Background Jobs**. The **SAS Job Schedules** view lists your schedules with when they run, such as *Weekdays at 06:30*; hover over one to see its values, next runs, and last run. **Run Now**, **Disable Schedule**, **Enable Schedule**, and **Delete Schedule** complete it. Scheduling needs the SAS Viya Scheduler service; the view and the commands don't appear without it

## 1.0.0 - 2026-11-18

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

SAS Extension for Positron is generally available (GA). This is the first GA release. It has the same features and fixes as 0.7.0.

Please raise any issue at https://github.com/posit-dev/positron-sas-extension/issues/new/choose

## 0.7.0 - 2026-11-18

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- Positron: choose what the SAS console shows of the log. The filter icon in the title bar of the **Console** pane, shown while a SAS console is in front, or **SAS: Choose Console Log Output** in the Command Palette picks any of source, notes, warnings, and errors, for example only errors and warnings. The choice is saved in the new `SAS.console.logOutput` setting and applies from the next run (output already in the console doesn't change); the icon is filled while part of the log is hidden. Errors and warnings are still counted, so the error summary with its Posit Assistant actions and the warning count always appear. The indented lines of a multi-line ERROR or WARNING stay with it. The **SAS Log** output channel still has the full log. By default, the console shows everything, as before

- Positron: **Compare Datasets** compares two SAS datasets with `PROC COMPARE`, as the Compare Data step of SAS Studio does ([#140](https://github.com/posit-dev/positron-sas-extension/issues/140)). Start it with **SAS: Compare Datasets...** in the Command Palette, **Compare with Another Dataset...** in the title bar of a SAS Data Explorer, **Select Dataset for Compare** / **Compare Dataset with Selected** / **Compare Datasets** on `.sas7bdat` and `.xpt` files in the Explorer, or the compare commands of the Clinical Repository, which now compare two data files as datasets instead of as text. Pick optional ID variables (both datasets are sorted by them into WORK first) and an optional numeric tolerance. The code runs in the console and the report opens in the Viewer; a message then says what differs, decoded from `&SYSINFO`, and offers **Highlight Differences** (the differing observations in the Viewer, base and compare values paired and the values that differ in color), **Open Differences** (the differing observations, `WORK._COMPARE`, in the Data Explorer) and **Open Side by Side** (both datasets in Data Explorers next to each other). The Posit Assistant skill `sas-results` describes the same `PROC COMPARE` pattern

- Positron: dataset details, like the table properties of SAS Studio ([#140](https://github.com/posit-dev/positron-sas-extension/issues/140)). The Data Explorer shows each column's label when you hover over its name. **Dataset Properties** in the title bar of a SAS Data Explorer, **SAS: Dataset Properties** in the Command Palette, and **Show Dataset Properties** on `.sas7bdat` and `.xpt` files in the Explorer show the dataset's label, rows, columns, file size, creation and modification times, sort order, compression, and encoding, and each column's type, length, format, informat, and label, in the Viewer. In the Data Connections pane, selecting a table or view shows the same details in the details editor
- Positron: a Data Explorer refreshes after a console run that changes its dataset. When the columns changed, the summary panel reloads too, and the sort order and filters are cleared. Data Explorers of views reload after every run
- Positron: `.sas7bdat` and `.xpt` files work with Positron's own Data Explorer support for them, new in Positron 2026.12 ([#141](https://github.com/posit-dev/positron-sas-extension/issues/141)). Positron no longer asks which of two default editors to use. A double-click in the Explorer opens the file through the SAS session while one is running (Positron opens it first, and the extension reopens it), and otherwise with Positron's reader, which needs no SAS session; the new `SAS.dataFiles.openWith` setting set to `positron` always uses Positron's reader. **Open with SAS** on the file in the Explorer (or **Open With...**) opens it through the SAS session, as before, which shows SAS formats and reads `PROC CPORT` files and transport files with several datasets. Files from the **Clinical Repository**, **SAS Content**, and job results still open through the SAS session. In earlier Positron versions, or when Positron's reader is turned off in `dataExplorer.fileReaders`, a double-click opens the file through the SAS session as before

### Bug Fixes

- Positron: `.sas7bdat` files from different folders can be open in the Data Explorer at the same time. Every file on disk used the library `_FVIEW`, so opening a file from a second folder pointed the library there, and the Data Explorer of the first file then read the wrong folder. Each folder now gets its own library, `_FVIEW1`, `_FVIEW2`, and so on ([#140](https://github.com/posit-dev/positron-sas-extension/issues/140))
- Positron: several Data Explorers loading their column profiles at once could fail with "Silent execution queue full". Each Data Explorer now sends its profile queries one at a time
- Positron: opening a dataset in the Data Explorer no longer changes the SAS session's `LINESIZE`, `PAGESIZE`, `MPRINT`, `SYMBOLGEN`, and `MLOGIC` options. The queries for its rows set `LINESIZE=MAX` and turned the macro options off without restoring them, so procedure output after it was centered on 256 columns
- Positron: opening a `.sas7bdat` or `.xpt` file through the SAS session while no session runs no longer ends at "No active SAS session". The file goes to Positron's own Data Explorer when Positron 2026.12 or later can read it; otherwise a message offers **Start SAS Session** and opens the file once the session is up ([#141](https://github.com/posit-dev/positron-sas-extension/issues/141))
- Positron: `.sas7bdat` and `.xpt` files on this machine open in the Data Explorer when SAS runs on a server that can't see them, such as SAS Viya without shared storage. The library on the file's folder found nothing there; the file is now copied into WORK, as files from the Clinical Repository are. With local SAS, a `.sas7bdat` file whose name has uppercase letters now opens too
- Positron: `.sas7bdat`, `.sas7bvew`, and `.xpt` files in **SAS Server Files** (SAS Viya) open in the Data Explorer. The **Data Connections** pane showed them only as "Binary file; content not shown", and the **Connections** pane opened them as text. The session reads datasets and views in place, through a library on their folder, and unpacks transport files into WORK
- Positron: the Data Explorer tab of a dataset from a transport file is named after the file and dataset, for example **Data: adsl.xpt: ADSL**, instead of the library that the extension assigned

## 0.6.4 - 2026-11-15

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release changes only the documentation ([#138](https://github.com/posit-dev/positron-sas-extension/pull/138)): demo videos and new screenshots. The extension itself is the same as in 0.6.3; the README in the package now links to the videos.

### Documentation

- A new **Demo Videos** page shows eight short, captioned walk-throughs recorded on Posit Workbench: the extension on SAS Analytics Pro and SAS Viya, Posit Assistant with a SAS dataset and a Quarto report, SAS Clinical Acceleration, SAS Studio and local SAS from the SAS Analytics Pro image, and SAS in a Shiny app. The videos are assets of the `demo-videos` GitHub release and are downloaded into the site when it is deployed, so they don't add to the repository. Pages about the same topics link to them
- Screenshots for SAS Clinical Acceleration and more of the Positron features

## 0.6.3 - 2026-11-13

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release extends the SAS Clinical Acceleration support with electronic signatures: signature history ([#130](https://github.com/posit-dev/positron-sas-extension/pull/130)), signing files ([#131](https://github.com/posit-dev/positron-sas-extension/pull/131)) and linking an authenticator app for signing ([#136](https://github.com/posit-dev/positron-sas-extension/pull/136)). It also adds the audit history ([#132](https://github.com/posit-dev/positron-sas-extension/pull/132)) and searching the repository ([#133](https://github.com/posit-dev/positron-sas-extension/pull/133)). Signing files and linking an authenticator app haven't been tried against a server yet.

### Features

- SAS Clinical Acceleration: **Set Up Signing (Authenticator App)...** links an authenticator app for signing files, as **Enable Signatures** in the settings of SAS Clinical Acceleration Repository does. It's in the Command Palette and the title bar menu of the **Clinical Repository** view, and **Sign Files...** offers it when the server refuses a signature. After a confirmation, it shows a new QR code to scan in a tab of its own, which runs no scripts and closes after 10 minutes. It isn't the Viewer, so Posit Assistant can't read the code, and the code isn't logged or saved. A new code replaces the signing key, so an app linked before stops working. The request (`POST /repository/signatureKeys`, which answers with a PNG) isn't in the API documentation; it was taken from the SAS Clinical Acceleration web app and wasn't tried against a server

- SAS Clinical Acceleration: **Search Repository** finds items in the Clinical Repository, as the Search page of SAS Clinical Acceleration Repository does: by name with `*` and `?` (case is ignored), location (subfolders included), text in the files (`AND` and "phrases"), and optionally only files or folders, items you own, files you have checked out, signed files, and items modified in the last 7 or 30 days. It is in the title bar of the **Clinical Repository** view, as **Search in This Folder...** on folders, and in the Command Palette. Results, at most 500, appear in the new **Clinical Repository Search** view with the same context menu as repository items, plus **Reveal in Clinical Repository**; **Edit Search...**, **Refresh Search** and **Clear Search** are in its title bar. Content search uses `repository/files` with `text`, which the API documentation describes only for downloads; it was taken from the SAS Clinical Acceleration web app and checked against a server

- SAS Clinical Acceleration: the audit history of the repository, as in the Audit History page of SAS Clinical Acceleration Repository. **Show Audit History** in the context menu of the **Clinical Repository** view shows the audit records of an item, or of a folder and everything in it, as a report in the Viewer: date, who acted, action, item, location, mode, and what changed. **Search Audit History...** in the view's title bar menu and the Command Palette searches by name (with `*` and `?`), location, actions, modes and period. **Export Audit History...** saves the last report as HTML or CSV. Reports list at most 1,000 records, newest first, and the changes of the first 100. Administrators see the actions of all users, other users only their own: the server returns them so, although the API documentation says the audit endpoints are for administrators only

- SAS Clinical Acceleration: **Sign Files...** signs repository files electronically, as in SAS Clinical Acceleration Repository: right-click files, or a folder to sign all its files, in the **Clinical Repository** view. It asks for the files to sign, a reason and a signatory role from the lists configured on the server, an optional comment, a confirmation, and last the current PIN of your authenticator app. **Retry with a New PIN** keeps the other choices. It needs the Sign Files privilege and an authenticator app linked in SAS Clinical Acceleration Repository; checked-out files are left out. The PIN is not logged or kept. The request (`action=SIGN` on `/repository/items/batch` with `pin`, `role`, `reason`, `comment` and `paths`) and the reasons and roles lists (`/repository/signatureReasons`, `/repository/signatureRoles`) are not in the API documentation; they were taken from the SAS Clinical Acceleration web app. Signing was not tried against a server, because a signature can't be removed

- SAS Clinical Acceleration: **Show Signature History** shows the electronic signatures of a repository file, or of one version of it, as a report in the Viewer: date, signer, role, reason and version, newest first, like the Signature History window of SAS Clinical Acceleration Repository. It is in the context menu of signed files in the **Clinical Repository** view and of signed versions in the **Clinical Version History** view. **Export Signature History...** saves the report as HTML or the signatures as CSV. The **Clinical Repository** view marks files whose latest version is signed with **Signed**, **Clinical Version History** marks signed versions, and **Clinical Repository Properties** has a **Signatures** row. Signing files is not part of this change. The signatures endpoint (`/repository/items/{id}/signatures`) appears in the API documentation only in an example, and the signing status of items (`signingStatus`) not at all; both were found by testing against a server, which had no signed files to list

## 0.6.2 - 2026-11-12

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

Version 0.6.1 was prepared but never published, because a GitHub Actions outage stopped its release; its changes are part of this release.

This release extends the SAS Clinical Acceleration support: runs can be removed from the Clinical Jobs view and the Clinical Job Schedules view lists only your schedules ([#120](https://github.com/posit-dev/positron-sas-extension/pull/120)), Properties show your permissions and Check In explains refused files ([#122](https://github.com/posit-dev/positron-sas-extension/pull/122)), and clinical jobs can be run and populated and tested as repository runs ([#123](https://github.com/posit-dev/positron-sas-extension/pull/123), [#124](https://github.com/posit-dev/positron-sas-extension/pull/124)). It fixes the check-in locations in the manifest report ([#126](https://github.com/posit-dev/positron-sas-extension/pull/126)) and the local SAS connection profile that could be lost on the first start in the SAS Analytics Pro image ([#127](https://github.com/posit-dev/positron-sas-extension/pull/127)).

### Features

- SAS Clinical Acceleration: runs can be removed from the **Clinical Jobs** view. **Remove from List** hides the selected runs, and **Clear Finished Runs** in the title bar hides every finished run, also those on pages not loaded yet. Runs are only hidden in Positron, per user and server; the run history on the server stays. **Show Hidden Runs**, **Restore to List** and **Restore All Hidden Runs** bring them back
- SAS Clinical Acceleration: **Show All Users' Schedules** in the **Clinical Job Schedules** view lists the schedules of all users that the server returns, marked with their owner. Other users' schedules can only have their ID copied
- SAS Clinical Acceleration: **Clinical Repository Properties** shows **Your permissions** on the selected file or folder, such as `READ` and `WRITE`, and **Your versioning privileges**, as the server reports them. They explain why an action such as **Check out to Workspace** is missing
- SAS Clinical Acceleration: **Check In** says why it leaves files out instead of "None of the selected items can be checked in": a copy of a repository file that is not checked out to you can't replace a repository version (check the file out first, **Without Content** keeps your copy), and a file checked out by someone else can only be checked in by them. The **SAS Clinical Repository** output channel lists every file left out
- SAS Clinical Acceleration: **Run and Populate Clinical Job...** runs a job from the **Clinical Workspace** and, when the run succeeds, fills the job's Publish Setup with the files its programs read and the folders they write to, with relative or absolute paths, as described in the SAS Clinical Acceleration guide. A repository run gets only those inputs, so this prepares a job for running from the repository. Check-in locations are removed, as SAS Clinical Acceleration does. It is in the context menu of a `.cjob` file in the **Clinical Workspace** view, in the editor title bar menu, and in the job editor. The request shape (`action=RUN_AND_POPULATE` and the body field `useRelativePaths`) is not in the API documentation and was found by testing against a server
- SAS Clinical Acceleration: **Test Clinical Job...** runs a job from the **Clinical Workspace** as if it ran from the repository, as described in the SAS Clinical Acceleration guide: programs and inputs are read from the repository, and only the log, listing and manifest are written to the workspace, without check-in or audit record. It shows before check-in whether a job will run from the repository. File and folder parameters are picked in the repository. It is next to **Run and Populate Clinical Job...** in the context menu, the editor title bar menu and the job editor. The **Clinical Jobs** view marks test runs, Run and populate runs and scheduled runs, and **Run Again** repeats a run as the same kind

### Bug Fixes

- Positron: the connection profile for a local SAS installation (such as the SAS Analytics Pro image) could be lost on the first start. Posit Workbench writes settings.json at session start, and a profile write of the extension that overlapped it failed with "The content of the file is newer", leaving settings.json with an empty `SAS.connectionProfiles`. The extension no longer writes an empty `SAS.connectionProfiles` when it reads the setting or when no profile is active. It writes the local profile and the active profile in one write and retries a failed write with backoff. It marks the profile as added only once it can read it back, so a failed add is tried again at the next start. If every retry fails, a warning offers **Retry**
- SAS Clinical Acceleration: the manifest report showed "Check-in locations: None" for repository runs that had check-in locations. The report reads the manifest from the clinical jobs service, whose copy can lack the locations that the run's `.cmnf` file records. When it does, the report now takes the check-in settings from the `.cmnf` file, at the version the run wrote, and the **SAS Clinical Repository** output channel notes it
- SAS Clinical Acceleration: the **Clinical Job Schedules** view listed other users' schedules and offered to run, change and delete them. The service returns other users' schedules too, although its documentation says it returns the current user's. The view now lists the schedules that run as you, like the **Clinical Jobs** view lists your runs

## 0.6.0 - 2026-11-11

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release adds clinical jobs to the SAS Clinical Acceleration support: running jobs and following their runs ([#113](https://github.com/posit-dev/positron-sas-extension/pull/113)), manifest reports with links to the files of a run ([#114](https://github.com/posit-dev/positron-sas-extension/pull/114), [#116](https://github.com/posit-dev/positron-sas-extension/pull/116)), Run as Clinical Job ([#115](https://github.com/posit-dev/positron-sas-extension/pull/115)), a job editor ([#117](https://github.com/posit-dev/positron-sas-extension/pull/117)), and schedules ([#118](https://github.com/posit-dev/positron-sas-extension/pull/118)). It also lets Posit Assistant write SAS reports as Quarto documents and exports the SAS connection for saspy ([#111](https://github.com/posit-dev/positron-sas-extension/pull/111), [#112](https://github.com/posit-dev/positron-sas-extension/pull/112)).

### Features

- New command **SAS: Export saspy Configuration**. It writes the active SAS connection profile as a saspy `sascfg_personal.py` next to the open `.qmd` file (or in the workspace folder), for sasquatch and saspy. SAS Viya profiles read their token from the `SAS_VIYA_TOKEN` environment variable, so no secret is written. Posit Assistant runs the same command when it sets up a SAS report
- New command **SAS: Save Viya Token for saspy**. It saves the access token of the extension's SAS Viya sign-in (including a Posit Workbench token) to `~/.positron-sas/viya-token.json`, readable only by the user, so a Quarto render with sasquatch can connect without a separate sign-in. The exported saspy configuration now looks up the token each time saspy connects: the `SAS_VIYA_TOKEN` environment variable, the Workbench OAuth integration (needs posit-sdk and the integration ID), then that file
- Posit Assistant: a new `sas-quarto-report` skill makes `/report` and other report requests about SAS work produce a Quarto document with `{sas}` chunks run through the sasquatch R package. Before, the Assistant asked whether to use R with haven or Python with pandas, because only Positron Assistant saw the sasquatch note. The skill also explains that the rendered report opens its own SAS session, so it must load data from permanent libraries or files and not from WORK tables of the console session
- Posit Assistant: the `sas-quarto-report` skill now requires a blank line after the last `*|` option line in every `{sas}` chunk (without it, knitr reads only the first option), lints the chunks before it renders, renders the report itself when the setup is complete, and says "done" only after a render succeeded. Otherwise it says "Written, not rendered" and why
- SAS Clinical Acceleration: run clinical jobs. Right-click a `.cjob` file in the **Clinical Workspace** or **Clinical Repository** view and select **Run Clinical Job**. The extension asks for the job's parameters, follows the run in a notification whose **Cancel** cancels it, and offers the run's log and results when it ends. Verified against a server for workspace jobs with text parameters. Repository jobs, date parameters and file or folder parameters use request shapes from the API documentation and are not yet verified against a server
- SAS Clinical Acceleration: new **Clinical Jobs** view with your clinical job runs and their live state. Expand a run to see its manifest, the audit record of the run: the programs with their result and run time, the parameter values, the input and output files with version and checksum, the logs and results, and outputs that were not checked in. A versioned repository file opens at the version the run used. Right-click a run to open its log, results or job, run it again with the same values, cancel it, or copy its ID. The view appears when the server runs SAS Clinical Job Management
- SAS Clinical Acceleration: **Show Manifest Report** shows the manifest of a clinical job run as a page in the Viewer, where Posit Assistant can read it: the job, how the run ended, who ran it and when, the parameter values, the programs with result and run time, and each input and output file with version, size, modification time and MD5 checksum, plus the check-in settings and failures of repository jobs. It is available on runs in the **Clinical Jobs** view, on `.cmnf` files, and in the notification at the end of a run. **Export Manifest...** saves the report as HTML or the manifest as JSON
- SAS Clinical Acceleration: **Run as Clinical Job** runs a `.sas` program from the **Clinical Workspace** as a clinical job, so the run gets a manifest. It is in the context menu of the program in the **Clinical Workspace** view and in the **Run** menu and context menu of the editor. The first run creates a job named after the program (`adsl.cjob` for `adsl.sas`) next to it, and later runs reuse it. Unsaved changes are saved first. If a job of that name runs other programs, you can create a new job (`adsl-2.cjob`) or replace it
- SAS Clinical Acceleration: in the manifest report, the paths of the job, programs, inputs, outputs, logs and results are links that open the file in Positron. A versioned repository file opens at the version the run used. The links work while the report is open in Positron; an exported report has plain paths
- SAS Clinical Acceleration: manifest (`.cmnf`) files, and clinical job (`.cjob`) files opened as text, are JSON documents, with JSON highlighting, folding and formatting
- SAS Clinical Acceleration: clinical jobs (`.cjob`) open in a new clinical job editor, a form for the description, the programs and their order and versions, the parameters with type and default, the output locations, and the inputs and check-in of repository runs. It checks the job as you edit it, saves like any file, and has **Run** and **Open as JSON** buttons. **New Clinical Job...** on a **Clinical Workspace** folder creates a job and opens it. Repository jobs open read-only. **Reopen Editor With...** shows a job as JSON
- SAS Clinical Acceleration: schedule clinical jobs. **New Schedule...** on a `.cjob` file (in the **Clinical Workspace** and **Clinical Repository** views, the job editor, and the new **Clinical Job Schedules** view) asks when the job runs: once, on several dates, every few minutes, hourly, daily, weekly, monthly or yearly (by day number or by weekday, such as the first Monday), with a first day, an end, the time zone and the parameter values. The **Clinical Job Schedules** view lists your schedules with their timing, job, parameter values and next runs, and offers **Run Now**, **Edit Schedule...**, **Disable** and **Enable Schedule**, and **Delete Schedule...**. The service supports this although its public API documentation only describes reading schedules

### Bug Fixes

- Positron: HTML results no longer fail to appear when the Viewer is used right after a window opens. The Viewer serves HTML files through Positron's built-in proxy extension, and until that extension had started, the report stayed blank without an error. The extension now starts the proxy first, and if the Viewer still does not show the report, it shows the HTML directly
- **SAS: Export saspy Configuration** no longer shows a modal "already exists, replace it?" dialog, which blocked Posit Assistant for as long as nobody answered it. When `sascfg_personal.py` exists with other content, the command keeps the old file as `sascfg_personal.py.old-<timestamp>`, writes the new one, and shows a notification with the backup path. The command's result also returns `backupPath`

## 0.5.3 - 2026-11-09

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release gives the SAS Clinical Acceleration views their own activity bar icon ([#108](https://github.com/posit-dev/positron-sas-extension/pull/108)) and removes the sign-in confirmation dialog for SAS Viya in Posit Workbench ([#107](https://github.com/posit-dev/positron-sas-extension/pull/107)).

### Features

- SAS Clinical Acceleration: the four Clinical Acceleration views now have their own **Clinical Acceleration** icon in the activity bar instead of sharing the **SAS** sidebar with SAS Content and SAS Server. The icon appears only when the server has Clinical Acceleration. **Clinical Repository Properties** and **Clinical Version History** start collapsed

### Bug Fixes

- SAS Viya: signing in no longer shows an "extension wants to sign in" confirmation dialog when a session is already available, such as the Posit Workbench token that the extension picks up automatically. The dialog appeared on every fresh Posit Workbench session until the extension was on the account's allow-list. The extension now uses an available session directly and starts the interactive sign-in only when there is none

## 0.5.2 - 2026-11-05

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release adds a Clinical Workspace to the SAS Clinical Acceleration support, with check in, versioning and compare ([#103](https://github.com/posit-dev/positron-sas-extension/pull/103)), and it keeps an idle SAS Viya console from losing its SAS session ([#105](https://github.com/posit-dev/positron-sas-extension/pull/105)).

### Features

- SAS Clinical Acceleration: new **Clinical Workspace** view with your own workspace on the server. Files open for editing and are saved to the workspace when you save the editor. You can create, rename, delete, upload (optionally expanding a zip), and download files and folders, copy paths, and compare files with repository files and versions. Verified against the SAS Clinical Acceleration extension's requests and unit tests, not yet against a server with write access
- SAS Clinical Acceleration: **Check In** from the workspace asks only what applies to the selected files (whether to version new and unversioned files, **Major** or **Minor** for versioned files, and a comment). **Undo Check out** is available in the workspace too
- SAS Clinical Acceleration: **Copy to Workspace** copies the latest version of a file or folder, or the structure of a folder, from the repository to the workspace. **Copy to Workspace** in the **Clinical Version History** view copies one version. `.sas` files in the workspace run as usual, and `.sas7bdat` and `.xpt` files open in the Data Explorer
- Posit Assistant: the new `sas-clinical-acceleration` skill describes the Clinical Acceleration views and the check-out and check-in workflow
- Docs: new page "SAS Clinical Acceleration"; README and the Features page no longer say that you need another tool to check files in
- Clinical Repository: new **Clinical Repository Properties** and **Clinical Version History** views show the details and the versions of the selected item. A version opens read-only and can be downloaded
- Clinical Repository: **Delete** (moves items to the recycle bin of the Clinical Repository), **Enable Versioning...** and **Disable Versioning...** for files, and **Select for Compare**, **Compare with Selected** and **Compare Selected** for repository files and file versions. Delete, versioning and compare are verified against the SAS Clinical Acceleration extension's requests and unit tests, not yet against a server with write access

### Bug Fixes

- SAS Viya: an idle console no longer loses its SAS session. The Viya server ends a compute session that gets no requests for its inactivity timeout, and the next submit then failed with a 404. The extension now contacts an idle session every 60 seconds (setting `SAS.session.keepAliveSeconds`, `0` turns it off) and stops after 8 hours without a submit. If the server has dropped the session anyway, the next submit starts a new one and says so in the log, because the WORK library and macro variables of the old session are gone. Verified against a real Viya server: both `GET .../state` and `GET .../sessions/{id}` reset the inactivity timer, a console left idle for more than 10 minutes still responded, and after the compute session was terminated the next submit started a new session. The server's default inactivity timeout is not known ([#105](https://github.com/posit-dev/positron-sas-extension/pull/105))
- Clinical Repository: Upload and Upload and Expand now send the file as `multipart/form-data`, as the Clinical Repository API specifies, and no longer version the upload by default. The version prompt is empty unless you enter a version (such as `1.0`, `MAJOR` or `MINOR`), because versioning needs a privilege that normal users often lack ([#73](https://github.com/posit-dev/positron-sas-extension/issues/73)). Verified against the API specification and unit tests, not yet against a server with write access
- Clinical Repository: after the sign-in token expires, the first request no longer fails with a 401. The request that triggers the refresh is now replayed with the new token instead of the old one ([#101](https://github.com/posit-dev/positron-sas-extension/pull/101))


## 0.5.1 - 2026-11-03

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release is mostly documentation: the site is now "SAS Extension for Positron Documentation" and covers running SAS in Posit Workbench ([#99](https://github.com/posit-dev/positron-sas-extension/pull/99)). The only change to the extension is an updated dependency.

### Bug Fixes

- Updated the katex dependency from 0.17 to 0.18.10 ([#97](https://github.com/posit-dev/positron-sas-extension/pull/97))
- Docs: new section "SAS with Posit Workbench" (SAS within Positron: local SAS, SAS over SSH, and SAS Viya with sign-in through Workbench; SAS in R and Python code with saspy and sasquatch) and a "Positron SAS Extension Features" page, with screenshots. The documentation of the SAS Extension for Visual Studio Code is kept and linked from the new pages
- Docs: the installation page describes installing the extension from the VSIX file of a GitHub release, in Positron and in Posit Workbench, and keeps the instructions for the SAS Extension for Visual Studio Code
- Docs: the site is renamed "SAS Extension for Positron Documentation", its GitHub and edit links point to posit-dev/positron-sas-extension, and the footer has the Posit copyright line for the Positron specific parts

## 0.5.0 - 2026-11-02

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release lets a SAS Viya profile sign in with the Posit Workbench OAuth token, so you sign in to SAS Viya once ([#93](https://github.com/posit-dev/positron-sas-extension/pull/93)). The `local` profile is now also added for SAS 9.4 installs ([#87](https://github.com/posit-dev/positron-sas-extension/pull/87)), and each SAS console starts the profile you picked, with its own SAS session ([#94](https://github.com/posit-dev/positron-sas-extension/pull/94)).

### Features

- Positron: the `local` stdio profile is now also added for SAS 9.4 installs. Besides the SAS Analytics Pro path, the extension looks in common SAS 9.4 Foundation locations (such as `/usr/local/SASHome/SASFoundation/9.4/bin/sas_u8`) and for `sas` on `PATH`. For SAS 9.4 it uses the UTF-8 launcher `bin/sas_u8`, because the extension reads SAS output as UTF-8. The new `SAS.localSasPaths` machine setting lists extra launcher paths, checked first ([#87](https://github.com/posit-dev/positron-sas-extension/pull/87))
- stdio profiles now run their `autoExec` lines once, right after SAS starts ([#92](https://github.com/posit-dev/positron-sas-extension/issues/92))
- Posit Assistant: `sas_export_saspy_config` exports a SAS Viya profile as a saspy HTTP access method configuration (`url`, `context`, and an `authtoken` read from the `SAS_VIYA_TOKEN` environment variable) instead of an IOM configuration. The exported configuration never contains secrets, and profile names that are not Python identifiers are converted to valid configuration names ([#91](https://github.com/posit-dev/positron-sas-extension/issues/91))
- SAS Viya: in Posit Workbench, a SAS Viya profile signs in with the SAS Viya token from a Posit Workbench OAuth integration configured by your administrator, so you do not sign in to SAS Viya a second time. New profile settings `authentication` (`"auto"`, the default, `"workbench"`, or `"sasLogon"`) and `workbenchIntegration`. Without a matching integration, the extension signs in with SAS Logon as before ([#93](https://github.com/posit-dev/positron-sas-extension/pull/93))

### Bug Fixes

- Positron: starting the runtime "SAS (*profile*)" now connects with that profile, not with the active profile ([#88](https://github.com/posit-dev/positron-sas-extension/issues/88))
- Positron: each SAS console has its own SAS session. Before, consoles of the same connection type shared one SAS process or compute session, and shutting one down closed it for the others ([#89](https://github.com/posit-dev/positron-sas-extension/issues/89))
- Positron: interrupting an SSH or stdio session no longer marks the console idle while SAS keeps running the code. These connections cannot cancel a submission, so the console stays busy and a message offers to restart the session, which stops SAS. Restarting or reconnecting a stdio session now starts a new SAS process instead of reusing the one that is shutting down ([#90](https://github.com/posit-dev/positron-sas-extension/issues/90))
- In VS Code (outside Positron), `.sas7bdat` and `.xpt` files open in the default editor instead of a viewer that needs a Positron SAS session ([#92](https://github.com/posit-dev/positron-sas-extension/issues/92))
- Removed the "SAS: View Data" command, which was declared but did nothing; the `repository` and `bugs` links now point to posit-dev/positron-sas-extension ([#92](https://github.com/posit-dev/positron-sas-extension/issues/92))
- Docs: the stdio README and profile docs describe the actual SAS startup options and example file, `additional.md` uses the `saspath` key, and the capabilities matrix and connection type flowchart include SAS 9.4 (local - stdio) ([#92](https://github.com/posit-dev/positron-sas-extension/issues/92))

## 0.4.0 - 2026-10-31

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

This release adds local SAS: Positron can run a SAS installed on the same machine, such as SAS Analytics Pro in a Posit Workbench session, with no SAS servers and no SSH ([#82](https://github.com/posit-dev/positron-sas-extension/pull/82)).

### Features

- New `stdio` connection type for SAS installed on the same machine: the extension starts SAS directly, without SSH or SAS servers. Based on [sassoftware/vscode-sas-extension#1771](https://github.com/sassoftware/vscode-sas-extension/pull/1771) by Andreas Menrath
- Positron: when SAS is installed at `/opt/sas/viya/home/SASFoundation/sas`, as in SAS Analytics Pro images, a `local` stdio profile is added once, so SAS shows up in the console without setup. In Posit Workbench, SAS is licensed by the session
- Positron: stdio sessions get the Connections pane library browser and the Data Explorer, which run SAS code in the session

### Bug Fixes

- The connection type "SAS 9.4 (local)" is Windows-only (COM) and is now offered only on Windows. On other systems it could only fail with `write EPIPE`; choose "SAS 9.4 (local - stdio)" for a local SAS instead
- A stdio profile whose `saspath` is missing or not executable now fails with an error that names the path

## 0.3.1 - 2026-10-28

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- Posit Assistant can now see SAS results [#74](https://github.com/posit-dev/positron-sas-extension/issues/74):
  - Graphs from console runs are drawn as PNG and also sent to the Plots pane, where the Assistant can look at them. A run with graphs ends with the Plots pane in front, as in R and Python; the full HTML report is in the Viewer
  - A plain-text copy of the output (titles and tables) goes to the Assistant with each run's result. The console only shows a short note
  - The HTML report now opens in the Viewer as a file, so the Assistant can read it and take screenshots of it, including for code you run yourself. Reading the Viewer needs Positron 2026.10 or later
  - A `sas-results` skill tells the Assistant where SAS output goes (log in the Console, reports in the Viewer, graphs in the Plots pane) and how to read it (Positron 2026.10 or later)

### Bug Fixes

- Positron: Run, Run Selection and Run Region in a `.sas` file now run the code in the SAS console, as Positron does for R and Python. Results open in the Viewer pane instead of a Result tab that split the editor area, and the log shows in the console [#77](https://github.com/posit-dev/positron-sas-extension/issues/77)
- The SAS console now shows the full SAS log of the code you run: the source, NOTEs (including `%put NOTE: ...` output), warnings and errors. Lines from the code Positron wraps around yours are left out. The same lines are added to the "SAS Log" output channel, without switching the panel away from the Console

## 0.3.0 - 2026-10-26

Still based on SAS Extension for VS Code 1.21.0 (tag v1.21.0).

### Features

- SAS Clinical Acceleration Repository view: it is detected automatically when the active profile is a SAS Viya profile whose server runs the Clinical Repository service, and it uses the existing SAS Viya sign-in. You can browse, open (read-only), create folders, rename, upload or upload and expand, download, copy paths, and check out / undo check out. Actions that change an item (check out, rename, new folder, upload) are offered only where you have write permission, so read-only files still show Copy Path and Download. Ported from SAS's Clinical Acceleration extension for VS Code [#60](https://github.com/posit-dev/positron-sas-extension/issues/60)
- Traceability of SAS console code, including code run by Positron Assistant [#58](https://github.com/posit-dev/positron-sas-extension/issues/58):
  - New setting `SAS.audit.logFile`: when set, every console submission (user, host, Positron and Posit Workbench session, profile, code) and its outcome are appended to that file as JSON Lines
  - Each submission carries a `/* positron: user=… session=… exec=… */` comment, so it can be traced in the SAS log
  - The macro variables `&POSIT_USER`, `&POSIT_SESSION` and `&POSIT_WORKBENCH_SESSION` are set at session start
  - SAS Viya compute sessions are named `Positron SAS (<user>)` and carry the user and session ids as attributes. Each console job is named `positron-console`, and its description holds the user, session and execution ids

### Bug Fixes

- Errors and warnings from the SAS log now show as squiggles in the editor and in the Problems pane when you run code from a `.sas` file into the Positron console (Run Selection or the statement at the cursor). Code typed into the console or generated by Positron Assistant shows them in the console only [#68](https://github.com/posit-dev/positron-sas-extension/issues/68)
- Data Explorer: SAS transport files (`.xpt`, XPORT v5 and v8/9, and PROC CPORT files) now open in the Data Explorer instead of as text. A file that holds several datasets asks which ones to open [#64](https://github.com/posit-dev/positron-sas-extension/issues/64)
- Opening a `.sas7bdat` file now reports a failed LIBNAME (for example, a path the SAS server can't see) instead of an empty Data Explorer
- `.sas7bdat` and `.xpt` files opened from the Clinical Repository or SAS Content views now load in the Data Explorer: they are copied into the session's WORK directory first, which also works when SAS runs in lockdown

## 0.2.1 - 2026-10-21

### Bug Fixes

- Data Explorer: column distributions (histograms for numeric columns, frequency bars for character columns) and character column statistics (unique and empty counts) are now shown for SAS tables [#55](https://github.com/posit-dev/positron-sas-extension/issues/55)
- Data Explorer: summary statistics and missing-value counts no longer fail for column names longer than about 26 characters
- Positron: the SAS sidebar no longer shows an empty Libraries view; libraries are listed in the Connections / Data Connections pane. SAS Content and SAS Server stay available [#54](https://github.com/posit-dev/positron-sas-extension/issues/54)

## 0.2.0 - 2026-10-18

### Features

- Positron 2026.10+: SAS libraries and SAS Server Files appear in the new Data Connections pane; Positron 2026.09 and earlier keep using the Connections pane [#47](https://github.com/posit-dev/positron-sas-extension/issues/47)
- "SAS Authentication" log channel for diagnosing SAS Viya sign-in
- Updated to SAS Extension for VS Code 1.21.0 (upstream main at commit 7d14ab4, tag v1.21.0)

### Bug Fixes

- Fix SAS syntax highlighting, completion and formatting: the language server crashed on startup because a bundled dependency was missing from the package [#46](https://github.com/posit-dev/positron-sas-extension/issues/46)
- Connections Pane now lists all tables of a library instead of only the first ~15; wide tables now list all columns [#45](https://github.com/posit-dev/positron-sas-extension/issues/45)
- SAS Viya sign-in: the OAuth callback URI now points at this extension instead of the upstream `sas.sas-lsp`, and the URI handler is registered before the browser opens
- Default formatter for SAS files now points to this extension (`posit.positron-sas`)
- The extension description was missing (misspelled `"description "` key in `package.json`)

## 0.1.0 - 2026-06-02

### Features

- Ability to start SAS from the "Start Session" menu (the same as starting an R or Python session) [PR#16](https://github.com/posit-dev/positron-sas-extension/pull/16]
- See all your SAS data libraries in the Connection Pane of Positron [PR#17](https://github.com/posit-dev/positron-sas-extension/pull/17)
- Full integration into Data Explorer including code export functionality [PR#18](https://github.com/posit-dev/positron-sas-extension/pull/18)
- Open sas7bdat files listed in the file browser directly in Data Explorer [PR#19)(https://github.com/posit-dev/positron-sas-extension/pull/19)
- LLM Integration with Posit(ron) Assistant for both coding assistance but also exploratory data analysis, export and summarize LLM chat as quarto document with full code included [PR#20](https://github.com/posit-dev/positron-sas-extension/pull/20)
- SAS Extension for VS Code version used: 1.19.1 (commit e954c7fa73cc4f5a7d7382b2779b3e6eeccfe656)
