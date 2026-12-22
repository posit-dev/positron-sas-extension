---
sidebar_position: 4.5
---

# Background Jobs

You can submit a SAS program as a background job, as you can with **Background Submit** in SAS Studio. The job runs in a SAS session of its own, so the SAS console stays free for other work. It keeps running when you close Positron, and its log and results stay where it ran for you to open later.

With SAS Viya, the job runs on the server in a compute server of its own. With SAS 9.4 and local SAS, the extension starts a SAS session for the job on the machine where SAS runs; see [Background jobs without SAS Viya](#background-jobs-without-sas-viya).

Use a background job for a long-running program that you don't need to watch, such as one that builds a set of analysis datasets overnight.

:::info Requirements

With SAS Viya, background jobs need a server that runs the SAS Job Execution service. If the server lacks the service, the command and the **Jobs** view don't appear.

With SAS 9.4 and local SAS, background jobs work with every connection type: local SAS (`stdio`), SAS over SSH on UNIX, Linux and Windows (`ssh`), and SAS on Windows through COM or IOM (`com`, `iom`). Saving, running and scheduling SAS jobs need SAS Viya.

:::

## Submit a background job

1. Open a SAS program in the editor. To submit only part of it, select the code.
2. Click the arrow next to the ![running person](../../../icons/light/submitSASCode.svg#gh-light-mode-only)![running person](../../../icons/dark/submitSASCode.svg#gh-dark-mode-only) icon in the upper right corner of the editor and select **Submit as Background Job**. You can also right-click in the editor, or run **SAS: Submit as Background Job** from the Command Palette.
3. A message confirms that the job is running. Click **Show Background Jobs** to see it under **Background Jobs** in the **Jobs** view.

When the job ends, a message says how it ended, with buttons to open the log and the results. You get this message for jobs you submitted in the current Positron window.

Unsaved changes in the editor are submitted as they are; you don't need to save the file first.

You can also submit a program without opening it: right-click a `.sas` file in **SAS Content** or **SAS Server**, or in the **Explorer**, and select **Submit as Background Job**. The whole file is submitted, with any unsaved changes if it is open in an editor.

### Run a SAS Studio flow as a background job

With SAS Viya you can run a SAS Studio flow (a `.flw` file) as a background job. Right-click the flow in **SAS Content** or **SAS Server**, or a `.flw` file in the **Explorer**, and select **Run Flow as Background Job**.

The extension asks the server's Studio Development service for the SAS code that SAS Studio would run for the flow, including SAS Studio's own session setup, and runs that code as a background job named after the flow. The job's log and results work as for a program. The flow isn't run by SAS Studio, so the run doesn't appear in SAS Studio's own history, and a flow with prompts or parameters runs with their defaults. If the server doesn't offer the Studio Development service, a message says so.

When a flow is open in the editor (it opens as JSON, with syntax highlighting), the arrow next to the run icon in the upper right corner also offers **Run Flow as Background Job** and **Show Generated SAS Code**. The second opens the SAS code that SAS Studio's **Generated Code** tab would show, in a SAS editor beside the flow, so you can read it, copy it, or run it in the console. Both use the text of the open editor, saved or not.

### View a flow

SAS Studio saves a flow as one long line of JSON, which is hard to read in a text editor. Two views help, and neither changes the flow's file:

- **SAS Flow Viewer** is the editor a flow opens in. It shows the flow as a diagram, and lets you change the parts described under [Edit a flow](#edit-a-flow). To see the JSON instead, select **Open as Text** at the top of the view, or use **Reopen Editor With...** > **Text Editor**; with a flow open as text, the diagram icon in the upper right corner of the editor (or **SAS: Open Flow in Viewer**) brings the view back. In **SAS Content**, **SAS Server** and the **Explorer**, right-click the flow and select **Open Flow in Viewer**. **Reopen Editor With...** > **SAS Flow Viewer** works for a file on disk too. Each swimlane is a box, and the steps sit where SAS Studio placed them, joined by their connections. Select a step to see its program code, colored like code in an editor, if it has any (a SAS or Python program step). For any other step, such as a Query, the view asks the server for the flow's generated code and shows the part that belongs to that step, as SAS Studio's **Generated Code** tab would. That needs SAS Viya; without a connection the panel offers **Show generated SAS**, which says what is missing. **Open in editor** (or a double-click on the step) opens the step's code in an editor beside the diagram, with the same colors, language server and Find as any SAS, Python or R file; the next step you open replaces it. The code of a SAS or Python program step can be changed there (see below). Generated code is read-only, and its tab says so: the name ends in "(generated, read-only)" and a comment at the top explains it. The buttons at the top run the flow as a background job, show its generated SAS code, open the formatted JSON, or return to the text. The view follows changes made in the text editor. It works without a connection; running the flow and showing its code need SAS Viya.
- **SAS: Open Flow as Formatted JSON** (in the arrow menu next to the run icon, or in the Command Palette) opens an indented copy of the flow's JSON beside it, read-only, with folding. It follows the flow as you change it.

A flow saved by SAS Studio in **SAS Content** opens in the viewer and runs as a background job like any other. It opens read-only: saving a change back to SAS Viya isn't supported yet, so change it in SAS Studio, or download it and edit the file.

The viewer shows what SAS Studio stores for a flow: step names, positions, connections, notes and the code of program steps. It doesn't show the settings of the other steps, such as a Query step's columns and filters; their generated SAS is the closest view. Steps it doesn't know are drawn as plain boxes.

### Edit a flow

Editing a flow is **experimental**. The extension has been tried on flows from SAS Viya, but not every change has been checked in SAS Studio, so open a flow you changed there before you rely on it, and keep a copy of flows that matter. In the viewer you can change a flow in these ways:

- **Move** a step by dragging it.
- **Rename** a step: select it and change its name in the panel.
- **Add** a SAS or Python program with **Add SAS Program** or **Add Python Program** at the top. The new step appears after the last step of the selected step's swimlane (the first swimlane if none is selected).
- **Connect** two program steps by dragging from the right handle of one to the left handle of the other. A program step's input takes one connection, and a connection that would make the flow loop back on itself is refused.
- **Delete** a program step, or a connection between two program steps: select it and press **Delete**, or use the button in the panel. Deleting a step deletes its connections.
- **Edit the code** of a SAS or Python program step: open it with **Open in editor**, change it, and save the file. The code goes back into the flow. The flow itself is then changed but not yet saved: save the flow as you would any file (**Ctrl+S** in the diagram or in the text). An unsaved flow can be undone with **Ctrl+Z**.

Each change edits only the part of the flow's text it concerns, so the rest of the file stays exactly as SAS Studio wrote it, and the flow is still one line if it was. The extension can't change the settings of other steps, such as a Query step, and can't add, connect or delete them; do that in SAS Studio. The steps and connections the extension adds are written the way the notebook converter writes them. Open a flow you changed in SAS Studio to check it before you rely on it. A flow in a read-only location (a file system that doesn't allow writing) opens in the viewer without these changes.

### How a background job differs from a run in the console

A background job runs in a separate SAS session, not in the session of the SAS console:

- **It does not share WORK or librefs with the console.** Datasets in your console's WORK library, and librefs and macro variables you set there, are not available to the job. Assign any libraries the program needs in the program itself, and write results you want to keep to a permanent library.
- **Its results are an HTML report, like a run in the console.** **Open Results** shows the report, with plots, in the **Viewer** (in a result panel outside Positron). It follows the **SAS: Results HTML Enabled** setting (`SAS.results.html.enabled`): with the setting off, the job's output is the plain-text listing. Jobs submitted by earlier versions keep their listing.
- **It starts a new compute server.** This takes a few seconds, so a short program finishes sooner in the console.

With SAS 9.4 and local SAS, a background job also produces an HTML report; see [Background jobs without SAS Viya](#background-jobs-without-sas-viya).

## The Jobs view

The **Jobs** view in the **SAS** view container groups your jobs in up to three lists: **Background Jobs**, **SAS Jobs** and **Schedules**. Click a group to open or close its list. The buttons of a list, such as **Refresh** or **New Schedule...**, are on its group row: hover over the row, or right-click it. **Refresh** in the view's title bar reloads every list, and **Choose Compute Context for Background Jobs...** is in its **...** menu. **SAS Jobs** and **Schedules** need SAS Viya services, so they show only when the server has them. With a SAS 9.4 or local SAS profile, which has background jobs only, the view lists them without a group.

**Background Jobs** lists the background jobs you submitted from Positron with the active connection profile, newest first, with their state, run time, and start time. Hover over a job to see its details, such as the compute context it ran in and, for a failed job, the error.

A job whose program wrote a SAS warning, such as an unresolved macro reference, shows as **Completed with warnings**. A SAS error makes the job **Failed**.

The list comes from the server, so it also shows jobs you submitted before restarting Positron or from another Positron window. Jobs that have not ended update on their own while the view is visible. Click **Load more...** at the end of the list for older jobs.

Expand a finished job to see its **Log** and its **Listing**, and click one to open it. Right-click a job for more actions:

- **Open Log**: open the SAS log. Notes, warnings, and errors are colored as in the SAS log of the console, with a SAS color theme.
- **Open Results**: open the HTML report, or the listing if the job made no HTML.
- **Open Result File...**: choose any file the job produced, such as the log as text.
- **Show Submitted Code**: open the code the job ran.
- **Run Again**: submit the same job again, with the same parameter values and in the same compute context. Without SAS Viya, the same code runs again.
- **Cancel Background Job**: stop a job that is still running. The button is also shown next to a running job.
- **Copy Job ID**: copy the ID of the job, for example for an administrator.
- **Delete Background Job**: delete the job from the server. This deletes its log and listing too. You can select several jobs and delete them together.

Logs and listings open read-only. To keep one, save it with **File > Save As**. When a job of a saved program ends, its log, listing and HTML report are also written next to the program, as `<program>.log`, `<program>.lst` and `<program>.html`, replacing earlier files of those names. See [SAS Log](../Configurations/sasLog.md#save-the-log-and-results-next-to-the-program).

## Save a program as a SAS job

To keep a program as a named SAS job that you can run again with different values, save it as a SAS job:

1. Open the SAS program in the editor.
2. Click the arrow next to the running person icon and select **Save as SAS Job...**. You can also right-click in the editor, or run **SAS: Save as SAS Job...** from the Command Palette.
3. Enter a name for the SAS job.
4. Choose where to save it in SAS Content. The list starts with the folder of the program, when there is one:
   - **Same folder as the program**, for a program you opened from the **SAS Content** view. The SAS job is saved next to the program.
   - **Same folder as last time**, for a program that you saved as a SAS job before. A file on your computer has no folder in SAS Content, so the extension remembers the folder you chose for it, and offers it the next time. It shows the folder's path as it is now. If the folder has been deleted, the entry is not shown.
   - **My Folder**.
   - **Another folder...**, to enter the path of a folder, such as `/Public/Reports`.

   If the folder already has something of that name, you can replace that SAS job or save under a free name, such as `adsl (2)`.

5. If the program reads macro variables that it does not set itself, such as `&cutoff` in `where age > &cutoff;`, choose which of them become job parameters. For each, enter a default value, or leave it empty for none. A default that is a number makes a numeric parameter.

A message confirms where the SAS job was saved. Click **Run Now** to run it.

A SAS job is the whole program, even when part of it is selected. Like any SAS job, it can also be run from the SAS Job Execution web application and scheduled in SAS Environment Manager.

## SAS Jobs

**SAS Jobs**, the second group of the **Jobs** view, lists your SAS jobs on the SAS Viya server, most recently changed first:

- the SAS jobs you saved with **Save as SAS Job...**,
- the SAS jobs you made in SAS Studio or elsewhere, and
- the SAS jobs that **Submit as Background Job** keeps for your programs in **Positron Jobs**, marked **from Submit**.

Hover over a SAS job to see its folder, its description, and its parameters with their types and defaults. Right-click a SAS job for these actions:

- **Run...**: run the SAS job as a background job. For each parameter you are asked for a value, starting from its default. A required parameter can't be left empty, and a numeric one takes a number. The button is also shown next to the SAS job.
- **Run with Defaults**: run it with the default values, without asking. If a required parameter has no default, you are asked anyway.
- **Schedule...**: run the SAS job at set times. See [Schedule a SAS job](#schedule-a-sas-job). The button is also shown next to the SAS job.
- **Show Code**: open the code of the SAS job, read-only.
- **Copy URI**: copy the URI of the SAS job, such as `/jobDefinitions/definitions/…`.
- **Delete SAS Job**: delete the SAS job from SAS Content. Background jobs already run from it, with their logs and listings, are kept. Schedules that run it stop working, so delete them too. You can select several SAS jobs and delete them together.

A run is an ordinary background job: it shows under **Background Jobs** in the **Jobs** view, and a message tells you when it ends.

Each parameter reaches the program as a macro variable. A parameter left empty is passed as an empty value, so `&name` still resolves. A SAS job that names its own compute context, as SAS jobs made in SAS Studio usually do, runs in that context; other SAS jobs run in the context set by `SAS.backgroundJobs.computeContext`.

## Schedule a SAS job

A schedule runs a SAS job at set times, with set parameter values, on the SAS Viya server. Positron does not need to be running.

1. Under **SAS Jobs** in the **Jobs** view, right-click a SAS job and select **Schedule...**. You can also click **New Schedule...** (the plus sign) on the **Schedules** group row and choose the SAS job.
2. Enter a value for each parameter, starting from its default. Every run uses these values.
3. Enter a name for the schedule.
4. Choose when it runs, and answer the questions for that choice:
   - **Every day**, **Every weekday (Monday to Friday)**: at a time of day.
   - **Every week, on chosen days**: on the days you select, at a time of day.
   - **Every month, on a chosen day**: on a day of the month, or on the last day, at a time of day.
   - **Every few hours**: every 1, 2, 3, 4, 6, 8, or 12 hours, at a minute past the hour.
   - **Every few minutes**: every 5, 6, 10, 12, 15, 20, or 30 minutes.
   - **Once**, **On several dates**: on the dates you enter, at a time of day.

Times are in the time zone of your computer, which the schedule keeps. A message confirms the schedule and says when it runs next. A time that has already passed can't be scheduled.

Each run is an ordinary background job: it shows under **Background Jobs** in the **Jobs** view, with its log and listing. A SAS job that names its own compute context runs in it; others run in the context set by `SAS.backgroundJobs.computeContext` when you create the schedule.

## Schedules

**Schedules**, the third group of the **Jobs** view, lists the schedules you created in Positron, most recently changed first, with when each runs, such as _Weekdays at 06:30_. A disabled schedule is marked **disabled**. Hover over a schedule to see its SAS job, the parameter values it passes, its time zone, its next runs, and when it last ran and whether that run started.

Right-click a schedule for these actions:

- **Run Now**: run the SAS job now, with the schedule's values. The button is also shown next to the schedule.
- **Disable Schedule** and **Enable Schedule**: stop the schedule from running, and start it again. A schedule with no runs left, such as a one-time schedule whose time has passed, can't be enabled again; create a new one.
- **Copy Schedule ID**: copy the ID of the schedule, for example for an administrator.
- **Delete Schedule**: delete the schedule. The SAS job and the background jobs it ran are kept. You can select several schedules and delete them together.

:::info note

The schedules are in the SAS Viya Scheduler, which also runs schedules made in SAS Environment Manager. **Schedules** lists only the schedules created in Positron.

:::

## Where background jobs are stored

When you submit a whole program, the extension stores it as a SAS job in a **Positron Jobs** folder in your **My Folder** in SAS Content. Later submits of the same program reuse and update that SAS job instead of making a new one each time. If a SAS job of the same name is already in the folder, the new one gets a number, such as `adsl (2)`. Like any SAS job, it can be run from the SAS Job Execution web application or scheduled in SAS Environment Manager. You can delete these SAS jobs in SAS Content when you no longer need them.

### Finding a SAS job in SAS Content

A SAS job isn't a file. SAS Content holds it as a job definition, in the folder it was saved in, such as **My Folder** > **Positron Jobs**. The **SAS Content** view in the SAS sidebar lists files and folders only, so you see the **Positron Jobs** folder there, but not the SAS jobs in it. To find a SAS job:

- In Positron, open **SAS Jobs** in the **Jobs** view. It lists every SAS job you can see, wherever it is saved. Hover over one to see its folder.
- In SAS Environment Manager, open the folder under **Content**. SAS jobs appear there as job definitions.

To delete a SAS job, use SAS Environment Manager or another SAS web application that shows SAS Content.

A selection, or a program that has never been saved, is submitted once without a SAS job in SAS Content.

The server deletes a finished background job, with its log and listing, after the time set in `SAS.backgroundJobs.keepResultsFor`, seven days by default. The SAS jobs in the **Positron Jobs** folder are not deleted.

## Background jobs without SAS Viya

With a SAS 9.4 or local SAS profile, the extension runs each background job as a SAS session of its own, on the machine where the profile's SAS runs. You submit, open and cancel jobs the same way as with SAS Viya, in the same **Jobs** view, which then lists the background jobs without a group.

| Connection type                        | How the job runs                                                                                                                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local SAS (`stdio`), macOS and Linux   | SAS in batch mode (`-sysin`), started with the profile's `saspath`, `sasOptions` and `autoExec`.                                                                                                                        |
| SSH to UNIX or Linux (`ssh`)           | SAS in batch mode on the server, started with the profile's `saspath` and `sasOptions`. It keeps running when the SSH connection drops.                                                                                 |
| SSH to Windows (`ssh`)                 | A PowerShell process on the server holds a SAS session through COM or IOM, as the profile's `windowsProtocol` says, and writes the log and results to the job's folder. It keeps running when the SSH connection drops. |
| COM and IOM (`com`, `iom`), on Windows | The same, with PowerShell on the machine where Positron runs.                                                                                                                                                           |

Each job has a folder, `.positron-sas/jobs/<job id>` in your home folder on that machine (`%USERPROFILE%` on Windows). It holds the submitted code, the log (`job.log`), the listing (`job.lst`), the ODS HTML5 report (`results.html`), and the job's state. The folder is the only record of the job, so the view shows jobs submitted from other Positron windows, and from before a restart, for the same machine and user.

Compared with SAS Viya:

- **Results include HTML.** **Open Results** opens the job's ODS HTML5 report in the **Viewer**, as the console shows it, when the program wrote one, and the listing otherwise. Both are in the job's expanded list.
- **The SAS exit code gives the state.** A job that ended with warnings is **Completed with warnings**, and one that ended with errors is **Failed**, as SAS reports them in batch mode. A job whose SAS process was stopped outside Positron, for example by a restart of the machine, shows as **Failed** with a note that it ended without an exit code.
- **Cancel stops SAS.** In batch mode, SAS gets a signal to end, and is stopped after 10 seconds if it hasn't. On Windows, the runner cancels the run in its SAS session and then ends the session.
- **There are no SAS jobs or schedules.** **Save as SAS Job...**, SAS jobs and schedules need SAS Viya, so the **Jobs** view lists the background jobs without a group.
- **Old jobs are removed.** When Positron first lists the jobs of a profile, it deletes the folders of jobs that ended longer ago than `SAS.backgroundJobs.keepResultsFor`.

With an IOM profile, or SSH to Windows with `"windowsProtocol": "iom"`, the job needs your SAS password. The password the SAS console stored for the profile is used, or you are asked for it. It is passed to the job in a file in the job's folder, which the job deletes once it has read it.

:::caution SAS on Windows

Background jobs on Windows haven't been tested against SAS 9.4 yet. Windows must allow the connection's user to start a process through Windows Management (`Win32_Process.Create`), which is how the job keeps running after Positron or the SSH connection closes. For SSH to Windows, the probe script in [Check the server](../Configurations/Profiles/sas9ssh.md#check-the-server) checks this: run it twice, a minute apart.

:::

## Settings

| Setting                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SAS.backgroundJobs.computeContext` | The SAS Viya compute context that background jobs run in. When empty, background jobs use the `context` of the active connection profile, or `SAS Job Execution compute context`, the same as runs in the console. The compute context button of a SAS Viya console sets the profile's `context`. If the context is not found on the server, you are asked to choose one. You can also choose one with **SAS: Choose Compute Context for Background Jobs...** in the Command Palette or in the **...** menu of the **Jobs** view. |
| `SAS.backgroundJobs.keepResultsFor` | How long the server keeps a finished background job, as an ISO-8601 duration, such as `P7D` (seven days, the default) or `PT12H` (twelve hours). When it expires, the server deletes the job together with its log and listing. Without SAS Viya, the extension deletes job folders that ended longer ago, in whole days.                                                                                                                                                                                                         |
