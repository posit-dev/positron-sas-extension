// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Background jobs on UNIX: the real job scripts, run with sh on this machine
// under a test HOME, with a fake SAS (fakebatch.sh).
import { expect } from "chai";
import { spawn } from "child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

import {
  AlreadyFinishedError,
  JobNotFoundError,
} from "../../../src/backgroundJobs/JobsModel";
import { ProcessJobs } from "../../../src/backgroundJobs/process/ProcessJobs";
import {
  JOBS_FOLDER,
  fileIdOf,
  parseFileId,
} from "../../../src/backgroundJobs/process/model";
import { LocalShell } from "../../../src/backgroundJobs/process/shell";
import {
  UnixHost,
  sasCommandOf,
} from "../../../src/backgroundJobs/process/unix";
import { isTerminal } from "../../../src/backgroundJobs/state";
import {
  classifyResultKey,
  logJsonFileOf,
  resultFileOf,
} from "../../../src/backgroundJobs/utils";

/** The fake SAS stays in the source tree; the compiled tests run from client/out. */
const fakeBatch = (() => {
  let dir = __dirname;
  while (!existsSync(join(dir, "package.nls.json"))) {
    dir = dirname(dir);
  }
  return join(
    dir,
    "client",
    "test",
    "backgroundJobs",
    "process",
    "fakebatch.sh",
  );
})();

const until = async (check: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error("timed out");
    }
    await new Promise((r) => setTimeout(r, 100));
  }
};

