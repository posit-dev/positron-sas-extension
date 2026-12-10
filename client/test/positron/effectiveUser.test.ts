// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  UserStore,
  accountDiffersFromSession,
  describeUsers,
  differsFromLocal,
  effectiveUserName,
} from "../../src/components/effectiveUser";
import {
  SESSION_USER_CODE,
  parseSessionUser,
} from "../../src/positron/sasClient";

describe("parseSessionUser", () => {
  it("reads the user, host and operating system", () => {
    const log =
      "~~SAS_START~~\nSASUSER=sasdemo|compute-7|LIN X64\n~~SAS_END~~\n";
    expect(parseSessionUser(log)).to.deep.equal({
      user: "sasdemo",
      host: "compute-7",
      os: "LIN X64",
    });
  });

  it("leaves out what SAS did not report", () => {
    const log = "~~SAS_START~~\nSASUSER=sasdemo||\n~~SAS_END~~";
    expect(parseSessionUser(log)).to.deep.equal({
      user: "sasdemo",
      host: undefined,
      os: undefined,
    });
  });

  it("ignores log noise around the markers", () => {
    const log = [
      "NOTE: Some other output",
      "SASUSER=not-this-one|x|y",
      "~~SAS_START~~",
      "SASUSER=carol|h|WIN",
      "~~SAS_END~~",
      "SASUSER=nor-this|x|y",
    ].join("\n");
    expect(parseSessionUser(log)?.user).to.equal("carol");
  });

  it("returns undefined when there is no record or no user", () => {
    expect(parseSessionUser("")).to.equal(undefined);
    expect(parseSessionUser("~~SAS_START~~\n~~SAS_END~~")).to.equal(undefined);
    expect(parseSessionUser("~~SAS_START~~\nSASUSER=||\n~~SAS_END~~")).to.equal(
      undefined,
    );
  });

  it("asks SAS for the three automatic variables", () => {
    expect(SESSION_USER_CODE).to.include("&sysuserid");
    expect(SESSION_USER_CODE).to.include("&syshostname");
    expect(SESSION_USER_CODE).to.include("&sysscp");
  });
});

describe("effective user", () => {
  it("prefers the user SAS reports over the signed-in account", () => {
    expect(
      effectiveUserName({
        account: { user: "alice" },
        session: { user: "svc_runas" },
      }),
    ).to.equal("svc_runas");
    expect(effectiveUserName({ account: { user: "alice" } })).to.equal("alice");
    expect(effectiveUserName({})).to.equal(undefined);
    expect(effectiveUserName(undefined)).to.equal(undefined);
  });

  it("compares with the local account without regard to case", () => {
    expect(differsFromLocal({ session: { user: "Alice" } }, "alice")).to.equal(
      false,
    );
    expect(differsFromLocal({ session: { user: "bob" } }, "alice")).to.equal(
      true,
    );
    expect(differsFromLocal(undefined, "alice")).to.equal(false);
    // Nothing to compare with when the local account is unknown.
    expect(differsFromLocal({ session: { user: "bob" } }, "")).to.equal(false);
  });

  it("notices a sign-in that is not the SAS session user", () => {
    expect(
      accountDiffersFromSession({
        account: { user: "alice" },
        session: { user: "ALICE" },
      }),
    ).to.equal(false);
    expect(
      accountDiffersFromSession({
        account: { user: "alice" },
        session: { user: "svc" },
      }),
    ).to.equal(true);
    expect(accountDiffersFromSession({ account: { user: "alice" } })).to.equal(
      false,
    );
  });

  it("describes nothing when no user is known", () => {
    expect(describeUsers(undefined, "alice")).to.deep.equal({
      rows: [],
      notes: [],
    });
  });

  it("describes the same user quietly", () => {
    const text = describeUsers(
      { session: { user: "alice", host: "h1" } },
      "alice",
    );
    expect(text.rows).to.deep.equal([
      ["SAS user", "alice"],
      ["SAS host", "h1"],
      ["Local account", "alice"],
    ]);
    expect(text.notes).to.deep.equal([]);
  });

  it("flags another local account and another signed-in user", () => {
    const text = describeUsers(
      {
        account: { user: "alice", name: "Alice A." },
        session: { user: "svc" },
      },
      "bob",
    );
    expect(text.rows.map(([label]) => label)).to.deep.equal([
      "SAS user",
      "Name",
      "Local account",
      "Signed in as",
    ]);
    expect(text.notes).to.have.length(2);
  });

  it("translates through the function it is given", () => {
    const text = describeUsers(
      { session: { user: "a" } },
      "b",
      (m) => `<${m}>`,
    );
    expect(text.rows[0][0]).to.equal("<SAS user>");
    expect(text.notes[0]).to.equal("<This is not your local account.>");
  });
});

describe("UserStore", () => {
  it("keeps the account and the session apart, and tells listeners", () => {
    const store = new UserStore();
    let changes = 0;
    store.onDidChange(() => changes++);
    store.setAccount("Viya", { user: "alice" });
    store.setSession("Viya", { user: "svc" });
    expect(store.get("Viya")).to.deep.equal({
      account: { user: "alice" },
      session: { user: "svc" },
    });
    expect(changes).to.equal(2);
  });

  it("does not notify when nothing changed", () => {
    const store = new UserStore();
    let changes = 0;
    store.setSession("p", { user: "a" });
    store.onDidChange(() => changes++);
    store.setSession("p", { user: "a" });
    store.setAccount("p", undefined);
    expect(changes).to.equal(0);
  });

  it("forgets a profile once both slots are empty", () => {
    const store = new UserStore();
    store.setSession("p", { user: "a" });
    store.setSession("p", undefined);
    expect(store.get("p")).to.equal(undefined);
  });

  it("stops notifying a listener that was disposed", () => {
    const store = new UserStore();
    let changes = 0;
    const listener = store.onDidChange(() => changes++);
    listener.dispose();
    store.setSession("p", { user: "a" });
    expect(changes).to.equal(0);
  });
});

describe("effective user: SAS administrator note", () => {
  it("says when the sign-in acts as SAS administrator", () => {
    const text = describeUsers(
      { account: { user: "michael", sasAdministrator: true } },
      "michael",
    );
    expect(text.notes.join(" ")).to.include("SAS administrator");
    expect(
      describeUsers({ account: { user: "michael" } }, "michael").notes,
    ).to.deep.equal([]);
  });
});
