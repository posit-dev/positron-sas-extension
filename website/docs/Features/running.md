---
sidebar_position: 4
---

# Running SAS Code

After you configure the SAS extension for your SAS environment, you can run your SAS program and view the log and results. The steps to connect to SAS and run your program are different for SAS Viya and SAS 9.

## SAS Viya

To run a SAS program with a SAS Viya connection:

1. Click the ![running person](../../../icons/light/submitSASCode.svg#gh-light-mode-only)![running person](../../../icons/dark/submitSASCode.svg#gh-dark-mode-only) icon in the upper right corner of your SAS program window.
2. For a secure connection to SAS Viya, you must connect with an authorization code:

   2.1. If Positron prompts you to sign in using SAS, click 'Allow'.

   2.2. If Positron prompts you to open an external website, click 'Open'. A new browser window opens so that you can log on to SAS.

   2.3. Log on with your SAS credentials.

   2.4. SAS returns an authorization code. Copy this code.

   2.5. Paste the authorization code in the authorization box at the top of the Positron window.

3. Positron connects to SAS and runs the code.

4. The results are displayed in the application.

5. The SAS output log and error information are displayed in the application.

![runCode2](/images/runCode2.png)

:::info

Your sign in status will persist in Positron. You can view it and sign out from the `Accounts` menu.

:::

## SAS 9.4

1. Click the ![running person](../../../icons/light/submitSASCode.svg#gh-light-mode-only)![running person](../../../icons/dark/submitSASCode.svg#gh-dark-mode-only) icon in the upper right corner of your SAS program window.

2. Positron connects to SAS and runs the code.

3. The results, log, and error status are displayed in the application.

## Macro Variables

There are pre-defined macro variables that are available when you run SAS Code:

- `_SASPROGRAMFILE` - The URI of your current file. For example:
  - SAS Content: sascontent:/files/files/id
  - SAS Server: /path/to/filename.sas
  - Local file system: /Users/username/Documents/localFile.sas
- `_SASPROGRAMDIR` - The directory for your current file. For example:
  - SAS Content: Not supported for SAS Content files
  - SAS Server: /path/to
  - Local file system: /Users/username/Documents

## Additional notes

To run a selection of SAS code:

- The `Run Selected or All SAS Code` command (`F3`) will automatically run selected code when you have selected lines of code in a program. If you have not selected any lines of code, SAS runs the entire program.
- If you have selected multiple sections of code, the `Run Selected or All SAS Code` command combines the code from the selections in the order in which they were selected, and then submits the combined code.
- The `Run All SAS Code` command (`F8`) always runs the entire program.

**Notes**:

- A new session must be created the first time you run SAS code. Connection time will vary depending on the server connection.
- Currently, only HTML output is supported. By default, the ODS HTML5 statement is added to the submitted code. Clear the `Enable/disable ODS HTML5 output` option in the Settings editor for the SAS extension to disable this output.
- When you click `Run`, the code in the active tab in the editor is submitted. Make sure that the correct tab is active when you run your program.
- The status bar item of the active profile shows the user the connection runs as, in parentheses after the profile name, and its tooltip lists the details: the SAS host, your local account, and a note when SAS runs as someone else than the account you signed in with, or when it isn't your local account. For SAS Viya, this is the account you signed in with until a SAS session runs, then the user SAS reports. For SSH, local SAS and the Windows connections it is the user SAS runs as. The top view of the **SAS** container and of the **Clinical Acceleration** container shows it too, next to the view's title. When you chose to act as SAS administrator while signing in to SAS Viya (SAS Logon offers this to members of `SASAdministrators`), **SAS Content** and **SAS Server** show **Viya Admin** after your name, and the tooltip says so. A sign-in client that doesn't offer that choice never shows it (see [Sign In Without Copying the Code](../Configurations/Profiles/viya.md#sign-in-without-copying-the-code)).
- To reset your connection to SAS, run the `Close Current Session` command or click the `Close Session` button from the tooltip of the active profile status bar item.
- You can also submit a program as a background job that runs in a SAS session of its own, without the console. See [Background Jobs](./backgroundJobs.md).
