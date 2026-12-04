---
sidebar_position: 4.7
---

# DATA Step Debugger (Experimental)

Debug a DATA step interactively, as you could with the DATA step debugger in SAS Studio 5.x: run it one statement at a time, stop at a line, and watch the values of its variables change. The debugger runs the step under your cursor in your SAS session, so you don't have to add `PUT` statements to find a logic error.

:::caution Experimental

The debugger is off by default and still has rough edges. It is based on a feature that SAS is building for the SAS Extension for Visual Studio Code, and it can change or move as that feature does. The DATA step you debug runs for real on your SAS session and can change data.

:::

:::info Requirements

- A connection profile of type `rest` (SAS Viya), `stdio` (local SAS), or `ssh` to a Linux or UNIX server. SAS on Windows over SSH, `com` and `iom` connections don't support the debugger.
- The setting `SAS.experimental.dataStepDebugger` turned on.
- Positron or VS Code on the desktop, or Positron in Posit Workbench. Not VS Code for the Web (vscode.dev, github.dev), where the extension has no SAS connection.

:::

## Debug a DATA step

1. Turn on `SAS.experimental.dataStepDebugger` in your settings.
2. Open a SAS program and put the cursor anywhere inside a DATA step.
3. Right-click and select **SAS: Debug DATA Step**, or run it from the Command Palette. To pick another file, or to start with F5, use a launch configuration with `"type": "sas"` and `"request": "launch"`. Its `program` is a file path or document URI, and `position` is a zero-based `{ "line": 0, "character": 0 }` inside the step.
4. The extension submits only that DATA step, including unsaved edits, and opens a read-only copy named **DATA Step Debugger**. The debugger stops at the first statement and highlights it in the copy. Your own document isn't changed.
5. Use **Step Over** or **Step Into** to run the next statement, **Continue** to run to the next breakpoint or the end, and **Restart** to start over.
6. Read the values in the **Variables** view. They show the type and length of each variable, and SAS's own variables such as `_N_` and `_ERROR_`.
7. When the DATA step finishes, or you stop debugging, the debug session ends and the copy closes.

To add a breakpoint, click in the gutter of the **DATA Step Debugger** copy while the debugger is paused. The extension sends `break <line>;` to SAS.

## What to expect

- **Each step is a round trip to SAS.** On SAS Viya every command is a short job on your compute session; on a nearby server a step takes well under a second, on a distant one a few. Local SAS and SSH send each command to the SAS process that is already running, so a step is as fast as the connection.
- **The debugger runs in your session's own SAS process** for local SAS and SSH, so the DATA step sees the same `WORK` tables and macro variables as your console.
- **While the debugger is paused, your SAS session is in the debugger.** Other DATA steps and procedures that you run in the same session aren't executed. The extension quits the debugger when the debug session ends, so don't leave a paused debugger open and run your normal programs in the console. Stop the debugger first.
- **If the SAS session ends while the debugger is paused**, for example because the server ended it for being idle, the debug session says so and ends. The extension doesn't start the step again in a new session on its own.

## Limits

| Limit                                                                   | What happens                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Breakpoints before the debugger starts                                  | Breakpoints in your own file aren't applied. They show as unverified. Set them in the **DATA Step Debugger** copy once it has stopped.                                                                                                                                                |
| Breakpoints in other files                                              | Shown as unverified; only the copy can have breakpoints.                                                                                                                                                                                                                              |
| Conditional breakpoints, watch expressions, changing a variable's value | Not supported.                                                                                                                                                                                                                                                                        |
| **Step Into**                                                           | Behaves like **Step Over**; SAS steps one DATA step statement at a time.                                                                                                                                                                                                              |
| Macro code inside the DATA step                                         | The debugger steps through the generated statements, and it can't map them to your macro source.                                                                                                                                                                                      |
| Variable types in some languages                                        | The log language follows the language your SAS session was started in. The debugger reads German, Japanese and other languages, but when the server says a variable's type in a language the extension doesn't know, the value is shown without quotes even for a character variable. |
| Connection types                                                        | SAS Viya (`rest`), local SAS (`stdio`), and `ssh` to Linux or UNIX. Not tested with SAS Workbench.                                                                                                                                                                                    |
