// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// A click on a .sas7bdat in SAS Content or SAS Server. In Positron it opens
// in the Data Explorer through the SAS session (#141), for every connection
// type. Upstream's table viewer (SAS Server on SAS Viya only, v1.22.0) is for
// VS Code.
import { Disposable, FileType, Uri, commands, window } from "vscode";

import { expect } from "chai";
import * as sinon from "sinon";

import ContentNavigator from "../../../src/components/ContentNavigator";
import ContentDataProvider from "../../../src/components/ContentNavigator/ContentDataProvider";
import { ContentModel } from "../../../src/components/ContentNavigator/ContentModel";
import {
  ContentItem,
  ContentSourceType,
} from "../../../src/components/ContentNavigator/types";
import * as positron from "../../../src/positron";

const dataset: ContentItem = {
  creationTimeStamp: 0,
  modifiedTimeStamp: 0,
  id: "class.sas7bdat",
  uid: "class.sas7bdat",
  name: "class.sas7bdat",
  uri: "/files/class.sas7bdat",
  vscUri: Uri.from({ scheme: "sasServer", path: "/data/class.sas7bdat" }),
  links: [],
  permission: { write: false, delete: false, addMember: false },
  contextValue: "",
  fileStat: { type: FileType.File, ctime: 0, mtime: 0, size: 0 },
  flags: {},
};

describe("Opening a .sas7bdat from the content views", () => {
  let subscriptions: Disposable[] = [];
  let registerCommand: sinon.SinonStub;
  let model: sinon.SinonStubbedInstance<ContentModel>;
  let provider: sinon.SinonStubbedInstance<ContentDataProvider>;
  let executeCommand: sinon.SinonStub;
  let showErrorMessage: sinon.SinonStub;

  beforeEach(() => {
    registerCommand = sinon
      .stub(commands, "registerCommand")
      .callsFake(() => new Disposable(() => {}));
    executeCommand = sinon.stub(commands, "executeCommand").resolves();
    showErrorMessage = sinon.stub(window, "showErrorMessage").resolves();

    provider = sinon.createStubInstance(ContentDataProvider);
    provider.getSubscriptions.returns([]);
    model = sinon.createStubInstance(ContentModel);
    model.getUri.resolves(dataset.vscUri);

    const navigator: ContentNavigator = Object.create(
      ContentNavigator.prototype,
    );
    Object.defineProperties(navigator, {
      contentDataProvider: { value: provider },
      contentModel: { value: model },
      sourceType: { value: ContentSourceType.SASServer },
      temporaryImageUris: { value: new Map<string, Uri>() },
      openDatasetViewers: { value: new Map<string, string>() },
    });
    subscriptions = navigator.getSubscriptions();
  });

  afterEach(() => {
    subscriptions.forEach((subscription) => subscription.dispose());
    sinon.restore();
  });

  const openResource = async () => {
    const registration = registerCommand
      .getCalls()
      .find(({ args }) => args[0] === "SAS.server.openResource");
    expect(registration, "SAS.server.openResource is registered").not.to.equal(
      undefined,
    );
    await registration.args[1](dataset);
  };

  it("opens in the extension's viewer through the session in Positron", async () => {
    sinon.stub(positron, "isPositron").returns(true);

    await openResource();

    expect(
      executeCommand.calledWith(
        "vscode.openWith",
        dataset.vscUri,
        "sas.sas7bdatViewer",
      ),
    ).to.equal(true);
    expect(provider.getPathOfItem.called).to.equal(false);
    expect(showErrorMessage.called).to.equal(false);
  });

  it("uses upstream's table viewer outside Positron", async () => {
    sinon.stub(positron, "isPositron").returns(false);

    await openResource();

    // Upstream's viewer starts by finding the dataset's server folder. The
    // profile of this test is not a SAS Viya one, so it reports that.
    expect(showErrorMessage.calledOnce).to.equal(true);
    expect(executeCommand.calledWith("vscode.openWith")).to.equal(false);
    expect(model.getUri.called).to.equal(false);
  });
});