describe("background jobs on UNIX", function () {
  this.timeout(30_000);
  let home: string;
  let jobs: ProcessJobs;

  const jobsWith = (
    sas:
      | ReturnType<typeof sasCommandOf>
      | (() => Promise<ReturnType<typeof sasCommandOf>>),
    autoExecLines?: string[],
  ) =>
    new ProcessJobs(
      new UnixHost(
        new LocalShell("sh", ["-c"], { ...process.env, HOME: home }),
        sas,
        autoExecLines,
      ),
      "test",
    );

  const finished = async (id: string) => {
    await until(async () => isTerminal(await jobs.getState(id)));
    return jobs.getJob(id);
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "positron-sas-jobs-"));
    // Used as written, as an SSH profile's saspath is.
    jobs = jobsWith(sasCommandOf(`sh ${fakeBatch}`), ["%let fromAutoexec=1;"]);
  });

  afterEach(() => {
    jobs.dispose();
    rmSync(home, { recursive: true, force: true });
  });

  it("runs a job and keeps its log and listing", async () => {
    const submitted = await jobs.submit({
      title: "Program 1",
      description: "from a test",
      code: "data _null_; run;",
    });
    expect(["pending", "running"]).to.include(submitted.state);
    const job = await finished(submitted.id);
    expect(job.state).to.equal("completed");
    expect(job.error).to.be.undefined;
    expect(job.jobRequest?.name).to.equal("Program 1");
    expect(job.jobRequest?.description).to.equal("from a test");
    expect(job.jobRequest?.jobDefinition?.code).to.equal("data _null_; run;");
    expect(job.endTimeStamp).to.be.a("string");
    expect(Object.keys(job.results ?? {})).to.have.members([
      "job.log",
      "job.lst",
    ]);
    expect(classifyResultKey("job.log")).to.equal("logJson");
    expect(classifyResultKey("job.lst")).to.equal("listing");

    const lines = await jobs.getLogLines(fileIdOf(job.id, "job.log"));
    const text = lines.map((l) => l.line).join("\n");
    expect(text).to.contain("%let fromAutoexec=1;");
    expect(text).to.contain("data _null_; run;");
    expect(lines.find((l) => l.line.startsWith("NOTE:"))?.type).to.equal(
      "note",
    );
    expect(await jobs.getFileText(fileIdOf(job.id, "job.lst"))).to.contain(
      "The SAS System listing",
    );
  });

  it("completes with warnings on exit code 1, fails on 2", async () => {
    const warned = await finished(
      (await jobs.submit({ title: "w", code: "FAKE_WARNING;" })).id,
    );
    expect(warned.state).to.equal("completed");
    expect(warned.error?.message).to.contain("warnings");

    const failed = await finished(
      (await jobs.submit({ title: "e", code: "FAKE_ERROR;" })).id,
    );
    expect(failed.state).to.equal("failed");
    expect(failed.error?.message).to.contain("exit code 2");
    const lines = await jobs.getLogLines(fileIdOf(failed.id, "job.log"));
    expect(lines.filter((l) => l.type === "error").map((l) => l.line)).to.eql([
      "ERROR: Something went wrong.",
      "       It went on.",
    ]);
  });

  it("keeps ODS HTML results", async () => {
    const job = await finished(
      (await jobs.submit({ title: "h", code: "FAKE_HTML;" })).id,
    );
    expect(Object.keys(job.results ?? {})).to.include("results.html");
    // What Open Results and Open Log pick.
    expect(resultFileOf(job)?.id).to.equal(fileIdOf(job.id, "results.html"));
    expect(logJsonFileOf(job)?.id).to.equal(fileIdOf(job.id, "job.log"));
    expect(await jobs.getFileText(fileIdOf(job.id, "results.html"))).to.contain(
      "<html>",
    );
  });

  it("finds SAS when the first job is created", async () => {
    let lookups = 0;
    const found = jobsWith(async () => {
      lookups++;
      return sasCommandOf(`sh ${fakeBatch}`);
    });
    try {
      expect(lookups).to.equal(0);
      const submitted = await found.submit({
        title: "Program 1",
        description: "",
        code: "data _null_; run;",
      });
      expect(lookups).to.equal(1);
      await until(async () => isTerminal(await found.getState(submitted.id)));
      expect((await found.getJob(submitted.id)).state).to.equal("completed");
    } finally {
      found.dispose();
    }
  });

  it("says when SAS could not start", async () => {
    const broken = jobsWith(sasCommandOf("/nonexistent/sas"));
    const job = await finished(
      (await broken.submit({ title: "x", code: "run;" })).id,
    );
    expect(job.state).to.equal("failed");
    expect(job.error?.message).to.contain("without writing a log");
  });

  it("cancels a running job", async () => {
    const { id } = await jobs.submit({ title: "s", code: "FAKE_SLEEP 20;" });
    await until(async () => (await jobs.getState(id)) === "running");
    await jobs.cancel(id);
    const job = await finished(id);
    expect(job.state).to.equal("canceled");
    try {
      await jobs.cancel(id);
      expect.fail("canceled twice");
    } catch (error) {
      expect(error).to.be.instanceOf(AlreadyFinishedError);
    }
  });

  it("lists jobs newest first, in pages", async () => {
    const a = await jobs.submit({ title: "a", code: "run;" });
    await new Promise((r) => setTimeout(r, 1100));
    const b = await jobs.submit({ title: "b", code: "run;" });
    const first = await jobs.listJobs(0, 1);
    expect(first.items.map((j) => j.id)).to.eql([b.id]);
    expect(first.hasMore).to.be.true;
    const second = await jobs.listJobs(1, 1);
    expect(second.items.map((j) => j.id)).to.eql([a.id]);
    expect(second.hasMore).to.be.false;
    await finished(a.id);
    await finished(b.id);
  });

  it("deletes a job and its folder", async () => {
    const { id } = await jobs.submit({ title: "d", code: "FAKE_SLEEP 20;" });
    await jobs.deleteJob(id);
    expect(readdirSync(join(home, JOBS_FOLDER))).to.eql([]);
    try {
      await jobs.getState(id);
      expect.fail("still there");
    } catch (error) {
      expect(error).to.be.instanceOf(JobNotFoundError);
    }
  });

  it("deletes a job whose wrapper is still writing files", async () => {
    const { id } = await jobs.submit({ title: "d", code: "FAKE_SLEEP 20;" });
    const folder = join(home, JOBS_FOLDER, id);
    // A wrapper that ignores TERM and keeps adding files, as the real one
    // does for a moment when asked to stop.
    const writer = spawn(
      "sh",
      ["-c", 'trap "" TERM; i=0; while :; do i=$((i+1)); : > "f$i"; done'],
      { cwd: folder, stdio: "ignore", detached: true },
    );
    // The job's own wrapper and fake SAS, stopped at the end.
    let started: string[] = [];
    try {
      await until(async () => existsSync(join(folder, "pid")));
      started = readFileSync(join(folder, "pid"), "utf8").trim().split(" ");
      await until(async () => existsSync(join(folder, "f1")));
      writeFileSync(join(folder, "pid"), `${writer.pid} ${started[1]}`);
      await jobs.deleteJob(id);
      expect(existsSync(folder)).to.be.false;
    } finally {
      writer.kill("SIGKILL");
      for (const pid of started) {
        try {
          process.kill(Number(pid), "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  });

  it("finds a job submitted by another window", async () => {
    const { id } = await jobs.submit({ title: "other", code: "run;" });
    const other = jobsWith(sasCommandOf("sas"));
    await until(async () => isTerminal(await other.getState(id)));
    expect((await other.getJob(id)).jobRequest?.name).to.equal("other");
  });

  it("reports a job that was stopped from outside as failed", async () => {
    const { id } = await jobs.submit({ title: "k", code: "FAKE_SLEEP 20;" });
    await until(async () => (await jobs.getState(id)) === "running");
    const shell = new LocalShell("sh", ["-c"], { ...process.env, HOME: home });
    await shell.run(
      `cd "$HOME/${JOBS_FOLDER}/${id}" && set -- $(cat pid) && kill -KILL "$1" "$2"`,
    );
    const job = await finished(id);
    expect(job.state).to.equal("failed");
    expect(job.error?.message).to.contain("without an exit code");
  });

  it("rejects file ids it did not make", () => {
    expect(parseFileId("../x:job.log")).to.be.undefined;
    expect(parseFileId("20261202-103012-1a2b3c:program.sas")).to.be.undefined;
    expect(parseFileId("20261202-103012-1a2b3c:job.log")).to.eql({
      jobId: "20261202-103012-1a2b3c",
      file: "job.log",
    });
  });
});
