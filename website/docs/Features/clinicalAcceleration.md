---
sidebar_position: 10
---

# SAS Clinical Acceleration

SAS Clinical Acceleration stores clinical study files in a controlled repository on a SAS Viya server. The Positron SAS extension adds views to their own **Clinical Acceleration** sidebar, next to the **SAS** one in the activity bar, so that you can browse the repository, work on files in your own workspace, check them back in, and run clinical jobs.

The **Clinical Acceleration** icon appears in the activity bar, and the views with it, when the active SAS profile is a SAS Viya profile, you are signed in, and the server runs the Clinical Repository service. The extension finds the service on its own and uses your SAS Viya sign-in, so there is nothing to configure.

The [SAS Clinical Acceleration demo video](../videos.mdx#clinical-acceleration) shows a check-out, edit, and check-in round trip, a clinical job run, and its manifest report.

## The views

- **Clinical Repository**: the shared store. Files open read-only.
- **Clinical Repository Search** (collapsed at first): the items your last repository search found.
- **Clinical Workspace**: your own area on the server. Files open for editing, and saving a file saves it to your workspace.
- **Clinical Jobs**: two groups. **Runs** lists your clinical job runs and what each run used and wrote, and **Schedules** your schedules that run clinical jobs at set times. Click a group to open or close it.

**Clinical Jobs** appears when the server also runs SAS Clinical Job Management.
- **Clinical Repository Properties** (collapsed at first): the details of the item you select in the **Clinical Repository** view.
- **Clinical Version History** (collapsed at first): the versions of the file you select in the **Clinical Repository** view.

To refresh the **Clinical Repository** view and detect the service again, click **Refresh** in the title bar of the view.

![The Clinical Acceleration side bar in Positron. The Clinical Repository view shows the PositDemo organization with the SAS-Demo study and its data, outputs, and programs folders. In programs, test.cjob and test.cmnf are marked Signed, and test.sas is selected. Below the collapsed Search, Workspace, Jobs, Schedules, and Properties views, the Clinical Version History view lists version 1.1, "Add outcome summary by treatment group", and version 1.0, "Starter program". The editor shows test.sas read-only, and the Viewer shows SAS output from the SAS Viya console.](/images/clinical/ca-version-history.png)

*The Clinical Acceleration views with a study in the Clinical Repository. Selecting `test.sas` shows its two versions.*

## Browse the repository

Expand folders in the **Clinical Repository** view and click a file to open it read-only. Organizations and business units appear as top-level items, with their studies and other contexts inside. [Administrators](#administer-the-repository) create, rename and delete them.

Right-click an item to see the actions you can use. The extension shows an action that changes an item only where you have write permission.

- **New Folder**: create a folder in the selected folder.
- **Rename**: rename a file or folder.
- **Delete**: move the selected items to the recycle bin of the Clinical Repository. You can restore them with the Manage Data Repository application of SAS Clinical Acceleration. Contexts such as studies and organizations are not deleted this way: see [Delete a context](#delete-a-context).
- **Upload** and **Upload and Expand**: add files to a folder. **Upload and Expand** unpacks a zip file into the folder.
- **Download**: save the selected items to your computer. A folder or a selection of several items arrives as a zip file.
- **Copy Path**: copy the repository path of the selected items.

An upload asks for an optional comment and an optional version. Leave the version empty to upload without versioning, which works without any special privilege. Enter a version such as `1.0` to create a versioned file. You can also enter `MAJOR` or `MINOR` to raise the version of a file that is already versioned.

## Search the repository

To find items in the repository:

1. Select **Search Repository** (the magnifying glass) in the title bar of the **Clinical Repository** view, or right-click a folder and select **Search in This Folder...**.
2. Enter the name of the item, or leave it empty for any name. `*` matches any characters and `?` one character; case is ignored. For example, `*2021*` finds every item with 2021 in its name, and `adsl*` finds `adsl.sas` and `ADSL.xpt`. Without a wildcard, the whole name must match.
3. Select where to search: anywhere, the selected folder, a folder you choose, or a path you enter. Subfolders are always included.
4. Enter text to find in the files, or leave it empty. Words match files that contain any of them; join them with `AND` to require all of them, and put a phrase in double quotes. With text, only files are found.
5. Optionally narrow the search: only files, only folders and contexts, items you own, files you have checked out, signed files, or items modified in the last 7 or 30 days. Then press **Enter**.

The results appear in the **Clinical Repository Search** view, with the folder of each item. Results work like items in the **Clinical Repository** view: click a file to open it, expand a folder, and right-click an item for the same actions, such as **Check out to Workspace** or **Show Audit History**. Select an item to see its properties and versions. **Reveal in Clinical Repository** shows the item in the **Clinical Repository** view.

A search lists at most 500 items. When more match, the view says so: narrow the search. Use **Edit Search...**, **Refresh Search** and **Clear Search** in the title bar of the view to change, repeat or remove the search. The search runs again when the repository is refreshed.

![The Search Repository prompt at the top of the Positron window, step 1 of 4, with the name pattern *.sas entered. The help text says that * matches any characters and ? one character, that case is ignored, and that an empty name matches any name.](/images/clinical/ca-search-prompt.png)

*The first step of Search Repository: a name pattern with wildcards.*

![The Clinical Repository Search view under the repository tree, titled with the search *.sas. It says 7 items found and lists SAS programs such as extra.sas and prog.sas, each with the folder it is in.](/images/clinical/ca-search.png)

*The results of the search, with the folder of each item. They have the same actions as items in the Clinical Repository view.*

You see only the items you have permission to read.

## Work in your workspace

Your workspace is a private area on the server. Files in the repository stay unchanged until you check in your changes from the workspace.

### Get files into the workspace

Right-click an item in the **Clinical Repository** view and use one of these actions:

- **Check out to Workspace > With Content**: reserve the file for yourself and copy its content to the workspace.
- **Check out to Workspace > Without Content**: reserve the file without copying its content to the workspace.
- **Copy to Workspace > Copy Latest Version**: copy the current version of a file without reserving it. On a folder, the action is **Copy Folder** and copies the files in it.
- **Copy to Workspace > Copy Folder Structure**: copy the folders, with their subfolders, but not the files.

To copy an older version, right-click it in the **Clinical Version History** view and select **Copy to Workspace**.

A checked-out file has a **CO** badge in both the **Clinical Repository** and **Clinical Workspace** views. The badge is highlighted for your own check-outs and dimmed for check-outs by other users. Point to the badge to see who has the file.

### Edit and organize files

Click a file in the **Clinical Workspace** view to edit it. Save the file as usual to send the changes to your workspace. Right-click a file or folder for these actions:

- **New File** and **New Folder**: create an item in the selected folder. Without a selection, the item goes to the top level of the workspace.
- **Rename**: rename an item. The extension closes the open editors of the item, and reopens a renamed file.
- **Delete**: remove the selected items from your workspace. This does not change the repository.
- **Upload**, **Upload and Expand**, and **Download**: move files between your computer and the workspace.
- **Copy Path**: copy the workspace path of the selected items.

### Check in

When your changes are ready, right-click a file or folder in the **Clinical Workspace** view and select **Check In**. For a folder, the extension checks in every eligible file in it. The extension asks only the questions that apply to your files:

1. For files that are new to the repository, whether to enable versioning, and the first version.
2. For files that you checked out without versioning, the same two questions.
3. For files that are already versioned, whether to raise the **Major** or **Minor** version.
4. An optional comment.

Select **Undo Check out** to give up your changes to a checked-out file. Only the person who checked out a file can check it in or undo the check-out.

A copy from **Copy to Workspace** cannot replace a file that is already in the repository, because only a check-out lets you add a version. When you try, the extension says which files it left out and why: a copy that is not checked out to you, or a file checked out by someone else. To check in a changed copy, check the file out first with **Check out to Workspace > Without Content**, which leaves your workspace file as it is. The **SAS Clinical Repository** output channel lists every file that was left out.

## Versions

Select a versioned file in the **Clinical Repository** view and the **Clinical Version History** view lists its versions, newest first. Point to a version to see who created it, when, its size, and its comment.

Click a version to open it read-only. Right-click a version to download it, compare it, or copy it to your workspace.

To turn versioning on or off for a file, right-click it in the **Clinical Repository** view and select **Enable Versioning** or **Disable Versioning**. Changing versioning needs a versioning privilege on the server. The extension stops and tells you when the server reports that you have no such privilege.

The **Clinical Repository Properties** view shows the details of the selected item. For a file, it lists the size, the lock state, the version, whether the file is signed, the check-out state, and whether the copy of the file in your workspace is in sync with the repository.

For files and folders, it also lists **Your permissions**, the permissions the server grants you on the item, such as `READ` and `WRITE`, and **Your versioning privileges**. They explain a missing action: without `WRITE` on a file, for example, **Check out to Workspace** is not offered. Permissions can differ between folders, and adding new files to a folder is not the same as changing a file that is already there.

![The Clinical Repository Properties view for test.sas, with the other views collapsed. It lists the name, location, type, owner, creator, creation and modification dates, size, lock status Unlocked, version status Versioned, version 1.1, signatures Not signed, check-out status Not checked out, workspace file status Synced, your permissions READ, DELETE, WRITE, and your versioning privileges, starting with Enable versioning and Manage versions.](/images/clinical/ca-properties.png)

*The properties of a versioned SAS program, including the permissions and versioning privileges the server grants you.*

## Signatures

Files in SAS Clinical Acceleration can carry electronic signatures. A signature records who signed the file, when, in which role, and for which reason. Signing a file states your approval of or agreement with the file in the repository. It is an electronic signature, recorded in the audit history, and can't be removed.

### Link an authenticator app

The PIN that signs files comes from an authenticator app on your mobile device. To link the app to your account:

1. Run **SAS Clinical Acceleration: Set Up Signing (Authenticator App)...** from the Command Palette, or select it in the **...** menu of the **Clinical Repository** view.
2. Select **Generate QR Code**. The **Enable Signatures** tab shows a QR code.
3. In the authenticator app, add an account and scan the code. The app then shows PINs for SAS Clinical Acceleration Repository.
4. Close the tab. The QR code isn't kept, and the tab closes on its own after 10 minutes.

:::warning

Each new QR code replaces your signing key. If you linked an app before, its PINs stop working, and you need to scan the new code. To use a new mobile device, generate a new code.

:::

The QR code holds the secret behind your PINs. It appears only in its own tab, not in the Viewer, so Posit Assistant can't read it, and it isn't logged or saved. You can also link the app in SAS Clinical Acceleration Repository: open your user **Settings**, then select **Generate a new QR code** under **Enable Signatures**.

### Sign files

Before you sign for the first time:

- You need the **Sign Files** privilege and read access to the files. An administrator grants the privilege in SAS Clinical Acceleration Repository.
- Link an authenticator app on your mobile device, such as Microsoft Authenticator or Google Authenticator. See [Link an authenticator app](#link-an-authenticator-app).

To sign files:

1. In the **Clinical Repository** view, right-click one or more files, or a folder to sign all the files in it, and select **Sign Files...**.
2. If you selected a folder or several files, clear the check box of any file you don't want to sign, and press **Enter**.
3. Select the reason for your signature, then your signatory role. An administrator sets the reasons and roles on the server.
4. Enter a comment. A comment is optional, but best practice: it appears in the audit record.
5. Read the confirmation, which names the files, and select **Sign**.
6. Enter the current PIN from your authenticator app.

If the server refuses the signature, for example because the PIN has expired, select **Retry with a New PIN** to enter a new one; the other choices are kept. If you haven't linked an app yet, select **Set Up Authenticator...** instead, scan the QR code, and enter a PIN from the app. After signing one file, select **Show Signature History** in the message to see the new signature.

:::info note

SAS Clinical Acceleration doesn't sign files that are checked out or that are in a closed context. **Sign Files...** is not offered for checked-out files, and leaves them out when you sign a folder. At most 500 files are signed at a time.

:::

### Signature history

The **Clinical Repository** view marks a file whose latest version is signed with **Signed**. In the **Clinical Version History** view, a signed version shows **Signed** before its comment. The **Signatures** row of the **Clinical Repository Properties** view tells whether the latest version, earlier versions, or both are signed.

To see the signatures of a file:

1. Right-click the file in the **Clinical Repository** view, or a signed version in the **Clinical Version History** view.
2. Select **Show Signature History**.

The signature history opens in the Viewer. It lists each signature, newest first, with the date, the signer, the role, the reason, and, for a versioned file, the version. For a versioned file, SAS Clinical Acceleration lists the signatures of the latest version; to see those of an earlier version, right-click that version in the **Clinical Version History** view. Click the file name in the report to open the file or version.

To save the signature history, select **Export Signature History...** and choose **HTML** for the report or **CSV** for a spreadsheet.

**Show Signature History** is offered only for files that have been signed at least once.

![The Viewer, maximized, with the report Signature History: test.cjob. It lists the file, its location /PositDemo/SAS-Demo/programs/test.cjob, and the signing status Signed. The Signatures table, for the latest version, has one signature with the date signed, the signer, the role Approver, the reason Approve, version 1.0, and the comment ok.](/images/clinical/ca-signature-history.png)

*The signature history of a signed clinical job file.*

## Audit history

SAS Clinical Acceleration keeps an audit record of every significant action, such as creating, checking in, downloading, or signing a file, and changing permissions. Each record names the action, the item, who acted on it, and when.

To see what was done to a file or folder, right-click it in the **Clinical Repository** view and select **Show Audit History**. For a folder, the history includes the items in it and in its subfolders.

To search the audit history:

1. In the title bar of the **Clinical Repository** view, select **More Actions** (**...**), then **Search Audit History...**. The command is also in the Command Palette.
2. Enter the name of the item, or leave it empty for any name. `*` matches any characters and `?` one character; case is ignored. For example, `adsl*` finds `adsl.sas` and `ADSL.xpt`.
3. Select where the items are: anywhere, a folder you choose, or a path you enter. A folder includes its subfolders.
4. Select the actions to find, such as **Checked in**, or none for any action.
5. Select the modes to find (**User**, **Administrative**, or **System**), or none for any mode.
6. Select the period: the last 24 hours, 7, 30, or 90 days, any time, or a custom range of days.

The audit history opens in the Viewer, newest first. Each record shows the date, who acted, the action, the type and name of the item, its location, and the mode. The **Changes** column lists what changed, such as the new permissions of a user, for the first 100 records. Click a file name to open the file.

A report lists at most 1,000 records. When more match, narrow the search, for example to a shorter period. To save the last audit history, select **Export Audit History...** in the same menu, and choose **HTML** for the report or **CSV** for a spreadsheet.

![The Viewer, maximized, with the report Audit History: test.sas. It shows the item searched for, /PositDemo/SAS-Demo/programs/test.sas, and the audit records, newest first, in a table with the columns Date, Acted on by, Action, Object, Name, Location, Mode, and Changes. Each record is a download of the file, and its changes list the version, the file source Repository, the destination IP, and the client used.](/images/clinical/ca-audit-history.png)

*The audit history of a SAS program in the Viewer. A user who is not an administrator sees only their own actions.*

:::info note

SAS Clinical Acceleration lists administrators the actions of all users, and other users only their own actions, as in the Audit History page of SAS Clinical Acceleration Repository.

:::

## Compare files and versions

You can compare any two files or versions from the repository, your workspace, and the version history.

1. Right-click the first file or version and select **Select for Compare**.
2. Right-click the second one and select **Compare with Selected**.

To compare two items in the same view, select both, right-click one of them, and select **Compare Selected**.

In Positron, two `.sas7bdat` or `.xpt` files compare as datasets: the extension runs `PROC COMPARE` in the SAS console instead of showing a text diff. See [Comparing Datasets](./compareDatasets.md).

![A diff editor titled test.sas (v1.0) ↔ test.sas (v1.1). Both versions are the same up to line 51. Version 1.1 adds lines 52 to 57, highlighted in green: a comment "Summary of the outcome by treatment group" and a PROC MEANS step on demo.large_study_data with class treatment_group and var outcome.](/images/clinical/ca-compare.png)

*Two versions of `test.sas` compared side by side. Version 1.1 adds a PROC MEANS step.*

## Run programs and open datasets

Open a `.sas` file from the **Clinical Workspace** or **Clinical Repository** view and run it as you run any SAS program. The program runs in the SAS console session of the active profile. Running a program does not write its results to your workspace, and SAS Clinical Acceleration keeps no record of the run. To keep a result file, save it on your computer and upload it. To run a program with a record of its inputs and outputs, run it as a clinical job, as described in [Run a program as a clinical job](#run-a-program-as-a-clinical-job).

A `.sas7bdat` or `.xpt` file from the **Clinical Repository** or **Clinical Workspace** view opens in the Data Explorer. The extension copies the file into the WORK library of the SAS session first, so a SAS session must be running. See [Positron SAS Extension Features](./positron.md) for more about the Data Explorer.

## Run clinical jobs

A clinical job is a `.cjob` file that lists SAS programs to run, in order, and the parameters they take. A job in the repository can also list the repository files it reads and where its outputs are checked in. SAS Clinical Acceleration runs the job on the server and writes a manifest (a `.cmnf` file) next to it. The manifest is the audit record of the run: which programs ran and how they ended, the parameter values, and every file the run read and wrote, with its version.

To run a job:

1. Right-click a `.cjob` file in the **Clinical Workspace** or **Clinical Repository** view and select **Run Clinical Job**. With a `.cjob` file open in the editor, you can also click **Run Clinical Job** in the editor title bar.
2. Enter a value for each parameter of the job. The prompts start with the default values of the job. For a file or folder parameter, pick the file or folder from the view the job is in.
3. A notification shows the state of the run. To cancel the run, click **Cancel** in the notification.

When the run ends, a notification says how it ended, with buttons to open the log, the results, and the manifest report. A job writes its log (`.log`), listing (`.lst`), and manifest next to the job file unless the job names other locations.

### Run a program as a clinical job

To run a single `.sas` program from your workspace as a clinical job, right-click it in the **Clinical Workspace** view and select **Run as Clinical Job**. With the program open in the editor, you can also select **Run as Clinical Job** from the **Run** menu in the editor title bar or from the context menu of the editor.

The first time, the extension creates a job with the name of the program next to it, such as `adsl.cjob` for `adsl.sas`, and runs it. Later runs reuse that job. Unsaved changes in the editor are saved first, because the job runs the file on the server. If a job of that name already exists and runs other programs, you can create a new job, such as `adsl-2.cjob`, or replace the existing one.

The job and its log, listing and manifest are written to your workspace. To keep a record in the repository, check in the job and the program, and run the job from the **Clinical Repository** view.

### Run and populate a job

A job run from the repository runs in a transient workspace that holds only the files and folders listed in the job's Publish Setup (**Repository runs** in the job editor) and its file and folder parameters. If a program reads a dataset that is not listed there, the repository run fails, even when the same job runs in your workspace.

**Run and Populate** fills that list for you. It runs a job from your workspace and, when the run succeeds, rewrites the job:

- **Publish Setup** is replaced: every file the programs read becomes an input file, and every folder they write to becomes an input folder.
- All check-in locations are removed. Add the ones you need again in the job editor.
- The programs, parameters, and description do not change.

If the run does not succeed, the job is not changed.

1. Right-click a `.cjob` file in the **Clinical Workspace** view and select **Run and Populate Clinical Job...**. In the job editor, click **Run and Populate...**. Unsaved changes are saved first.
2. Select how paths are written: **Use Relative Paths** (`./` and `../` from the job's folder, so the job still works when it is copied to a folder with the same structure) or **Use Absolute Paths** (from the root of the workspace).
3. Enter the parameter values, as for a normal run.

When the run ends, a notification says how many files and folders Publish Setup lists, and the job editor shows the new settings. **Run and Populate** works only on jobs in your workspace: SAS Clinical Acceleration does not offer it for jobs in the repository.

### Test a job

A job that runs in your workspace can still fail from the repository, because its programs, inputs, or output locations exist only in your workspace. **Test Clinical Job...** finds this out before you check the job in. It runs a job from your workspace as if it ran from the repository: the programs and input files are read from their locations in the repository, and the output locations must exist there.

1. Right-click a `.cjob` file in the **Clinical Workspace** view and select **Test Clinical Job...**. In the job editor, click **Test...**. Unsaved changes are saved first.
2. Enter the parameter values. File and folder parameters name locations in the repository, so you pick them in the repository.

A test writes only the log, the listing, and the manifest, to the job's output locations in your workspace. They show what a repository run would report, including the outputs it would check in. Nothing is checked in and no audit record is created. A test cannot find every problem: a check-in can still fail, for example without write permission on an output folder or without the privilege to version new files.

### Create and edit jobs

A `.cjob` file opens in the clinical job editor, a form with these sections:

- **General**: the description of the job.
- **Programs**: the programs the job runs, in order. Click **Add Program...** to pick a program, use the arrows to change the order, and click **Open** to open a program. Leave **Version** empty to run the latest version of a program.
- **Parameters**: the values asked for when the job runs. The programs see them as macro variables, so a name must be a valid SAS name. Each parameter has a type (text, masked text, number, date, file, or folder) and an optional default.
- **Output locations**: the folders for the log, the results, and the manifest. `./` is the folder of the job.
- **Repository runs**: the repository files and folders the job reads, and how its outputs are checked in. These settings apply only when the job runs from the **Clinical Repository** view.

Paths of programs and output locations are stored relative to the job, as SAS Clinical Acceleration stores them. The editor checks the job as you edit it and lists problems, such as a job without programs or an invalid parameter name, above the form.

Save the job as you save any file. Undo and redo work as in a text editor. Click **Run** to save and run the job, **Test...** to try it as a repository run (see [Test a job](#test-a-job)), **Run and Populate...** to fill its Publish Setup from a run (see [Run and populate a job](#run-and-populate-a-job)), or **Open as JSON** to edit the file as text.

To create a job, right-click a folder in the **Clinical Workspace** view, select **New Clinical Job...**, and enter a name. The job opens in the editor.

Jobs in the **Clinical Repository** view open read-only. To change one, copy it or check it out to your workspace.

![The clinical job editor for test.cjob. Above the form are the buttons Run, Test..., Run and Populate..., Schedule..., and Open as JSON. The form has a General section with an empty description, a Programs section listing ./test.sas at the latest version with Open and arrow buttons, a Parameters section with an Add Parameter button, and Output locations for the log, the results, and the manifest, each ./ with a Browse button.](/images/clinical/ca-job-editor.png)

*A clinical job open in the clinical job editor.*

### The Clinical Jobs view

The **Clinical Jobs** view has two groups, **Runs** and **Schedules**. The buttons of each group, such as **Refresh**, are on its group row: hover over the row, or right-click it. **Refresh** in the view's title bar reloads both. **Runs** lists your runs, newest first, with their state. Runs other than a normal run are marked with their kind: **Test**, **Run and populate** (with or without relative paths), or **Scheduled**. Runs that have not ended update on their own while the view is visible. Click **Load more...** at the end of the list for older runs.

Expand a run to see its manifest:

- **Programs**: each program with its result (such as successful, warnings, or errors) and run time.
- **Parameters**: the values the run used.
- **Inputs** and **Outputs**: the files the run read and wrote. Hover over a file to see its path, version, size and checksum (MD5, repository files only).
- **Logs** and **Results**: the log and listing of the run.
- **Check-in failures**: outputs of a repository job that were not checked in.

Click a file to open it. A versioned repository file opens at the version the run used.

Right-click a run for more actions:

- **Show Manifest Report** and **Export Manifest...**: show or save the manifest report, described in the next section.
- **Open Log** and **Open Results**: open the log or the results of the run.
- **Open Job**: open the job file.
- **Run Again**: run the job again with the same parameter values, without prompts. A test runs again as a test, and Run and populate again as Run and populate.
- **Cancel Run**: cancel a run that has not ended.
- **Copy Run ID**: copy the ID of the run, for example for an administrator.
- **Remove from List**: hide the run in Positron. You can select several runs and remove them together.

To hide every finished run, click **Clear Finished Runs** on the **Runs** group row. Runs that are still going stay in the list. Hidden runs are hidden only in Positron, for your user on that server: the run history on the server, with its manifests, stays as it is. To see hidden runs again, click **Show Hidden Runs** on the **Runs** group row; they are marked as hidden, and **Restore to List** brings one back. **Restore All Hidden Runs** is in the menu that opens when you right-click the **Runs** group row.

![The Clinical Jobs view. The newest run, test.cjob, Completed successful, is expanded and shows Programs 1, Inputs 2, Outputs 3, Logs 1, and Results 1. Older runs follow, such as a Run and populate run with relative paths and a Test run of test2.cjob, all completed successfully, and a failed run of probe.cjob.](/images/clinical/ca-jobs-view.png)

*The Clinical Jobs view with a finished run expanded to show what it used and wrote.*

:::info note

A run of a repository job checks its outputs in to the repository. If an output file is checked out, or you lack write permission for its folder, the run ends with a check-in error, and **Check-in failures** lists the files. The outputs of a workspace job stay in your workspace.

:::

### Schedule jobs

A schedule runs a job at set times, with set parameter values, under your user. To create one:

1. Right-click a `.cjob` file in the **Clinical Workspace** or **Clinical Repository** view and select **New Schedule...**. You can also click **Schedule...** in the clinical job editor, or **New Schedule** (the plus sign) on the **Schedules** group row of the **Clinical Jobs** view and pick the job.
2. Enter a name for the schedule.
3. Select when the job runs, and answer the questions for that choice:
   - **Once** or **On several dates**: the dates and the time of day.
   - **Every few minutes** or **Hourly**: the interval, and for hourly runs the minute of the hour.
   - **Daily** or **Weekly**: the interval in days or weeks, the days of the week for weekly runs, and the time of day.
   - **Monthly** or **Yearly**: the month for yearly runs, either a day of the month (such as the 15th) or a weekday (such as the first Monday), and the time of day. Monthly runs also take an interval in months.
4. For repeated runs, enter the first day and when the schedule ends: never, on a date, or after a number of runs.
5. Confirm the time zone. It defaults to the time zone of your computer.
6. Enter the parameter values of the job.

![The first step of scheduling a job: a prompt titled Schedule test.cjob asks for the name of the schedule. The Clinical Job Schedules view in the side bar says No clinical job schedules.](/images/clinical/ca-new-schedule.png)

*Scheduling a job starts with the name of the schedule.*

A notification shows the next run. **Schedules** in the **Clinical Jobs** view lists your schedules with when they run. Expand a schedule to see its job, its parameter values, and its next runs, as the server calculates them.

Right-click a schedule for more actions:

- **Run Now**: run the job now with the parameter values of the schedule. The run appears under **Runs** in the **Clinical Jobs** view.
- **Edit Schedule...**: change the name, the times, the time zone, or the parameter values. The questions start with the current values.
- **Disable Schedule** and **Enable Schedule**: stop and resume the runs without deleting the schedule.
- **Delete Schedule...**: delete the schedule. The job itself is kept.
- **Copy Schedule ID**: copy the ID of the schedule.

A schedule whose job was deleted, or that you can no longer read, is marked with a warning.

The view lists the schedules that run as you. To see the schedules of all users that the server shows you, click **Show All Users' Schedules** on the **Schedules** group row, which then says **All users**. Other users' schedules are marked with their owner, and you can only copy their ID. Click **Show My Schedules** to go back.

### The manifest report

The manifest report shows the manifest of a run as one page, for review or for a quality check. It lists the job, how the run ended, who ran it and when, the parameter values, the programs with their results and run times, and each input and output file with its version, size, modification time, and MD5 checksum. For a repository job, it also shows how outputs are checked in and which outputs failed to check in. The check-in locations come from the run's `.cmnf` file when the server's copy of the manifest lists none (version 0.6.2 or later; earlier versions showed **None**).

To show the report, do one of the following:

- Click **Show Manifest Report** on a run under **Runs** in the **Clinical Jobs** view.
- Click **Show Manifest** in the notification at the end of a run.
- Right-click a `.cmnf` file in the **Clinical Workspace** or **Clinical Repository** view and select **Show Manifest Report**.

![The Viewer, maximized, with the report Clinical job manifest: test.cjob. The Summary lists the job /PositDemo/SAS-Demo/programs/test.cjob from the repository at version 1.0, the state Completed successful, the run ID, who submitted and ran it and when, the total time of 3.09 seconds, and the manifest file test.cmnf. Below are the parameters (none), the program test.sas at version 1.1 with its result Successful and its MD5 checksum, the input large_study_data.sas7bdat at version 1.0 with its size, modification time, and MD5 checksum, and an external input from SASHELP.](/images/clinical/ca-manifest-report.png)

*The manifest report of a repository run: the exact versions and checksums of the program and the data it read.*

In Positron, the report opens in the Viewer, where Posit Assistant can read it. Click a path in the report to open that file. A versioned repository file opens at the version the run used. Ask the Assistant, for example, which version of a dataset a run read.

To save the report, select **Export Manifest...** in the same places. Save it as an `.html` file for the report, or as a `.json` file for the manifest as the server returns it, with the check-in locations from the `.cmnf` file added where the server left them out. The paths in an exported report are not links.

:::info note

The server returns the manifest of a run only while its `.cmnf` file is unchanged. The next run of the same job overwrites that file, so the report of the earlier run is no longer available. Export the report of a run to keep it.

:::

## Administer the repository

Some actions are for administrators of SAS Clinical Acceleration, meaning members of the `ClinicalAdministrators` group. The extension reads that from your SAS Viya sign-in and shows these actions only to administrators. Other actions on contexts (organizations, business units, projects, studies and so on) depend on the privileges that roles give you in that context, and the extension shows them to anyone who can write there. In both cases the server decides: if it refuses an action, the message says why.

An administrator can also change the members, roles and permissions of an organization or business unit that they do not own and hold no role in. The extension tries the change as it is, and when the server refuses it, repeats it in administrator mode, which is only available for those top-level contexts.

### Create a context

Administrators see **New Context...** in the title bar of the **Clinical Repository** view. It creates an organization or a business unit at the top level. To create a context inside another one, right-click the context and select **New Context...**. The extension offers only the kinds that the server allows there. In a standard installation, an organization holds projects, and a project holds analyses. A business unit holds therapeutic areas and drugs, a drug holds indications, an indication holds studies, and a study holds deliveries. Folders and files can go in any of them with **New Folder** and **Upload**.

A new context has no roles, so nobody has privileges in it yet: the person who created it owns it, but cannot, for example, close it. The message that follows the creation offers **Add a Manager Role**, which creates a role named Manager with every privilege and adds you to it. You can also do this later: right-click the context and select **Add a Manager Role...**, or work with [roles and groups](#roles-and-groups).

### Rename a context

Administrators can rename organizations and business units with **Rename...**. Other contexts are renamed like folders.

### Close and reopen a context

Projects, analyses, studies and deliveries have a state. Right-click one and select **Close Context...** to close it, or **Reopen Context...** to open it again. A closed context shows **Closed** next to its name, and its contents can't be changed. You need the **Manage State** privilege, which a role in the context gives you.

Closing a context also closes the contexts inside it. When you reopen one, the extension asks whether to reopen the contexts inside it too. If you reopen only the context itself, the ones inside stay closed, and a closed context inside blocks deleting the context around it.

### See who has access

Select a context to see its access in the **Clinical Repository Properties** view: **Members** lists the users and groups that belong to it, and **Access control** lists the permissions of the owner, the members and anyone else with an entry. **Your privileges** now also lists the administration privileges you hold in the context: Manage state, Manage membership, Manage roles and Permanently delete. The server shows some of these only to some users, so a row can be missing.

### Manage members

Right-click a context and select **Manage Members...** to add or remove its members. Choose **Add members...** to search users and groups by part of their name (or leave the search empty to list the first ones) and select the ones to add. Choose **Remove members...** to select current members to remove. The extension lists what it is about to do and asks you to confirm. You need the **Manage Membership** privilege, which a role in the context gives you.

A context inside another can only take members of the context above it. To give someone access to a project, add them to its organization first, then to the project. If nobody is left to add, the extension says which context to add them to first.

### Edit permissions and change the owner

Administrators can right-click a context and select **Edit Permissions...** to change the permissions on it. Select who to change (the owner, the members, or a user or group with its own entry), then set **Read**, **Write**, **Delete** and **Admin** to **Allow**, **Not set** or **Deny** in turn. **Add a user or group...** gives a member an entry of their own, and **Remove this entry** removes one. The extension lists each change and asks you to confirm, because a wrong permission can stop people from working in the context.

**Change Owner...** makes another user the owner of the context. The new owner must already be a member of the context, so the extension offers only the members; add someone with **Manage Members...** first.

### Roles and groups

A **role** gives its members privileges in a context, such as closing it (Manage State), changing its members (Manage Membership) or deleting things for good (Permanently Delete Items). A **group** collects users, so that they can be given roles and permissions together. Both belong to one context.

The **Clinical Administration** view, for administrators, lists the roles and groups of the context you select in the **Clinical Repository** view. A role shows its privileges and members; a group shows its members. The view lists the roles created in the selected context. A role also gives its members their privileges in the contexts inside it, but it appears only in the context where it was created: select that context to change it.

- **New Role...**: right-click **Roles**. Give it a name and an optional description, then choose **Manager: every privilege**, or select the privileges one by one.
- **Edit Privileges...**: right-click a role to change its privileges.
- **Add Members...**: add users to a role or a group. Only members of the context can hold a role: add other users to the context first with **Manage Members...**.
- **Remove Member...**: right-click a member to take it out of the role or group.
- **New Group...** and **Delete Group...**, **Delete Role...**: create and delete groups, and delete roles. Deleting a role takes the privileges it gave away from its members, so the extension asks first.

You need the **Manage Roles** privilege in the context, and the extension tells you when you don't have it. Someone who has that privilege but is not an administrator does not see the view: use SAS Clinical Acceleration Repository for it.

### Create a context from a template

Right-click a context and select **New Context from Template...** to create a context and its folders in one step. Choose the kind of context, give it a name and choose a folder layout. The extension lists the folders it will create and asks you to confirm. Afterwards it offers **Add a Manager Role**, because a new context has no roles.

The first layout is built in: **Basic layout** creates `data/sdtm`, `data/adam`, `programs`, `outputs` and `documentation`. To offer your team's own layouts, list them in the `SAS.clinical.contextTemplates` setting:

```json
"SAS.clinical.contextTemplates": [
  {
    "name": "SDTM and ADaM",
    "description": "Datasets, programs and outputs",
    "folders": ["data/sdtm", "data/adam", "programs/tables", "outputs"]
  }
]
```

Each folder is a path inside the new context. The extension creates the folders above the one it is making first. If one of them cannot be created, the extension says which, and the ones before it stay.

### Access report

Administrators can right-click a context and select **Show Access Report...** to see in one page who can see and change what in it: the members, the roles with their privileges and members, the groups, and the permissions. You choose whether to include the contexts inside it (at most 30 contexts, because each one takes several requests to the server). The report opens in the Viewer. Anything the server does not let you read is marked **Not available to you** instead of failing the report. **Export Access Report...** saves the report as an HTML file, or the same facts as a CSV file with one row per fact.

### Delete a context

Administrators can delete a context with **Delete Context for Good...**. Unlike a file or folder, a context is **not** moved to a recycle bin: it is gone for good, together with its folders and files, its roles and its groups. The extension asks you to confirm twice: first in a warning that names what is lost, then by typing the name of the context.

Deleting an organization or a business unit is an administrator action. Deleting a context inside one needs the **Permanently Delete Items** privilege. If a context inside is closed, the server refuses the deletion: reopen the context, including the contexts inside it, first.

## Permissions and errors

The extension reads your permissions from the server and shows only the actions you can use. If it cannot read them, it shows all actions and the server decides.

:::info note

A server can still refuse an action, such as a check-out without write permission or a versioning change without the privilege. This is the server enforcing its rules. The **SAS Clinical Repository** output channel lists the message from the server. **Clinical Repository Properties** shows your permissions on the selected item. Ask a SAS Clinical Acceleration administrator for the missing permission.

:::

## Limitations

- The views use the active SAS Viya profile. Switch profiles to work with another server.
- The views do not detect changes made by other users or other applications. Click **Refresh** to see them.
- You cannot restore deleted files and folders from the recycle bin. Use the Manage Data Repository application of SAS Clinical Acceleration for that.
- You can change the permissions of a context (organization, study and so on), but not those of a single file or folder.
- Administration covers contexts, their members, roles, groups, permissions and owner. It does not cover the users themselves (they come from SAS Viya), the signature reasons and roles (an administrator sets them on the server), clinical workflows, or the configuration of SAS Clinical Acceleration. Use SAS Clinical Acceleration Repository for those.
- A person who holds the **Manage Roles** privilege but is not an administrator does not see the **Clinical Administration** view.
- The administration commands were checked against SAS Clinical Acceleration with an administrator account. Other accounts, and servers set up differently, can behave differently: the server decides what each person may do, and the message from the server says why when it refuses.
