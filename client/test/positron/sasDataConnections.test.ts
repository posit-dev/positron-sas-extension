// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import sinon from "sinon";

import type { PositronApi } from "../../src/positron/positron-types";
import {
  SasDataConnectionSource,
  SasDataConnectionsDriver,
  isDataConnectionsPaneActive,
} from "../../src/positron/sasDataConnections";

function makeSource(profileName = "Viya"): SasDataConnectionSource {
  return {
    profileName,
    host: "https://viya.example.com",
    client: {
      getLibraryList: sinon.stub().resolves(["SASHELP", "WORK"]),
      getLibraryMembers: sinon.stub().resolves([
        { name: "CLASS", type: "DATA" },
        { name: "VCOLUMN", type: "VIEW" },
      ]),
      getDatasetColumns: sinon.stub().resolves([
        { name: "Name", type: "char", length: 8 },
        { name: "Age", type: "num", length: 8 },
      ]),
      getDatasetProperties: sinon.stub().resolves({
        lib: "SASHELP",
        mem: "CLASS",
        memtype: "DATA",
        label: "Student Data",
        rows: 19,
        columns: 2,
        sortedBy: [],
      }),
    },
    openDataExplorer: sinon.stub(),
  };
}

describe("isDataConnectionsPaneActive", () => {
  const withDriverApi = {
    dataConnections: { registerDriver: () => ({ dispose() {} }) },
  } as unknown as PositronApi;
  const legacyApi = {} as PositronApi;

  it("is true when the API exists and the setting is on", () => {
    expect(isDataConnectionsPaneActive(withDriverApi, true)).to.be.true;
  });

  it("is false when the setting is off or unset", () => {
    expect(isDataConnectionsPaneActive(withDriverApi, false)).to.be.false;
    expect(isDataConnectionsPaneActive(withDriverApi, undefined)).to.be.false;
  });

  it("is false on Positron builds without the Data Connections API", () => {
    expect(isDataConnectionsPaneActive(legacyApi, true)).to.be.false;
  });
});

