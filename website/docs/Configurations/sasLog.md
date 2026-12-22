# SAS Log

You can customize when the SAS log is displayed in the bottom panel by using the following extension settings. These settings apply to all connection profiles:

| Name                            | Description                        | Additional Notes |
| ------------------------------- | ---------------------------------- | ---------------- |
| `SAS.log.showOnExecutionStart`  | Show SAS log on start of execution | default: `true`  |
| `SAS.log.showOnExecutionFinish` | Show SAS log on end of execution   | default: `true`  |

In Positron, the `SAS.console.logOutput` setting picks the parts of the log that the SAS console shows: any of `source`, `notes`, `warnings`, and `errors`. By default, it shows all of them. The filter icon in the title bar of the **Console** pane and the command **SAS: Choose Console Log Output** change it. A change applies from the next run; output already in the console stays as it is. The **SAS Log** output channel always has the full log. See [SAS Console](../Features/positron.md#sas-console).

To access the SAS settings, select `File > Preferences > Settings`. Search for "sas" and then click SAS in the search results to view the SAS extension settings. You can edit the settings directly in the `settings.json` file by clicking `Edit in settings.json`.

Example

```json title="settings.json"
{
  "SAS.log.showOnExecutionFinish": true,
  "SAS.log.showOnExecutionStart": false,
  "SAS.connectionProfiles": {
    "activeProfile": "viyaServer",
    "profiles": {
      "viya4": {
        "endpoint": "https://example-endpoint.com",
        "connectionType": "rest",
        "sasOptions": ["NONEWS", "ECHOAUTO"],
        "autoExec": [
          {
            "type": "line",
            "line": "ods graphics / imagemap;"
          },
          {
            "type": "file",
            "filePath": "/my/local/autoexec.sas"
          }
        ]
      }
    }
  }
}
```

:::tip

To view the SAS log as a text file, click the `...` icon on the top right of the OUTPUT panel, and select `Open Output in Editor`.

:::

## Save the log and results next to the program

SAS running in batch mode writes `program.log` and `program.lst` next to `program.sas`. The extension does the same for every background job, and for **Run** when you turn on `SAS.output.saveNextToProgram` (default: `false`). It writes the files into the folder of the program, also when SAS runs on another machine, over SSH or in SAS Viya:

| File             | Content                                  |
| ---------------- | ---------------------------------------- |
| `<program>.log`  | The SAS log                              |
| `<program>.lst`  | The SAS listing                          |
| `<program>.html` | The ODS HTML report, if the run made one |

The extension fetches the output from where SAS ran, the same way it shows it to you, and writes the files itself. SAS doesn't need to see your folder, so no shared drive is needed. Each run replaces the files of the previous run. A file is left out when the run didn't produce that part, and files from an earlier run are not deleted. The extension never replaces the program itself: a program named `run.log` gets no `.log` file.

### When files are written

- **Run** (F3) on the whole program, when `SAS.output.saveNextToProgram` is on. Running a selection or a region writes nothing, so it never replaces the output of the full program.
- A **background job** submitted from a saved program or SAS Studio flow, when the job ends. This doesn't need the setting and includes **Run Again**. A job that ends after you close the window, and a job started from a selection, writes nothing.

A background job also writes beside a program in **SAS Content** or **SAS Server**, into the same folder there, as SAS Studio does. If you switch the connection profile while such a job runs, its files are not written, and a warning says so.

**Run** writes nothing for a file in SAS Content or on a SAS server, and nothing is ever written for a new unsaved editor. The extension notes this once in the **SAS Output Files** output channel. If a file can't be written, for example because the folder is read-only, a warning says so.

### Which connections write a listing

The log and the HTML report are written on every connection. The listing depends on how the connection gets it from SAS:

| Connection                                             | Listing of **Run** (F3) | Listing of a background job |
| ------------------------------------------------------ | ----------------------- | --------------------------- |
| SAS Viya                                               | Written                 | Written                     |
| SSH to Linux or UNIX, and SAS on this computer (stdio) | Written, see below      | Written                     |
| SAS 9.4 on Windows (COM, IOM), and SSH to Windows      | Not written             | Written                     |

On SSH and stdio, SAS puts the listing into the log, between the lines of the log. To keep it apart, a run that is to be saved sends the listing to a file in the SAS session's work folder, and the extension reads it from there. The listing is then in the `.lst` file and no longer in the log shown in the SAS Log panel and the SAS console. Without `SAS.output.saveNextToProgram`, nothing changes, and the listing stays in the log. A few cases keep it there too:

- Your program opens ODS HTML5 itself (`ods html5` in the code), when you run it in the Positron SAS console.
- Outside Positron, **SAS: Run** with `SAS.results.html.enabled` turned off.

If your code uses `ods listing` itself, the extension's statements come first and your own take effect from where you write them.
