// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  type ProbeFs,
  type SharedStorage,
  agentSession,
  probeSharedStorage,
  registerAgentSession,
  setSharedStorageCheck,
  sharedStorageOf,
} from "../../src/positron/sharedStorage";

function fakeFs(options: { writable?: boolean } = {}) {
  const files = new Set<string>();
  const fs: ProbeFs = {
    writeFile: async (file) => {
      if (options.writable === false) {
        throw new Error("EROFS");
      }
      files.add(file);
    },
    unlink: async (file) => {
      files.delete(file);
    },
  };
  return { fs, files };
}

function fakeSas(answer: string) {
  const code: string[] = [];
  return {
    code,
    session: {
      runSilent: async (c: string) => {
        code.push(c);
        return answer;
      },
    },
  };
}

describe("probeSharedStorage", () => {
  it("is shared when SAS sees the file Positron wrote, and removes it", async () => {
    const { fs, files } = fakeFs();
    const sas = fakeSas("_SASSHARED=1");
    const result = await probeSharedStorage(sas.session, "/work/proj", fs);
    expect(result.shared).to.equal(true);
    expect(sas.code[0]).to.contain("/work/proj/.sas-positron-probe-");
    expect(files.size).to.equal(0);
  });

  it("is not shared when SAS does not see the file", async () => {
    const { fs, files } = fakeFs();
    const result = await probeSharedStorage(
      fakeSas("_SASSHARED=0").session,
      "/work/proj",
      fs,
    );
    expect(result.shared).to.equal(false);
    expect(result.note).to.contain("/work/proj");
    expect(files.size).to.equal(0);
  });

  it("asks about the folder only when the workspace is read-only", async () => {
    const { fs } = fakeFs({ writable: false });
    const absent = fakeSas("_SASSHARED=0");
    expect(
      (await probeSharedStorage(absent.session, "/work/proj", fs)).shared,
    ).to.equal(false);
    expect(absent.code[0]).to.contain("'/work/proj'");
    // The folder exists on the server, but that doesn't make it the same.
    expect(
      (await probeSharedStorage(fakeSas("_SASSHARED=1").session, "/w", fs))
        .shared,
    ).to.equal(null);
  });

  it("is unknown when SAS fails or says nothing", async () => {
    const { fs, files } = fakeFs();
    expect(
      (
        await probeSharedStorage(
          fakeSas("ERROR: Something broke.").session,
          "/w",
          fs,
        )
      ).shared,
    ).to.equal(null);
    expect(
      (await probeSharedStorage(fakeSas("").session, "/w", fs)).shared,
    ).to.equal(null);
    expect(files.size).to.equal(0);
  });

  it("removes the file when SAS rejects", async () => {
    const { fs, files } = fakeFs();
    const result = await probeSharedStorage(
      {
        runSilent: async () => {
          throw new Error("session gone");
        },
      },
      "/w",
      fs,
    );
    expect(result.shared).to.equal(null);
    expect(result.note).to.contain("session gone");
    expect(files.size).to.equal(0);
  });

  it("quotes paths with a single quote", async () => {
    const { fs } = fakeFs();
    const sas = fakeSas("_SASSHARED=1");
    await probeSharedStorage(sas.session, "/work/it's", fs);
    expect(sas.code[0]).to.contain("'/work/it''s/.sas-positron-probe-");
  });
});

describe("agent session registry", () => {
  const session = { runSilent: async () => "" };

  it("finds a console until it unregisters", () => {
    const unregister = registerAgentSession("s1", session);
    expect(agentSession("s1")).to.equal(session);
    unregister();
    expect(agentSession("s1")).to.equal(undefined);
  });

  it("keeps a newer registration when an older one unregisters", () => {
    const first = registerAgentSession("s2", session);
    const other = { runSilent: async () => "x" };
    const second = registerAgentSession("s2", other);
    first();
    expect(agentSession("s2")).to.equal(other);
    second();
  });

  it("waits for a running check, but not forever", async () => {
    const unregister = registerAgentSession("s3", session);
    expect(await sharedStorageOf("s3", 10)).to.equal(undefined);
    let finish: (value: SharedStorage) => void = () => undefined;
    setSharedStorageCheck(
      "s3",
      new Promise<SharedStorage>((resolve) => {
        finish = resolve;
      }),
    );
    expect(await sharedStorageOf("s3", 10)).to.equal(undefined);
    const waiting = sharedStorageOf("s3", 1000);
    finish({ shared: true, note: "ok" });
    expect((await waiting)?.shared).to.equal(true);
    unregister();
  });
});
