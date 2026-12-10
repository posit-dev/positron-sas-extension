// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The job lists of the SAS and Clinical Acceleration containers are groups of
// one view each. Their title-bar buttons became buttons on the group rows:
// check that none got lost and that nothing points at the old views.
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

// Walk up to the extension manifest: this runs both from client/test
// (ts-node) and from client/out/test (VS Code host), and client/ has its own
// package.json without contributions.
let root = __dirname;
while (!fs.existsSync(path.join(root, "package.nls.json"))) {
  root = path.dirname(root);
}
const pkg = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
);
const menus: Record<string, MenuEntry[]> = pkg.contributes.menus;
const views: Record<string, { id: string }[]> = pkg.contributes.views;

const OLD_VIEWS = [
  "sasbackgroundjobsprovider",
  "sasjobsprovider",
  "sasjobschedulesprovider",
  "clinicaljobsprovider",
  "clinicaljobschedulesprovider",
];

/** Commands on a group row, inline (a button) or in its context menu. */
const onGroup = (view: string, group: string, inline: boolean) =>
  menus["view/item/context"]
    .filter(
      (m) =>
        (m.when ?? "").startsWith(`view == ${view} && `) &&
        (m.when ?? "").includes(`/;jobsGroup;${group};/`) &&
        (m.group ?? "").startsWith("inline") === inline,
    )
    .map((m) => m.command);

describe("Jobs views", () => {
  it("has one jobs view per container", () => {
    const sas = views["sas-view-container"].map((v) => v.id);
    const clinical = views["sas-clinical-view-container"].map((v) => v.id);
    expect(sas).to.include("sasjobsview");
    expect(clinical).to.include("clinicaljobsview");
    OLD_VIEWS.forEach((id) => {
      expect(sas).not.to.include(id);
      expect(clinical).not.to.include(id);
    });
  });

  it("refers to none of the old views", () => {
    const text = JSON.stringify(pkg.contributes);
    OLD_VIEWS.forEach((id) => expect(text).not.to.include(id));
  });

  it("keeps every former title-bar button, on a group row or the view", () => {
    const expected: [string, string, string][] = [
      ["sasjobsview", "background", "SAS.backgroundJobs.refresh"],
      ["sasjobsview", "sasJobs", "SAS.sasJobs.refresh"],
      ["sasjobsview", "schedules", "SAS.sasJobSchedules.new"],
      ["sasjobsview", "schedules", "SAS.sasJobSchedules.refresh"],
      ["clinicaljobsview", "runs", "SAS.clinical.jobs.refresh"],
      ["clinicaljobsview", "runs", "SAS.clinical.jobs.clearFinished"],
      ["clinicaljobsview", "runs", "SAS.clinical.jobs.showHidden"],
      ["clinicaljobsview", "runs", "SAS.clinical.jobs.hideHidden"],
      ["clinicaljobsview", "schedules", "SAS.clinical.schedule.new"],
      ["clinicaljobsview", "schedules", "SAS.clinical.schedules.refresh"],
      ["clinicaljobsview", "schedules", "SAS.clinical.schedules.showAll"],
      ["clinicaljobsview", "schedules", "SAS.clinical.schedules.showMine"],
    ];
    for (const [view, group, command] of expected) {
      expect(onGroup(view, group, true), `${command} button`).to.include(
        command,
      );
      expect(onGroup(view, group, false), `${command} menu`).to.include(
        command,
      );
    }
    // Restore All was in the title bar's "..." menu; now in the row's menu.
    expect(onGroup("clinicaljobsview", "runs", false)).to.include(
      "SAS.clinical.jobs.restoreAll",
    );
    // The compute context applies to every background job: view title.
    const title = menus["view/title"].map((m) => [m.command, m.when]);
    expect(title).to.deep.include([
      "SAS.backgroundJobs.chooseComputeContext",
      "view == sasjobsview",
    ]);
  });

  it("refreshes the whole view from its title bar", () => {
    const title = menus["view/title"].map((m) => [m.command, m.when]);
    expect(title).to.deep.include(["SAS.jobs.refresh", "view == sasjobsview"]);
    expect(title).to.deep.include([
      "SAS.clinical.jobsView.refresh",
      "view == clinicaljobsview",
    ]);
  });
});
