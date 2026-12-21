#!/usr/bin/env node
/**
 * Monthly dependency audit for lockdown-systems/cyd (see .github/workflows/dependency-audit.yml).
 *
 * Checks, in order:
 *   1. npm audit: production and development dependencies evaluated separately,
 *      high severity and above only. The root package-lock.json covers the
 *      archive-static-sites/x-archive workspace, so this covers the whole tree.
 *   2. npm outdated: direct dependencies that have a newer version, grouped by
 *      "root" and "x-archive" (whichever package.json declares them).
 *   3. GitHub Actions: every `uses:` ref in .github/workflows compared against
 *      the action's latest release, using the `gh` CLI. Informational only.
 *   4. Dockerfile: the `FROM node:<major>-<variant>` tag compared against the
 *      latest Node.js LTS major via nodejs.org. Informational only — the
 *      `bookworm` pin is deliberate (glibc floor for Linux releases) and is
 *      never changed by this script.
 *
 * Advisories whose GHSA id is listed in dependency-audit-allowlist.json are
 * ignored (documented there, each with a reason and a removal condition).
 *
 * Writes findings as Markdown to the file given by --out (default
 * dependency-audit-findings.md in cwd) and to stdout. Exits 1 if any
 * high/critical vulnerability remains, 0 otherwise. Outdated packages, Actions
 * drift and Docker base image drift are informational and never affect the
 * exit code. Exits 2 on tool failure (e.g. npm itself fails or returns
 * unparseable output).
 */

import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outFlag = args.indexOf("--out");
const outFile =
  outFlag !== -1 ? args[outFlag + 1] : "dependency-audit-findings.md";

const ALLOWLIST_PATH = join(root, "scripts", "dependency-audit-allowlist.json");

