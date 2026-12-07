import { expect } from "chai";

import type { ContentItem } from "../../../src/components/ContentNavigator/types";
import {
  ContextMenuAction,
  ContextMenuProvider,
  getFileStatement,
} from "../../../src/components/ContentNavigator/utils";

describe("utils", async function () {
  it("getFileStatement - returns extensionless name + numeric suffix with no content", () => {
    expect(getFileStatement("testcsv.csv", "", "/path").value).to.equal(
      `filename \${1:fileref} filesrvc folderpath='/path' filename='testcsv.csv';\n`,
    );
  });

  it("getFileStatement - returns uppercase name + suffix with uppercase content", () => {
    expect(
      getFileStatement("testcsv.csv", "UPPER CASE CONTENT", "/path").value,
    ).to.equal(
      `FILENAME \${1:FILEREF} FILESRVC FOLDERPATH='/path' FILENAME='testcsv.csv';\n`,
    );
  });

  it("getFileStatement - returns encoded filename when filename contains quotes", () => {
    expect(
      getFileStatement("testcsv-'withquotes'.csv", "", "/path").value,
    ).to.equal(
      `filename \${1:fileref} filesrvc folderpath='/path' filename='testcsv-''withquotes''.csv';\n`,
    );
  });

  describe("submitAsBackgroundJob", () => {
    const provider = new ContextMenuProvider([
      ContextMenuAction.SubmitAsBackgroundJob,
    ]);
    const fileItem = (name: string, recycled = false): ContentItem => ({
      id: "1",
      name,
      type: "file",
      uri: "/files/files/1",
      links: [],
      creationTimeStamp: 0,
      modifiedTimeStamp: 0,
      permission: { write: true, delete: true, addMember: false },
      flags: { isInRecycleBin: recycled },
    });

    it("is offered for a .sas program, whatever the case", () => {
      expect(provider.availableActions(fileItem("test.sas"))).to.equal(
        "submitAsBackgroundJob",
      );
      expect(provider.availableActions(fileItem("TEST.SAS"))).to.equal(
        "submitAsBackgroundJob",
      );
    });

    it("is not offered for other files or for the recycle bin", () => {
      expect(provider.availableActions(fileItem("data.csv"))).to.equal("");
      expect(provider.availableActions(fileItem("flow.flw"))).to.equal("");
      expect(provider.availableActions(fileItem("old.sas", true))).to.equal("");
    });
  });

  describe("submitFlowAsBackgroundJob", () => {
    const provider = new ContextMenuProvider([
      ContextMenuAction.SubmitAsBackgroundJob,
      ContextMenuAction.SubmitFlowAsBackgroundJob,
    ]);
    const fileItem = (name: string, recycled = false): ContentItem => ({
      id: "1",
      name,
      type: "file",
      uri: "/files/files/1",
      links: [],
      creationTimeStamp: 0,
      modifiedTimeStamp: 0,
      permission: { write: true, delete: true, addMember: false },
      flags: { isInRecycleBin: recycled },
    });

    it("is offered for a .flw flow and not for a program", () => {
      expect(provider.availableActions(fileItem("Count.flw"))).to.equal(
        "submitFlowAsBackgroundJob",
      );
      expect(provider.availableActions(fileItem("test.sas"))).to.equal(
        "submitAsBackgroundJob",
      );
    });

    it("is not offered for the recycle bin", () => {
      expect(provider.availableActions(fileItem("old.flw", true))).to.equal("");
    });
  });
});
