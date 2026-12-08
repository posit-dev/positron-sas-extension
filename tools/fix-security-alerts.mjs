// Updates the lockfiles of the extension, client, server and website so that
// `npm audit` no longer reports vulnerabilities that a compatible update can
// fix, and writes a Markdown report of what changed and what is still flagged.
// The weekly workflow security-updates.yml runs it and opens a pull request.
//
//   node tools/fix-security-alerts.mjs [--report <file>]
//
// It runs `npm audit fix` (never --force) in each folder, so it only takes
// semver-compatible updates and only edits package-lock.json. What it can't
// fix is listed in the report: that needs a person to raise a dependency's
// range, or to add an `overrides` entry to package.json.
//
// `npm audit` reads the same GitHub Advisory Database as Dependabot alerts,
// and needs no token. Always exits with 0 unless npm itself fails.
import { spawnSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";

const FOLDERS = [".", "client", "server", "website"];
const SEVERITIES = ["critical", "high", "moderate", "low"];
const MAX_PASSES = 3;

const reportIndex = process.argv.indexOf("--report");
const reportPath = reportIndex > 0 ? process.argv[reportIndex + 1] : undefined;
if (reportIndex > 0 && !reportPath) {
  console.error("Usage: node tools/fix-security-alerts.mjs [--report <file>]");
  process.exit(1);
}

const npm = (args, cwd) => {
  const result = spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
};

// `npm audit` exits with 1 when it finds vulnerabilities, so read its JSON
// rather than its exit code.
const audit = (cwd) => {
  const result = npm(["audit", "--package-lock-only", "--json"], cwd);
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new Error(`npm audit in ${cwd} gave no JSON:\n${result.stderr}`);
  }
  if (json.error) {
    throw new Error(`npm audit in ${cwd} failed: ${json.error.summary}`);
  }
  return json;
};

// The advisories behind the vulnerable packages (not the packages that merely
// depend on a vulnerable one), once each.
const advisories = (auditJson) => {
  const byUrl = new Map();
  for (const vulnerability of Object.values(auditJson.vulnerabilities)) {
    for (const via of vulnerability.via) {
      if (typeof via === "object" && !byUrl.has(via.url)) {
        byUrl.set(via.url, via);
      }
    }
  }
  return [...byUrl.values()].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      a.name.localeCompare(b.name),
  );
};

const lockfilePath = (folder) => `${folder}/package-lock.json`;

// package name -> sorted versions, for every copy in the lockfile
const installedVersions = (folder) => {
  const lock = JSON.parse(readFileSync(lockfilePath(folder), "utf8"));
  const versions = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || !entry.version) {
      continue;
    }
    const name = path.split("node_modules/").pop();
    if (!versions.has(name)) {
      versions.set(name, new Set());
    }
    versions.get(name).add(entry.version);
  }
  return versions;
};

const changedPackages = (before, after) => {
  const changes = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const from = [...(before.get(name) ?? [])].sort().join(", ");
    const to = [...(after.get(name) ?? [])].sort().join(", ");
    if (from !== to) {
      changes.push({ name, from, to });
    }
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name));
};

const summarize = (counts) => {
  const parts = SEVERITIES.filter((s) => counts[s] > 0).map(
    (s) => `${counts[s]} ${s}`,
  );
  return parts.length > 0 ? parts.join(", ") : "none";
};

const results = [];
for (const folder of FOLDERS) {
  const versionsBefore = installedVersions(folder);
  const before = audit(folder);
  let current = before;
  for (
    let pass = 0;
    pass < MAX_PASSES && current.metadata.vulnerabilities.total;
    pass++
  ) {
    // A fix can unlock another one, so repeat until nothing improves.
    npm(["audit", "fix", "--package-lock-only", "--no-fund"], folder);
    const next = audit(folder);
    const improved =
      next.metadata.vulnerabilities.total <
      current.metadata.vulnerabilities.total;
    current = next;
    if (!improved) {
      break;
    }
  }
  results.push({
    folder,
    before: before.metadata.vulnerabilities,
    after: current.metadata.vulnerabilities,
    remaining: advisories(current),
    changes: changedPackages(versionsBefore, installedVersions(folder)),
  });
}

const label = (folder) => (folder === "." ? "extension (root)" : folder);
const lines = [
  "| Folder | Flagged before | Flagged after |",
  "| --- | --- | --- |",
  ...results.map(
    (r) =>
      `| ${label(r.folder)} | ${summarize(r.before)} | ${summarize(r.after)} |`,
  ),
  "",
];

const changed = results.filter((r) => r.changes.length > 0);
if (changed.length > 0) {
  lines.push("### Updated packages", "");
  for (const r of changed) {
    lines.push(
      `<details><summary>${label(r.folder)}: ${r.changes.length} package(s)</summary>`,
      "",
      ...r.changes.map(
        (c) => `- \`${c.name}\`: ${c.from || "(new)"} → ${c.to || "(removed)"}`,
      ),
      "",
      "</details>",
      "",
    );
  }
}

const stillFlagged = results.filter((r) => r.remaining.length > 0);
if (stillFlagged.length > 0) {
  lines.push(
    "### Still flagged",
    "",
    "A compatible update can't fix these. They need a higher dependency range, a newer release of the package that pins them, or an `overrides` entry in `package.json`.",
    "",
  );
  for (const r of stillFlagged) {
    lines.push(`**${label(r.folder)}**`, "");
    for (const a of r.remaining) {
      lines.push(
        `- ${a.severity}: \`${a.name}\` ${a.range}: [${a.title}](${a.url})`,
      );
    }
    lines.push("");
  }
}

const report = `${lines.join("\n").trimEnd()}\n`;
console.log(report);
if (reportPath) {
  writeFileSync(reportPath, report);
}