describe("SasDataConnectionsDriver", () => {
  it("discovers one connection per registered session", async () => {
    const driver = new SasDataConnectionsDriver();
    const changed = sinon.spy();
    driver.onDidChange(changed);

    const registration = driver.addSource(makeSource("Viya"));
    expect(changed.callCount).to.equal(1);
    expect(await driver.discoverConnections()).to.deep.equal([
      {
        id: "Viya",
        name: "SAS (Viya)",
        description: "https://viya.example.com",
        mechanismId: "session",
        parameters: { profile: "Viya", content: "libraries" },
      },
    ]);

    registration.dispose();
    expect(changed.callCount).to.equal(2);
    expect(await driver.discoverConnections()).to.deep.equal([]);
  });

  it("keeps a restarted session when the old registration is disposed", async () => {
    const driver = new SasDataConnectionsDriver();
    const first = driver.addSource(makeSource("Viya"));
    const restarted = makeSource("Viya");
    driver.addSource(restarted);

    first.dispose();
    expect(await driver.discoverConnections()).to.have.length(1);

    const connection = await driver.connect("session", { profile: "Viya" });
    await connection.getChildren();
    expect(restarted.client.getLibraryList).to.have.property("callCount", 1);
  });

  it("rejects connecting to a profile without a running session", async () => {
    const driver = new SasDataConnectionsDriver();
    let error: unknown;
    try {
      await driver.connect("session", { profile: "Missing" });
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.include(
      'No running SAS session for profile "Missing"',
    );
  });

  it("browses libraries, members and columns", async () => {
    const driver = new SasDataConnectionsDriver();
    const source = makeSource();
    driver.addSource(source);
    const connection = await driver.connect("session", { profile: "Viya" });

    const libraries = await connection.getChildren();
    expect(
      libraries.map(({ name, kind, path }) => ({ name, kind, path })),
    ).to.deep.equal([
      { name: "SASHELP", kind: "schema", path: "SASHELP" },
      { name: "WORK", kind: "schema", path: "WORK" },
    ]);

    const members = await libraries[0].getChildren!();
    expect(
      members.map(({ name, kind, path }) => ({ name, kind, path })),
    ).to.deep.equal([
      { name: "CLASS", kind: "table", path: "SASHELP.CLASS" },
      { name: "VCOLUMN", kind: "view", path: "SASHELP.VCOLUMN" },
    ]);
    expect(source.client.getLibraryMembers)
      .to.have.property("firstCall")
      .with.nested.property("args[0]", "SASHELP");

    const fields = await members[0].getChildren!();
    expect(fields).to.deep.equal([
      { name: "Name", kind: "field", dataType: "char(8)" },
      { name: "Age", kind: "field", dataType: "num" },
    ]);
  });

  it("previews a table in the Data Explorer", async () => {
    const driver = new SasDataConnectionsDriver();
    const source = makeSource();
    driver.addSource(source);
    const connection = await driver.connect("session", { profile: "Viya" });
    const [sashelp] = await connection.getChildren();
    const [cls] = await sashelp.getChildren!();

    await cls.preview!();
    expect(
      (source.openDataExplorer as sinon.SinonStub).calledOnceWith(
        "SASHELP",
        "CLASS",
      ),
    ).to.be.true;
  });

  it("reports the connection as disconnected once the session ends", async () => {
    const driver = new SasDataConnectionsDriver();
    const registration = driver.addSource(makeSource());
    const connection = await driver.connect("session", { profile: "Viya" });
    expect(await connection.isConnected()).to.be.true;

    registration.dispose();
    expect(await connection.isConnected()).to.be.false;
  });

  describe("server files", () => {
    function makeFilesSource() {
      const source = makeSource("Viya");
      source.serverFiles = {
        listDirectory: sinon.stub().callsFake(async (segments: string[]) =>
          segments.length === 0
            ? [
                { name: "code", isDirectory: true },
                { name: "data.sas7bdat", isDirectory: false },
              ]
            : [{ name: "hello.sas", isDirectory: false }],
        ),
        readFile: sinon.stub().resolves("proc print data=sashelp.class; run;"),
        getProperties: sinon
          .stub()
          .resolves({ size: 35, modified: "2026-10-18T12:00:00Z" }),
      };
      return source;
    }

    it("discovers a server files connection only for sources that have one", async () => {
      const driver = new SasDataConnectionsDriver();
      driver.addSource(makeSource("Local"));
      driver.addSource(makeFilesSource());
      const discovered = await driver.discoverConnections();
      expect(
        discovered.map((c) => [c.name, c.parameters.content]),
      ).to.deep.equal([
        ["SAS (Local)", "libraries"],
        ["SAS (Viya)", "libraries"],
        ["SAS Server Files (Viya)", "files"],
      ]);
    });

    it("rejects server files for a profile without them", async () => {
      const driver = new SasDataConnectionsDriver();
      driver.addSource(makeSource("Local"));
      let error: unknown;
      try {
        await driver.connect("session", { profile: "Local", content: "files" });
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.include("Server files are not available");
    });

    it("browses folders and shows file content in the details", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeFilesSource();
      driver.addSource(source);
      const connection = await driver.connect("session", {
        profile: "Viya",
        content: "files",
      });

      const root = await connection.getChildren();
      expect(
        root.map(({ name, kind, path }) => ({ name, kind, path })),
      ).to.deep.equal([
        { name: "code", kind: "directory", path: "/code" },
        { name: "data.sas7bdat", kind: "file", path: "/data.sas7bdat" },
      ]);

      const [file] = await root[0].getChildren!();
      expect(file).to.include({
        name: "hello.sas",
        kind: "file",
        path: "/code/hello.sas",
      });
      const details = await file.getDetails!();
      expect(details.sections).to.deep.equal([
        {
          kind: "properties",
          properties: [
            { name: "Path", value: "/code/hello.sas" },
            { name: "Size", value: "35 bytes" },
            { name: "Modified", value: "2026-10-18T12:00:00Z" },
          ],
        },
        {
          kind: "code",
          title: "Content",
          languageId: "sas",
          code: "proc print data=sashelp.class; run;",
        },
      ]);
      expect(
        (source.serverFiles!.readFile as sinon.SinonStub).calledOnceWith([
          "code",
          "hello.sas",
        ]),
      ).to.be.true;
    });

    it("does not read binary or large files", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeFilesSource();
      driver.addSource(source);
      const connection = await driver.connect("session", {
        profile: "Viya",
        content: "files",
      });
      const [, dataset] = await connection.getChildren();
      const binary = await dataset.getDetails!();
      expect(binary.description).to.include("Binary file");
      expect(binary.sections.map((s) => s.kind)).to.deep.equal(["properties"]);

      (source.serverFiles!.getProperties as sinon.SinonStub).resolves({
        size: 10 * 1024 * 1024,
      });
      const [folder] = await connection.getChildren();
      const [big] = await folder.getChildren!();
      const large = await big.getDetails!();
      expect(large.description).to.include("too large");
      expect((source.serverFiles!.readFile as sinon.SinonStub).called).to.be
        .false;
    });

    it("opens datasets in the Data Explorer when the session can", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeFilesSource();
      const open = sinon.stub().resolves();
      source.openServerDataFile = open;
      driver.addSource(source);
      const connection = await driver.connect("session", {
        profile: "Viya",
        content: "files",
      });
      const [, dataset] = await connection.getChildren();
      expect(dataset).to.include({ name: "data.sas7bdat", kind: "table" });
      await dataset.preview!();
      expect(open.calledOnceWith(["data.sas7bdat"])).to.be.true;
      const details = await dataset.getDetails!();
      expect(details.description).to.include("Data Explorer");
      expect((source.serverFiles!.readFile as sinon.SinonStub).called).to.be
        .false;
    });
  });
});

