// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs on Windows: the job folder commands, run with PowerShell
// 7 (pwsh) on this machine where it is installed, under a test
// USERPROFILE. Starting the runner needs Windows (Win32_Process) and SAS,
// so jobs here are made as the runner would leave them.
import { expect } from "chai";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

import {
  AlreadyFinishedError,
  JobNotFoundError,
} from "../../../src/backgroundJobs/JobsModel";
import { ProcessJobs } from "../../../src/backgroundJobs/process/ProcessJobs";
import { JobRecord, fileIdOf } from "../../../src/backgroundJobs/process/model";
import { LocalShell } from "../../../src/backgroundJobs/process/shell";
import {
  MAX_COMMAND_LENGTH,
  PowerShellShell,
  WindowsHost,
  cancelCommand,
  createCommand,
  deleteCommand,
  encodePowerShell,
  listCommand,
  parseJobs,
  pruneCommand,
  readCommand,
  startCommand,
} from "../../../src/backgroundJobs/process/windows";
import { getJobRunnerFiles } from "../../../src/connection/itc/script";

const ID = "20261202-103012-1a2b3c";
const hasPwsh = spawnSync("pwsh", ["-Version"]).status === 0;

describe("background jobs on Windows: commands", () => {
  it("fit on a cmd.exe command line", () => {
    for (const script of [
      createCommand(ID),
      startCommand(ID),
      listCommand(),
      listCommand(ID),
      readCommand(ID, "job.log"),
      cancelCommand(ID),
      deleteCommand(ID),
      pruneCommand(7),
    ]) {
      const line = `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodePowerShell(script)}`;
      expect(line.length).to.be.below(MAX_COMMAND_LENGTH);
    }
  });

  it("accept only job ids", () => {
    expect(() => readCommand("..\\x", "job.log")).to.throw();
    expect(() => cancelCommand("x'; rm")).to.throw();
  });

  it("parse a listing of one job, as an object or an array", () => {
    const job = {
      id: ID,
      exitcode: "1\r\n",
      started: "100",
      files: ["job.log"],
    };
    const encode = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString("base64");
    for (const listing of [job, [job]]) {
      const [parsed] = parseJobs(encode(listing));
      expect(parsed.exitCode).to.equal(1);
      expect(parsed.startedAt).to.equal(100_000);
      expect(parsed.files).to.eql(["job.log"]);
    }
    expect(parseJobs("")).to.eql([]);
  });
});

(hasPwsh ? describe : describe.skip)(
  "background jobs on Windows: job folders (pwsh)",
  function () {
    this.timeout(60_000);
    let profile: string;
    let jobs: ProcessJobs;
    let host: WindowsHost;

    const folder = (id: string) => join(profile, ".positron-sas", "jobs", id);
    const record = (id: string, title: string): JobRecord => ({
      id,
      title,
      profile: "test",
      submittedAt: "2026-12-02T10:30:12.000Z",
      code: "proc print data=sashelp.class; run;",
    });
    /** A job as the runner leaves it. */
    const makeJob = (
      id: string,
      files: Record<string, string>,
      title = "Program",
    ) => {
      mkdirSync(folder(id), { recursive: true });
      writeFileSync(
        join(folder(id), "job.json"),
        JSON.stringify(record(id, title)),
      );
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(folder(id), name), text);
      }
    };

    beforeEach(() => {
      profile = mkdtempSync(join(tmpdir(), "positron-sas-win-"));
      host = new WindowsHost(
        new PowerShellShell(
          new LocalShell(
            "pwsh",
            ["-NoProfile", "-NonInteractive", "-EncodedCommand"],
            { ...process.env, USERPROFILE: profile },
          ),
          true,
        ),
        {
          host: "localhost",
          port: 8591,
          protocol: 2,
          username: "sasdemo",
          serverName: "ITC IOM Bridge",
          displayLang: "en",
          sasOptions: ["-PAGESIZE=MAX"],
          interopLibraryFolderPath: "D:\\ITC",
        },
        async () => "pa'ss\"word",
        () => ({ "run.ps1": "# runner ü" }),
      );
      jobs = new ProcessJobs(host, "test");
    });

    afterEach(() => {
      jobs.dispose();
      rmSync(profile, { recursive: true, force: true });
    });

    it("creates the job folder with the runner, config and secret", async () => {
      await host.create(record(ID, "Program"), "data _null_; put 'é'; run;");
      expect(readFileSync(join(folder(ID), "program.sas"), "utf8")).to.equal(
        "data _null_; put 'é'; run;",
      );
      // A BOM, so Windows PowerShell reads the script as UTF-8.
      expect(readFileSync(join(folder(ID), "run.ps1"), "utf8")).to.equal(
        "\ufeff# runner ü",
      );
      expect(readFileSync(join(folder(ID), "secret"), "utf8")).to.equal(
        "pa'ss\"word",
      );
      const config = JSON.parse(
        readFileSync(join(folder(ID), "job-config.json"), "utf8"),
      );
      expect(config).to.include({ host: "localhost", port: 8591, protocol: 2 });
      expect(config).not.to.have.property("interopLibraryFolderPath");
      expect(
        JSON.parse(readFileSync(join(folder(ID), "job.json"), "utf8")).title,
      ).to.equal("Program");
    });

    it("lists finished jobs with their state and files", async () => {
      makeJob(ID, {
        exitcode: "1",
        started: "1796200000",
        ended: "1796200060",
        pid: "4242",
        "job.log": "NOTE: x\nWARNING: y\n",
        "job.lst": "",
      });
      const failed = "20261202-103013-000001";
      makeJob(failed, {
        exitcode: "2",
        "error.txt": "Setup error: no SAS\r\n",
      });
      const page = await jobs.listJobs(0, 10);
      expect(page.items.map((j) => j.id)).to.eql([failed, ID]);
      const [f, w] = page.items;
      expect(f.state).to.equal("failed");
      expect(f.error?.message).to.equal("Setup error: no SAS");
      expect(w.state).to.equal("completed");
      expect(w.error?.message).to.contain("warnings");
      expect(w.elapsedTime).to.equal(60_000);
      // An empty listing isn't a result.
      expect(Object.keys(w.results ?? {})).to.eql(["job.log"]);
    });

    it("reads files as UTF-8", async () => {
      makeJob(ID, { exitcode: "0", "job.log": "NOTE: Größe\n" });
      const lines = await jobs.getLogLines(fileIdOf(ID, "job.log"));
      expect(lines[0]).to.eql({ type: "note", line: "NOTE: Größe" });
      try {
        await jobs.getFileText(fileIdOf(ID, "results.html"));
        expect.fail("read a missing file");
      } catch (error) {
        expect(error).to.be.instanceOf(JobNotFoundError);
      }
    });

    it("cancels by asking the runner, and not twice", async () => {
      makeJob(ID, { started: "1796200000" });
      await jobs.cancel(ID);
      expect(existsSync(join(folder(ID), "stop-requested"))).to.be.true;
      writeFileSync(join(folder(ID), "exitcode"), "2");
      expect((await jobs.getJob(ID)).state).to.equal("canceled");
      try {
        await jobs.cancel(ID);
        expect.fail("canceled twice");
      } catch (error) {
        expect(error).to.be.instanceOf(AlreadyFinishedError);
      }
      try {
        await jobs.cancel("20261202-103013-000009");
        expect.fail("canceled a missing job");
      } catch (error) {
        expect(error).to.be.instanceOf(JobNotFoundError);
      }
    });

    it("deletes a job and prunes old ones", async () => {
      makeJob(ID, { exitcode: "0" });
      await jobs.deleteJob(ID);
      expect(existsSync(folder(ID))).to.be.false;

      const old = "20261101-000000-000001";
      const recent = "20261201-000000-000001";
      makeJob(old, { exitcode: "0" });
      makeJob(recent, { exitcode: "0" });
      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
      utimesSync(join(folder(old), "exitcode"), tenDaysAgo, tenDaysAgo);
      await jobs.prune(7);
      expect(existsSync(folder(old))).to.be.false;
      expect(existsSync(folder(recent))).to.be.true;
    });
  },
);

