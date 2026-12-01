# Changelog

What changed for users, newest first. Dates are those of the npm publication unless stated otherwise. This file was rebuilt from the git history and the npm registry; versions before 4.0.0 were not published on npm under the name `depsonar`.

## Unreleased (on the main branch, not on npm yet)

- **A call without a scope no longer scans every project.** The ten tools that can cover several projects (`depsonar_audit`, `depsonar_secrets`, `depsonar_licenses`, `depsonar_cve`, `depsonar_live_cve`, `depsonar_deprecated`, `depsonar_migrate`, `depsonar_docker`, `depsonar_actions`, `depsonar_envcheck`) now need `project`, `directory` or `all: true`.
- **An argument a tool does not declare is refused** instead of being dropped in silence. `depsonar_audit` called with `path` instead of `project` used to audit every project and run past the client's time limit.
- **Usage instructions are sent to the MCP client at connection**: which tool to start with, and to preview an update and wait for the user's agreement before applying it.
- **Dependencies**: zod 4.6.7, which fixes a high-severity memory exhaustion advisory (GHSA-mrhx-c7xc-m3w5) that has no fix in zod 3; proxy-addr 2.0.8.

## 4.1.0 (2026-11-18)

- **`depsonar_check` on Rust without `cargo-outdated`**: the check used to answer "up to date" without looking. It now reads `cargo update --dry-run --verbose`.
- **Sub-projects are checked**: `depsonar_check` covers every folder that has its own lockfile (an npm client next to a Rust crate, the apps of a monorepo), not only the root.
- **A failed check is reported as failed**, not as "up to date". `depsonar_scan`, `depsonar_update_all` and `depsonar_infra` carry on with the other projects and mark the one that failed.
- **`npm outdated` without `node_modules`** no longer breaks the report: the package is shown as "not installed".
- **A `0.x` version that changes its minor number is a major update** (`0.12` to `0.13`), as semver and cargo treat it.
- **`depsonar_live_cve` reads the lockfile**: Node packages come from `package-lock.json` or `pnpm-lock.yaml`, indirect dependencies included, instead of the direct dependencies of `package.json`.
- **`depsonar_live_cve` shows each advisory in full** (summary, severity, fixed version) instead of "No description" and a default severity. RustSec informational notices (unmaintained, unsound) are warnings and are no longer counted as vulnerabilities.
- **A network or HTTP error from osv.dev is reported.** It used to be ignored, and the packages concerned passed as clean.
- **`depsonar_cve` no longer shows a green result from an old list**: when the built-in list is more than 30 days old and nothing matches, the report gives the date of the list and points to `depsonar_live_cve` and `depsonar_audit`.
- **`depsonar_audit` and `depsonar_cve` find the lockfiles of monorepos and sub-folders**, read the `pnpm audit` format, and report a failed audit instead of a clean one.
- **Dependencies**: MCP SDK 1.32.2, hono 4.13.19 and eight other packages with known advisories, updated without a major version.
- **Releases are published from GitHub Actions** with npm Trusted Publishing: no npm token is stored, and each version carries a provenance attestation.

## 4.0.1 (tagged 2026-10-28, on npm 2026-11-14)

- **Automatic updates without restarting the MCP client.** The client starts a supervisor (`bin/supervise.cjs`) that runs the server as a child process, installs new npm releases in the background and switches to them when no request is in flight, with a rollback if a version fails to start. `NO_UPDATE_NOTIFIER=1` or `SOFLUTION_AUTO_UPDATE=0` turns it off.
- Install instructions use `depsonar@latest`.

## 4.0.0 (on npm 2026-02-19; GitHub release and MCP Registry 2026-10-26)

First version published as `depsonar`.

- **New tools**: `depsonar_live_cve` (vulnerability scan through the osv.dev API), `depsonar_changelog`, `depsonar_migrate` (Svelte 4 to 5, Next.js), `depsonar_docs` and `depsonar_search_package`.
- **npm updates go through `npm-check-updates`**: `npm update` alone stays within the ranges of `package.json`.
- **`--dashboard` and `--daemon`**: a local web dashboard with a built-in scheduler, and the same scheduler without the page.
- **Renamed** to depsonar: tools, config file (`~/.depsonarrc.json`) and cache file (`~/.depsonar-cache.json`).
- From 2026-10-26: a `.mcpb` bundle for the Claude desktop app is attached to each GitHub release, and the server is listed in the official MCP Registry as `com.soflution/depsonar`.