describe("SasDataConnectionsDriver dataset details", () => {
  async function classNode(tableSections: boolean) {
    const driver = new SasDataConnectionsDriver(tableSections);
    driver.addSource(makeSource());
    const connection = await driver.connect("session", { profile: "Viya" });
    const [sashelp] = await connection.getChildren();
    const [cls] = await sashelp.getChildren!();
    return cls;
  }

  it("shows the properties and a table of columns", async () => {
    const details = await (await classNode(true)).getDetails!();
    expect(details.description).to.equal("Dataset in SASHELP");
    expect(details.sections[0]).to.deep.include({ kind: "properties" });
    const properties =
      details.sections[0].kind === "properties"
        ? details.sections[0].properties
        : [];
    expect(properties).to.deep.include({ name: "Label", value: "Student Data" });
    expect(properties).to.deep.include({ name: "Rows", value: "19" });
    expect(details.sections[1]).to.deep.equal({
      kind: "table",
      title: "Columns",
      columns: ["#", "Name", "Type", "Length", "Format", "Informat", "Label"],
      rows: [
        ["1", "Name", "Character", "8", "", "", ""],
        ["2", "Age", "Numeric", "8", "", "", ""],
      ],
    });
  });

  it("shows the columns as text before Positron 2026.11", async () => {
    const details = await (await classNode(false)).getDetails!();
    expect(details.sections[1]).to.deep.include({
      kind: "code",
      title: "Columns",
    });
  });

  describe("refreshLibrariesIfChanged", () => {
    let clock: sinon.SinonFakeTimers;
    beforeEach(() => {
      clock = sinon.useFakeTimers();
    });
    afterEach(() => clock.restore());

    // Plays Positron: asks what is discoverable whenever the driver changes.
    function watch(driver: SasDataConnectionsDriver) {
      const seen: string[][] = [];
      driver.onDidChange(() => {
        void driver
          .discoverConnections()
          .then((found) => seen.push(found.map(({ id }) => id)));
      });
      return seen;
    }

    async function refresh(driver: SasDataConnectionsDriver) {
      const done = driver.refreshLibrariesIfChanged("Viya");
      await clock.tickAsync(5000);
      await done;
    }

    async function listed(driver: SasDataConnectionsDriver) {
      await (
        await driver.connect("session", { profile: "Viya" })
      ).getChildren();
    }

    it("leaves the connection out for one cycle when a libref appeared", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeSource();
      driver.addSource(source);
      await listed(driver);
      const seen = watch(driver);

      const getLibraryList = sinon.stub().resolves(["SASHELP", "SDTM", "WORK"]);
      source.client.getLibraryList = getLibraryList;
      await refresh(driver);

      expect(seen).to.deep.equal([[], ["Viya"]]);
      expect(getLibraryList.lastCall.args).to.deep.equal(["background"]);
    });

    it("refreshes in place when Positron listens to onDidChangeChildren", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeSource();
      driver.addSource(source);
      const connection = await driver.connect("session", { profile: "Viya" });
      // What Positron does from posit-dev/positron#17720 on, when it connects.
      const refreshed = sinon.spy();
      connection.onDidChangeChildren!(refreshed);
      await connection.getChildren();
      const seen = watch(driver);

      source.client.getLibraryList = sinon
        .stub()
        .resolves(["SASHELP", "SDTM", "WORK"]);
      await refresh(driver);

      expect({ refreshed: refreshed.callCount, seen }).to.deep.equal({
        refreshed: 1,
        seen: [],
      });
    });

    it("falls back to reconnecting once Positron stopped listening", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeSource();
      driver.addSource(source);
      const connection = await driver.connect("session", { profile: "Viya" });
      const subscription = connection.onDidChangeChildren!(() => {});
      subscription.dispose();
      subscription.dispose();
      await connection.getChildren();
      const seen = watch(driver);

      source.client.getLibraryList = sinon
        .stub()
        .resolves(["SASHELP", "SDTM", "WORK"]);
      await refresh(driver);

      expect(seen).to.deep.equal([[], ["Viya"]]);
    });

    describe("when a console starts or reconnects", () => {
      // Lets the timers of a reconnect run out.
      const settle = () => clock.tickAsync(5000);

      it("refreshes in place, without comparing libraries", async () => {
        const driver = new SasDataConnectionsDriver();
        const first = makeSource();
        driver.addSource(first);
        const connection = await driver.connect("session", { profile: "Viya" });
        const refreshed = sinon.spy();
        connection.onDidChangeChildren!(refreshed);
        await connection.getChildren();

        const restarted = makeSource();
        driver.addSource(restarted);
        await settle();

        expect(refreshed.callCount).to.equal(1);
        expect(restarted.client.getLibraryList).to.have.property(
          "callCount",
          0,
        );
      });

      it("reconnects on Positron without the event, also after the old console ended", async () => {
        const driver = new SasDataConnectionsDriver();
        const registration = driver.addSource(makeSource());
        await listed(driver);
        const seen = watch(driver);

        registration.dispose();
        driver.addSource(makeSource());
        await settle();

        // The ended console, the new one, then the cycle without it.
        expect(seen).to.deep.equal([[], ["Viya"], [], ["Viya"]]);
      });

      it("does nothing when the pane never listed the profile's libraries", async () => {
        const driver = new SasDataConnectionsDriver();
        driver.addSource(makeSource());
        const seen = watch(driver);

        driver.addSource(makeSource());
        await settle();

        expect(seen).to.deep.equal([["Viya"]]);
      });

      it("does nothing once Positron closed the connection", async () => {
        const driver = new SasDataConnectionsDriver();
        driver.addSource(makeSource());
        const connection = await driver.connect("session", { profile: "Viya" });
        await connection.getChildren();
        await connection.disconnect();
        const seen = watch(driver);

        driver.addSource(makeSource());
        await settle();

        expect(seen).to.deep.equal([["Viya"]]);
      });
    });

    it("does nothing when the libraries are the same", async () => {
      const driver = new SasDataConnectionsDriver();
      driver.addSource(makeSource());
      await listed(driver);
      const seen = watch(driver);

      await refresh(driver);

      expect(seen).to.deep.equal([]);
    });

    it("does nothing when the pane never listed the libraries", async () => {
      const driver = new SasDataConnectionsDriver();
      const source = makeSource();
      driver.addSource(source);
      const seen = watch(driver);

      await refresh(driver);

      expect(seen).to.deep.equal([]);
      expect(source.client.getLibraryList).to.have.property("callCount", 0);
    });
  });
});
