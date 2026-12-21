---
name: dependency-update
description: Update cyd's dependencies (npm, GitHub Actions, Docker base image) and resolve dependency-audit findings. Use when asked to update or upgrade dependencies, when working a "Dependency audit findings" issue, or when fixing a reported vulnerability in a dependency.
---

# Cyd dependency update

Each step ends on a criterion; it must pass before the next.

## 1. Reproduce the audit

Run `node scripts/dependency-audit.mjs --out /tmp/findings.md`. Exit 1 means high/critical
vulnerabilities were found; the report is written to `/tmp/findings.md` (and stdout).
For a findings issue, every row in the issue body must be either fixed or explicitly
allowlisted before you finish.

## 2. Branch

Create one branch per update pass off `main`, e.g. `chore/dependency-update-2026-12`.
Done when the branch is checked out.

## 3. Triage — the decision gate

Sort every pending item (outdated packages, Actions refs, anything from the audit) into
**routine** or **consequential**. Consequential means anything where a reasonable
developer could go either way:

- a **major bump** with breaking API changes, or where the release notes flag a migration
- a **deprecated-package migration** (the update replaces one package with another)
- changes that ripple into **production code** beyond a mechanical type fix
- a **trade-off update**: staying back is defensible or the new version changes runtime behavior
- **Electron and electron-forge bumps** (native ABI, fuses, notarize/signing interplay)
- **GitHub Actions major bumps**

Apply the routine updates yourself (step 4). For each consequential one, stop and put the
decision to the user: what changed, the options (update now / pin and wait / migrate), and
your recommendation with reasoning — then wait for their call before touching that package.
Done when every item is sorted, and every consequential one has an explicit user decision
recorded in the PR body.

## 4. Update dependencies

- **npm** (single lockfile at the repo root covering the `archive-static-sites/x-archive`
  workspace): for each approved package, `npm install <pkg>@latest` (or `-D` for dev deps),
  `npm update` for in-range bumps, and `npm install <pkg>@latest -w x-archive` for
  workspace-only manifests. Commit `package.json` and `package-lock.json` together.
- **Overrides and allowScripts**: for every `overrides` entry in package.json, check with
  `npm ls <pkg>` whether the pinned problem is fixed upstream; remove stale overrides or
  bump them. Keep `allowScripts` in sync with reality — npm 12 refuses to run install
  scripts for packages not listed there, so a newly-arrived transitive dep with a
  postinstall (better-sqlite3, esbuild, …) breaks `npm ci` until allowlisted. Note every
  override/allowScripts change in the PR body.
- **GitHub Actions**: bump `uses:` refs in `.github/workflows/` to the latest major
  (consequential → the gate in step 3 applies).
- **Dockerfile**: never change the `node:*-bookworm` tag or the `bookworm` codename without
  explicit user approval — the bookworm base is a deliberate glibc floor for Linux
  releases. If a new Node LTS major is out, surface it as a decision, don't apply it.
- Re-run `node scripts/dependency-audit.mjs` at the end: nothing left behind except items
  pinned for a recorded reason or awaiting a decision from step 3.

## 5. Verify

All of these pass on the branch before opening the PR:

- `npm run lint`
- `xvfb-run -a npm run test:ci` (the exact CI invocation; `xvfb` and a rebuilt
  better-sqlite3 for Electron are required — see Gotchas)
- `node scripts/dependency-audit.mjs` — every vulnerability row either fixed or
  allowlisted (allowlist entries need a reason and a removal condition)

## 6. Deliver

`gh pr create` against `main`. PR body includes:

- every bump, grouped by root deps / x-archive workspace / dev deps / GitHub Actions
- triage decisions for each consequential item (or "none")
- overrides/allowScripts changes, if any
- allowlist additions/removals, with reasons
- verification results (lint, tests, audit)
- `Fixes #N` if this resolves a findings issue, otherwise `Refs #N`
- the authorship footer: `_(This was written by an LLM.)_`

# Gotchas

- **One lockfile, two manifests.** The root `package-lock.json` covers
  `archive-static-sites/x-archive` (npm workspaces). Do not create a second lockfile;
  update both manifests in the same branch and commit the single root lockfile.
- **npm 12 install scripts.** `allowScripts` in package.json gates which packages may run
  install scripts (the Dockerfile installs `npm@12.0.2` globally for exactly this reason).
  New transitive deps with postinstalls will break `npm ci` until allowlisted.
- **better-sqlite3 native module.** After bumping Electron or better-sqlite3, the ABI may
  mismatch. CI rebuilds it against Electron headers before running tests; locally, mirror
  that with `npm run rebuild` (or `npm_config_runtime=electron npm_config_target=<version>
  npm rebuild better-sqlite3`) or tests crash on load. The repo has both `rebuild` and
  `rebuild-clean` scripts for this.
- **Electron major bumps** are not routine: expect fuse/notarize/maker friction and native
  rebuilds. Always route through the triage gate.
- **Overrides mask updates.** `npm ls <pkg>` shows what an override resolves to — check it
  before assuming a bump took effect.
- **`npm outdated` shows direct deps only** and its `wanted` column respects semver ranges;
  moving a major requires `npm install <pkg>@latest` (and the gate).
- **Allowlist hygiene.** `scripts/dependency-audit-allowlist.json` is keyed by GHSA id.
  Every entry needs a reason and a removal condition; delete entries once a fix ships, or
  the audit stays red forever on a stale exception.
- **gh auth** is required for the Actions-drift check (`gh api`); without it the check is
  skipped with a warning, not an error.
- **Minimum release age / exclusions.** Unlike pnpm setups, npm here has no cooldown on
  brand-new releases — prefer versions that have been out a few days, and say so if a
  bleeding-edge pin is deliberate.
