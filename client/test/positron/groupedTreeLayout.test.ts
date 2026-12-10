// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import { parentOf, rootLayout } from "../../src/components/groupedTreeLayout";

describe("grouped tree layout", () => {
  it("shows a group per available list, in order", () => {
    expect(
      rootLayout([
        { id: "background", available: true },
        { id: "sasJobs", available: true },
        { id: "schedules", available: false },
      ]),
    ).to.deep.equal({ kind: "groups", ids: ["background", "sasJobs"] });
  });

  it("shows a single available list without a group", () => {
    // A local or SSH profile has background jobs only.
    expect(
      rootLayout([
        { id: "background", available: true },
        { id: "sasJobs", available: false },
        { id: "schedules", available: false },
      ]),
    ).to.deep.equal({ kind: "flat", id: "background" });
  });

  it("is empty when no list is available", () => {
    expect(rootLayout([{ id: "background", available: false }])).to.deep.equal({
      kind: "empty",
    });
    expect(rootLayout([])).to.deep.equal({ kind: "empty" });
  });

  it("puts the top items of a list under its group", () => {
    const group = { groupId: "background" };
    const groups = rootLayout([
      { id: "background", available: true },
      { id: "sasJobs", available: true },
    ]);
    expect(parentOf<object>(undefined, group, groups)).to.equal(group);
  });

  it("keeps a parent the list gives itself", () => {
    const group = { groupId: "background" };
    const job = { kind: "job" };
    const layout = rootLayout([
      { id: "background", available: true },
      { id: "sasJobs", available: true },
    ]);
    expect(parentOf<object>(job, group, layout)).to.equal(job);
  });

  it("has no parent for a top item when the list shows without a group", () => {
    const group = { groupId: "background" };
    const flat = rootLayout([{ id: "background", available: true }]);
    expect(parentOf<object>(undefined, group, flat)).to.equal(undefined);
  });
});