// The runner itself, with a stand-in for SASInterop.dll that can't reach
// SAS: it must load, take the password, and leave a failed job behind.
// getJobRunnerFiles reads the .ps1 files next to its module: in the
// source tree, but not in client/out.
describe("background jobs on Windows: runner (pwsh)", function () {
  this.timeout(120_000);
  let dir: string;

  before(function () {
    const scriptDir = dirname(
      require.resolve("../../../src/connection/itc/script"),
    );
    if (!hasPwsh || !existsSync(join(scriptDir, "itcJob.ps1"))) {
      this.skip();
    }
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "positron-sas-runner-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("records why it could not start SAS", async () => {
    const interop = join(dir, "interop");
    const job = join(dir, "job");
    mkdirSync(interop);
    mkdirSync(job);
    const make = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Add-Type -OutputAssembly '${interop}/SASInterop.dll' -TypeDefinition 'namespace System { public class __ComObject {} } namespace SAS { public enum FileRefTypeCategory { A } public enum FileServiceListFilesMode { FileServiceListFilesModePath, FileServiceListFilesModeUser } public enum StreamOpenMode { StreamOpenModeForWriting } }'
Add-Type -OutputAssembly '${interop}/SASOManInterop.dll' -TypeDefinition 'namespace SASObjectManager { public class ServerDefClass { public string MachineDNSName; public int Port; public int Protocol; public string ExtraNameValuePairs; public string ClassIdentifier; } public class ObjectFactoryMulti2Class { public string ApplicationName; public object CreateObjectByServer(string a, bool b, object c, string u, string p) { throw new System.Exception("no SAS here for " + u + "/" + p); } } }'`,
      ],
      { encoding: "utf8" },
    );
    expect(make.status, make.stderr).to.equal(0);

    const files = getJobRunnerFiles({ interopLibraryFolderPath: interop });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(job, name), text);
    }
    writeFileSync(
      join(job, "job-config.json"),
      JSON.stringify({
        host: "localhost",
        port: 8591,
        protocol: 2,
        username: "sasdemo",
        serverName: "ITC IOM Bridge",
        displayLang: "en",
        sasOptions: [],
      }),
    );
    writeFileSync(join(job, "program.sas"), "data _null_; run;");
    writeFileSync(join(job, "secret"), "s3cret");

    const boot = `$global:jobDir = '${job}'; . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $global:jobDir 'run.ps1'))))`;
    spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", boot], {
      encoding: "utf8",
    });

    const read = (name: string) => readFileSync(join(job, name), "utf8");
    expect(existsSync(join(job, "secret"))).to.be.false;
    expect(read("pid")).to.match(/^\d+$/);
    expect(read("exitcode")).to.equal("2");
    expect(Number(read("ended"))).to.be.at.least(Number(read("started")));
    expect(read("error.txt")).to.contain("Setup error");
    expect(read("error.txt")).to.contain("no SAS here for sasdemo/s3cret");
    expect(read("error.txt")).not.to.contain("ITCError");
  });
});