/** Run a command, returning { status, stdout, stderr }. Never throws. */
function run(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  if (res.error) {
    return { status: -1, stdout: "", stderr: String(res.error) };
  }
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

/** Parse JSON from stdout, or return null. */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseAllowlist() {
  try {
    const raw = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    if (!raw || typeof raw !== "object") return {};
    // Ignore meta keys like "$comment".
    return Object.fromEntries(
      Object.entries(raw).filter(([k]) => !k.startsWith("$")),
    );
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
}

/** Minimal semver compare on the first three numeric components. */
function parseVersion(v) {
  const m = String(v).match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function bumpType(current, latest) {
  const cur = parseVersion(current);
  const lat = parseVersion(latest);
  if (!cur || !lat) return "unknown";
  if (lat[0] !== cur[0]) return "major";
  if (lat[1] !== cur[1]) return "minor";
  if (lat[2] !== cur[2]) return "patch";
  return "current";
}

function ghsaOf(via) {
  // npm audit "via" entries that are objects carry the advisory URL like
  // https://github.com/advisories/GHSA-xxxx-yyyy-zzzz
  const url = via.url ?? "";
  const fromUrl = url.split("/").filter(Boolean).pop();
  if (fromUrl && /^GHSA-/i.test(fromUrl)) return fromUrl.toUpperCase();
  return String(via.source ?? "UNKNOWN");
}

const SEVERITY_ORDER = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
const HIGH_PLUS = new Set(["high", "critical"]);

/** Collect high/critical vulnerable packages from an npm audit --json report. */
function collectVulnerabilities(report, where) {
  const findings = [];
  const vulns = report?.vulnerabilities ?? {};
  for (const [pkg, info] of Object.entries(vulns)) {
    if (!HIGH_PLUS.has(info.severity)) continue;
    for (const via of info.via ?? []) {
      if (typeof via === "string") continue; // via is just a dependency name
      if (!HIGH_PLUS.has(via.severity ?? info.severity)) continue;
      findings.push({
        where,
        package: pkg,
        severity: via.severity ?? info.severity,
        title: via.title ?? "(no title)",
        url: via.url ?? "",
        ghsa: ghsaOf(via),
      });
    }
  }
  return findings;
}

async function main() {
  const report = [];
  const warnings = [];
  let toolFailure = false;

  // ---- 1. npm audit (vulnerabilities) ------------------------------------
  const auditAll = run("npm", ["audit", "--json"]);
  const auditProd = run("npm", ["audit", "--omit=dev", "--json"]);
  const allReport = parseJson(auditAll.stdout);
  const prodReport = parseJson(auditProd.stdout);

  if (!allReport) {
    toolFailure = true;
    warnings.push(
      `npm audit did not produce parseable JSON (exit ${auditAll.status}): ${(auditAll.stderr || auditAll.stdout).slice(0, 500)}`,
    );
  }

  const prodFindings = prodReport
    ? collectVulnerabilities(prodReport, "production")
    : [];
  const allFindings = allReport
    ? collectVulnerabilities(allReport, "production")
    : [];
  const prodKeys = new Set(prodFindings.map((f) => `${f.package}|${f.ghsa}`));
  const vulnFindings = [
    ...prodFindings,
    ...allFindings
      .filter((f) => !prodKeys.has(`${f.package}|${f.ghsa}`))
      .map((f) => ({ ...f, where: "development" })),
  ];

  // Dedupe identical advisories hitting multiple packages is intentional to
  // keep, but drop exact duplicates.
  const seen = new Set();
  const uniqueVulns = vulnFindings.filter((f) => {
    const key = `${f.where}|${f.package}|${f.ghsa}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  uniqueVulns.sort(
    (a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9),
  );

  // Allowlist (match GHSA ids case-insensitively)
  const allowlist = Object.fromEntries(
    Object.entries(parseAllowlist()).map(([k, v]) => [k.toUpperCase(), v]),
  );
  const ignored = [];
  const activeVulns = uniqueVulns.filter((f) => {
    if (allowlist[f.ghsa]) {
      ignored.push(`${f.ghsa} (${f.package})`);
      return false;
    }
    return true;
  });

  // ---- 2. npm outdated ---------------------------------------------------
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const xArchivePath = join(
    root,
    "archive-static-sites",
    "x-archive",
    "package.json",
  );
  const xArchivePkg = JSON.parse(readFileSync(xArchivePath, "utf8"));
  const declaredIn = (pkg) => {
    const inRoot = [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ].some((k) => rootPkg[k] && rootPkg[k][pkg]);
    const inX = [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ].some((k) => xArchivePkg[k] && xArchivePkg[k][pkg]);
    if (inRoot && inX) return "root + x-archive";
    if (inX) return "x-archive";
    return "root";
  };

  // npm outdated at the root covers the whole workspace tree. When the same
  // package is outdated for both the root and the x-archive workspace, the
  // JSON value is an array of per-dependent entries with identical versions —
  // collapse them; declaredIn() attributes the row correctly anyway.
  const outdated = new Map(); // name -> {where, current, wanted, latest}
  const outdatedRes = run("npm", ["outdated", "--json"]);
  const outdatedJson = parseJson(outdatedRes.stdout);
  if (
    !outdatedJson ||
    typeof outdatedJson !== "object" ||
    Array.isArray(outdatedJson)
  ) {
    // npm outdated exits 1 when something is outdated — that's normal. Only
    // complain when stdout isn't the expected object shape.
    if (outdatedRes.status > 1 || !outdatedJson) {
      warnings.push(
        `npm outdated did not produce usable output (exit ${outdatedRes.status}): ${(outdatedRes.stderr || outdatedRes.stdout).slice(0, 300)}`,
      );
    }
  } else {
    for (const [name, entry] of Object.entries(outdatedJson)) {
      const info = Array.isArray(entry) ? entry[0] : entry;
      if (!info || typeof info !== "object") continue;
      outdated.set(name, {
        where: declaredIn(name),
        name,
        current: info.current ?? "?",
        wanted: info.wanted ?? "?",
        latest: info.latest ?? "?",
      });
    }
  }
  const outdatedRows = [...outdated.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  // ---- 3. GitHub Actions -------------------------------------------------
  const actionRefs = new Map(); // "owner/repo" -> [{ file, ref }]
  const wfDir = join(root, ".github", "workflows");
  let workflowFiles = [];
  try {
    workflowFiles = readdirSync(wfDir).filter((f) => /\.(yml|yaml)$/.test(f));
  } catch {
    warnings.push("Could not read .github/workflows for the Actions check.");
  }
  const usesRe = /uses:\s*['"]?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([^\s'"#]+)/g;
  for (const file of workflowFiles) {
    const text = readFileSync(join(wfDir, file), "utf8");
    for (const m of text.matchAll(usesRe)) {
      const [, repo, ref] = m;
      if (repo.startsWith(".") || repo.startsWith("/")) continue;
      if (!actionRefs.has(repo)) actionRefs.set(repo, []);
      actionRefs.get(repo).push({ file, ref });
    }
  }

  const gh = (endpoint, jq) =>
    run("gh", jq ? ["api", endpoint, "--jq", jq] : ["api", endpoint]);
  const actionFindings = new Map(); // repo -> { current: Set<ref>, latest }
  for (const [repo, uses] of actionRefs) {
    const refMajor = (ref) => {
      const m = String(ref)
        .replace(/^v/, "")
        .match(/^(\d+)/);
      return m ? Number(m[1]) : null;
    };
    let latestTag = null;
    const rel = gh(`repos/${repo}/releases/latest`, ".tag_name");
    if (rel.status === 0 && rel.stdout.trim()) {
      latestTag = rel.stdout.trim();
    } else {
      const tags = gh(`repos/${repo}/tags?per_page=100`, ".[].name");
      if (tags.status === 0 && tags.stdout.trim()) {
        latestTag = tags.stdout
          .split("\n")
          .map((t) => t.trim())
          .filter(Boolean)
          .sort((a, b) =>
            compareVersions(a.replace(/^v/, ""), b.replace(/^v/, "")),
          )
          .pop();
      }
    }
    if (!latestTag) {
      warnings.push(
        `Could not determine latest release for action ${repo} (gh api failed).`,
      );
      continue;
    }
    const latestMajor = refMajor(latestTag);
    const outdatedRefs = uses.filter(({ ref }) => {
      const current = refMajor(ref);
      return current !== null && latestMajor !== null && current < latestMajor;
    });
    if (outdatedRefs.length > 0) {
      actionFindings.set(repo, {
        latest: latestTag,
        refs: outdatedRefs,
      });
    }
  }

  // ---- 4. Docker base image ----------------------------------------------
  let dockerNote = null;
  try {
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
    const m = dockerfile.match(/^FROM\s+node:(\d+)([^\s]*)/m);
    if (m) {
      const currentMajor = Number(m[1]);
      const variant = m[2] || "(default)";
      try {
        const res = await fetch("https://nodejs.org/dist/index.json", {
          signal: AbortSignal.timeout(10000),
        });
        const releases = await res.json();
        const ltsMajors = releases
          .filter((r) => r.lts)
          .map((r) => parseInt(r.version.slice(1), 10));
        const latestLts = Math.max(...ltsMajors);
        dockerNote = {
          current: `node:${currentMajor}${variant}`,
          latestLts,
          behind: currentMajor < latestLts,
        };
      } catch (err) {
        warnings.push(
          `Could not check nodejs.org for the latest LTS (${err}).`,
        );
      }
    } else {
      warnings.push("Could not find a `FROM node:` line in the Dockerfile.");
    }
  } catch {
    warnings.push("Could not read Dockerfile for the base image check.");
  }

  // ---- Report --------------------------------------------------------------
  const lines = [];
  lines.push("## Dependency audit findings");
  lines.push("");
  lines.push(
    `${new Date().toISOString().slice(0, 10)} — ${activeVulns.length} high/critical vulnerabilit${
      activeVulns.length === 1 ? "y" : "ies"
    }, ${outdatedRows.length} outdated direct ${outdatedRows.length === 1 ? "dependency" : "dependencies"}, ${actionFindings.size} action${actionFindings.size === 1 ? "" : "s"} behind, Docker: ${
      dockerNote
        ? dockerNote.behind
          ? `${dockerNote.current} is behind the latest LTS major (${dockerNote.latestLts})`
          : `${dockerNote.current} is on the current LTS line`
        : "not checked"
    }.`,
  );
  lines.push("");

  lines.push("### Vulnerabilities (high/critical)");
  lines.push("");
  if (activeVulns.length === 0) {
    lines.push("None.");
  } else {
    lines.push("| Where | Package | Severity | Issue |");
    lines.push("| --- | --- | --- | --- |");
    for (const f of activeVulns) {
      const issue = f.url ? `[${f.title}](${f.url})` : f.title;
      lines.push(
        `| ${f.where} | \`${f.package}\` | ${f.severity} | ${issue} |`,
      );
    }
  }
  lines.push("");

  if (ignored.length > 0) {
    lines.push(`Ignored allowlisted advisories: ${ignored.join(", ")}`);
    lines.push("");
  }

  lines.push("### Outdated direct dependencies (informational)");
  lines.push("");
  if (outdatedRows.length === 0) {
    lines.push("None — everything is up to date.");
  } else {
    lines.push("| Where | Package | Current | Wanted | Latest | Bump |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const row of outdatedRows) {
      lines.push(
        `| ${row.where} | \`${row.name}\` | ${row.current} | ${row.wanted} | ${row.latest} | ${bumpType(row.current, row.latest)} |`,
      );
    }
  }
  lines.push("");

  lines.push("### GitHub Actions (informational)");
  lines.push("");
  if (actionFindings.size === 0) {
    lines.push("All action refs are on their latest major version.");
  } else {
    lines.push("| Action | Files | Current | Latest |");
    lines.push("| --- | --- | --- | --- |");
    for (const [repo, info] of [...actionFindings.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const currents = [...new Set(info.refs.map((r) => r.ref))].join(", ");
      const files = [...new Set(info.refs.map((r) => r.file))].join(", ");
      lines.push(`| \`${repo}\` | ${files} | ${currents} | ${info.latest} |`);
    }
  }
  lines.push("");

  lines.push("### Docker base image (informational)");
  lines.push("");
  if (dockerNote) {
    lines.push(
      `Current: \`${dockerNote.current}\`. Latest Node.js LTS major: ${dockerNote.latestLts}. ` +
        "The `bookworm` codename is a deliberate glibc floor for Linux releases — do not change it without maintainer approval.",
    );
  } else {
    lines.push("Not checked.");
  }
  lines.push("");

  if (warnings.length > 0) {
    lines.push("### Warnings");
    lines.push("");
    for (const w of warnings) lines.push(`- ${w}`);
    lines.push("");
  }

  lines.push(
    "Resolve vulnerabilities via the `dependency-update` skill (.agents/skills/dependency-update/SKILL.md), then re-run this audit.",
  );

  const output = lines.join("\n") + "\n";
  writeFileSync(outFile, output);
  process.stdout.write(output);

  if (toolFailure) {
    process.exit(2);
  }
  process.exit(activeVulns.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(`dependency-audit: unexpected failure: ${err?.stack ?? err}`);
  process.exit(2);
});
