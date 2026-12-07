// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import sinon from "sinon";

import {
  type BaseLanguageRuntimeSession,
  type LanguageRuntimeMetadata,
  LanguageRuntimeSessionLocation,
  LanguageRuntimeSessionMode,
  LanguageRuntimeStartupBehavior,
} from "../../src/positron/positron-types";
import {
  type ProfileConsoleRuntime,
  showConsoleForProfile,
} from "../../src/positron/profileConsole";

function runtime(profile: string, languageId = "sas"): LanguageRuntimeMetadata {
  return {
    runtimeId: `${languageId}-${profile}`,
    runtimeName: `SAS (${profile})`,
    runtimeShortName: profile,
    runtimeVersion: "9.4+",
    runtimeSource: "SAS Extension",
    runtimePath: "",
    languageName: "SAS",
    languageId,
    languageVersion: "9.4+",
    base64EncodedIconSvg: undefined,
    startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
    sessionLocation: LanguageRuntimeSessionLocation.Workspace,
    extraRuntimeData: { profile },
  };
}

function session(
  sessionId: string,
  profile: string,
  sessionMode = LanguageRuntimeSessionMode.Console,
): BaseLanguageRuntimeSession {
  return {
    runtimeMetadata: runtime(profile),
    metadata: { sessionId, sessionMode },
    getDynState: sinon.stub(),
    execute: sinon.stub(),
    shutdown: sinon.stub(),
  };
}

function fakeRuntime(
  sessions: BaseLanguageRuntimeSession[],
  foreground?: BaseLanguageRuntimeSession,
) {
  const focusSession = sinon.stub();
  const startLanguageRuntime = sinon.stub().resolves(session("new", "x"));
  const api: ProfileConsoleRuntime = {
    getActiveSessions: async () => sessions,
    getForegroundSession: async () => foreground,
    focusSession,
    getRegisteredRuntimes: async () => [
      runtime("Viya"),
      runtime("Local"),
      runtime("Viya", "python"),
    ],
    startLanguageRuntime,
  };
  return { api, focusSession, startLanguageRuntime };
}

describe("showConsoleForProfile", () => {
  it("starts a console for the profile when none runs", async () => {
    const viya = session("v1", "Viya");
    const { api, focusSession, startLanguageRuntime } = fakeRuntime(
      [viya],
      viya,
    );

    expect(await showConsoleForProfile(api, "Local")).to.equal("started");
    expect(startLanguageRuntime.args).to.deep.equal([["sas-Local", "Local"]]);
    expect(focusSession.callCount).to.equal(0);
  });

  it("brings the profile's running console to the front", async () => {
    const viya = session("v1", "Viya");
    const local = session("l1", "Local");
    const { api, focusSession, startLanguageRuntime } = fakeRuntime(
      [viya, local],
      viya,
    );

    expect(await showConsoleForProfile(api, "Local")).to.equal("focused");
    expect(focusSession.args).to.deep.equal([["l1"]]);
    expect(startLanguageRuntime.callCount).to.equal(0);
  });

  it("leaves the profile's console alone when it is already in front", async () => {
    const first = session("l1", "Local");
    const second = session("l2", "Local");
    const { api, focusSession, startLanguageRuntime } = fakeRuntime(
      [first, second],
      second,
    );

    expect(await showConsoleForProfile(api, "Local")).to.equal("foreground");
    expect(focusSession.callCount + startLanguageRuntime.callCount).to.equal(0);
  });

  it("ignores a notebook session of the profile", async () => {
    const notebook = session(
      "n1",
      "Local",
      LanguageRuntimeSessionMode.Notebook,
    );
    const { api, startLanguageRuntime } = fakeRuntime([notebook]);

    expect(await showConsoleForProfile(api, "Local")).to.equal("started");
    expect(startLanguageRuntime.callCount).to.equal(1);
  });

  it("does nothing for a profile without a SAS runtime", async () => {
    const { api, startLanguageRuntime } = fakeRuntime([]);

    expect(await showConsoleForProfile(api, "Missing")).to.equal("none");
    expect(startLanguageRuntime.callCount).to.equal(0);
  });
});
