// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// saveProfiles writes the profiles and the active profile in one write (the
// local SAS profile uses it, see positron/localSasProfile.ts). The profiles it
// is given come from getAllProfiles(), which resolves one configuration scope,
// so they must be written back to that scope: User scope would copy the
// profiles of a workspace into the user's settings.
import { ConfigurationTarget, workspace } from "vscode";

import { expect } from "chai";
import { SinonSandbox, SinonStub, createSandbox } from "sinon";

import {
  ConnectionType,
  EXTENSION_CONFIG_KEY,
  EXTENSION_DEFINE_PROFILES_CONFIG_KEY,
  ProfileConfig,
  StdioProfile,
} from "../../../src/components/profile";

describe("ProfileConfig.saveProfiles", () => {
  const local: StdioProfile = {
    connectionType: ConnectionType.Stdio,
    saspath: "/opt/sas/sas",
  };
  const viya = {
    connectionType: ConnectionType.Rest,
    endpoint: "https://viya.example.com",
  } as const;

  let sandbox: SinonSandbox;
  let updateStub: SinonStub;
  let profileConfig: ProfileConfig;

  function stubConfiguration(
    inspectResult: Partial<{
      globalValue: unknown;
      workspaceValue: unknown;
      workspaceFolderValue: unknown;
    }>,
  ) {
    updateStub = sandbox.stub().resolves();
    const configuration = {
      get: sandbox.stub(),
      has: sandbox.stub(),
      inspect: sandbox.stub().returns({
        key: `${EXTENSION_CONFIG_KEY}.${EXTENSION_DEFINE_PROFILES_CONFIG_KEY}`,
        ...inspectResult,
      }),
      update: updateStub,
    };
    sandbox.stub(workspace, "getConfiguration").returns(configuration);
  }

  beforeEach(() => {
    sandbox = createSandbox();
    profileConfig = new ProfileConfig();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("writes to User scope when no scope defines profiles", async () => {
    stubConfiguration({});

    await profileConfig.saveProfiles("local", { local });

    const [key, value, target] = updateStub.firstCall.args;
    expect(key).to.equal(EXTENSION_DEFINE_PROFILES_CONFIG_KEY);
    expect(value).to.eql({ activeProfile: "local", profiles: { local } });
    expect(target).to.equal(ConfigurationTarget.Global);
  });

  it("writes to the workspace that defines the profiles it was given", async () => {
    stubConfiguration({
      globalValue: { activeProfile: "", profiles: {} },
      workspaceValue: { activeProfile: "ws", profiles: { ws: viya } },
    });
    const profiles = profileConfig.getAllProfiles();
    expect(Object.keys(profiles)).to.eql(["ws"]);

    await profileConfig.saveProfiles("ws", { ...profiles, local });

    const [, value, target] = updateStub.firstCall.args;
    expect(target).to.equal(ConfigurationTarget.Workspace);
    expect(Object.keys(value.profiles)).to.have.members(["ws", "local"]);
  });

  it("writes to the workspace folder before the workspace", async () => {
    stubConfiguration({
      workspaceValue: { activeProfile: "ws", profiles: { ws: viya } },
      workspaceFolderValue: {
        activeProfile: "folder",
        profiles: { folder: viya },
      },
    });

    await profileConfig.saveProfiles("folder", { folder: viya, local });

    const [, , target] = updateStub.firstCall.args;
    expect(target).to.equal(ConfigurationTarget.WorkspaceFolder);
  });

  it("writes to the scope it is told to", async () => {
    stubConfiguration({
      workspaceValue: { activeProfile: "ws", profiles: { ws: viya } },
    });

    await profileConfig.saveProfiles(
      "local",
      { local },
      ConfigurationTarget.Global,
    );

    const [, , target] = updateStub.firstCall.args;
    expect(target).to.equal(ConfigurationTarget.Global);
  });

  it("keeps the active profile that the caller chose, not the one stored", async () => {
    stubConfiguration({
      globalValue: { activeProfile: "old", profiles: { old: viya } },
    });

    await profileConfig.saveProfiles("local", { old: viya, local });

    const [, value] = updateStub.firstCall.args;
    expect(value.activeProfile).to.equal("local");
  });
});
