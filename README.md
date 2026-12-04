<p align="center">
  <img src="static/banner.png" alt="Depsonar" width="900"/>
</p>
<p align="center">
  <strong>An MCP server that checks, audits and updates the dependencies of the code projects on your computer.</strong><br>
  <sub>Outdated packages, known vulnerabilities, licenses, secrets, runtimes, Docker images and GitHub Actions. Node.js has the deepest support; eight other ecosystems are covered in part.</sub>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/depsonar"><img src="https://img.shields.io/npm/v/depsonar?color=60a5fa&label=npm" alt="npm version"/></a>
  <img src="https://img.shields.io/node/v/depsonar?color=34d399" alt="Node.js version"/>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"/></a>
  <a href="https://glama.ai/mcp/servers/Soflutionltd/depsonar"><img src="https://glama.ai/mcp/servers/Soflutionltd/depsonar/badges/score.svg" alt="Soflutionltd/depsonar MCP server on Glama"/></a>
</p>

<p align="center">
  <a href="cursor://anysphere.cursor-deeplink/mcp/install?name=depsonar&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRlcHNvbmFyQGxhdGVzdCJdfQ=="><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Install in Cursor" /></a>
  &nbsp;&nbsp;
  <a href="https://soflutionltd.github.io/BrandCheck/install.html?name=depsonar&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRlcHNvbmFyQGxhdGVzdCJdfQ=="><img src="https://img.shields.io/badge/Install_via-Web-60a5fa?style=for-the-badge&logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjIiPjxwYXRoIGQ9Ik0xMiAyYTEwIDEwIDAgMSAwIDAgMjAgMTAgMTAgMCAwIDAgMC0yMHoiLz48cGF0aCBkPSJNMiAxMmgyMCIvPjxwYXRoIGQ9Ik0xMiAyYTEwIDEwIDAgMCAxIDggOCAxMCAxMCAwIDAgMS04IDgiLz48cGF0aCBkPSJNMTIgMmExMCAxMCAwIDAgMC04IDggMTAgMTAgMCAwIDAgOCA4Ii8+PC9zdmc+" alt="Install via Web" /></a>
</p>

Depsonar is a local [MCP](https://modelcontextprotocol.io) server. Connected to an AI assistant (Cursor, Claude Code, the Claude desktop app or any other MCP client), it gives the assistant 25 tools to look at the dependencies of your local projects and, when you ask, to update them. It works by running the package managers already installed on your machine (`npm`, `pnpm`, `cargo`, `pip`, `composer`...) and by querying public sources (the npm registry, [osv.dev](https://osv.dev), GitHub). It does not build, deploy or publish anything.

It detects **Node.js**, **Python**, **Rust**, **Go**, **PHP**, **Ruby**, **Dart/Flutter**, **Swift** and **Kotlin/Java** projects. What it can do in each one differs a lot: see [Supported ecosystems](#supported-ecosystems).

---

## Why

Projects started quickly with an AI assistant often ship with dependencies that nobody looks at again. Depsonar gives the assistant the means to answer "what is outdated or vulnerable in this project?" from inside the conversation, across every project of a folder, and to run the update when you decide to.

## Is it for you?

- **Yes, if you work with an AI coding agent on several local projects** and want to ask it what is outdated, which known vulnerabilities apply, or whether a secret was left in a file, then let it run the update in your working tree while you watch.
- **Mostly if those projects are Node.js.** The built-in advisory list, the license check, the deprecated-package check, the changelog preview, the migration detector and the documentation tools only read npm projects. The other ecosystems get the outdated check, the update command and, for some, an audit ([table](#supported-ecosystems)).
- **Probably not, if Renovate or Dependabot already opens update pull requests on your repositories.** Those run unattended on the hosted repository, open a pull request per update and let your CI test it. Depsonar does none of that: it opens no pull request, runs no test, and has no rules or schedule for the changes it makes. What it adds next to them is an answer on demand, inside the conversation, for local folders (pushed or not), one view across all the projects of a folder, and a few checks that are not about packages (runtimes, Docker base images, GitHub Actions versions, `.env` keys).
- **Not as a replacement for a dedicated scanner in CI.** `depsonar_audit` runs `npm audit`, `pnpm audit`, `cargo audit`, `pip-audit`, `composer audit` or `govulncheck` and reformats their output: it finds what they find. `depsonar_live_cve` queries the same OSV database as [osv-scanner](https://github.com/google/osv-scanner) but reads far fewer lockfile formats. `depsonar_secrets` applies 16 regular expressions to the files of the working tree; [gitleaks](https://github.com/gitleaks/gitleaks) also scans the git history. See [Known limits](#known-limits).
- **It runs on your computer**, on macOS and Linux, with Node.js 18 or later. Windows is not supported in practice: commands go through `/bin/sh`. claude.ai in a web browser and the mobile apps cannot reach a program on your computer.

## Before you install

- **License.** MIT ([LICENSE](LICENSE)).
- **What gets installed.** One npm package, about 560 KB unpacked, with two direct dependencies (the MCP SDK and zod) and their own dependencies. No native binary. Depsonar does not install package managers or audit tools: it uses the ones it finds (`cargo-audit`, `pip-audit` and `govulncheck` are optional).
- **What an agent can do with it in your projects.** Depsonar has no confirmation step of its own: the only gate is the tool-permission prompt of your MCP client, so keep the tools below on "ask".
  - `depsonar_update` and `depsonar_update_all` run the update command of the package manager inside the project. That rewrites manifests and lockfiles and installs packages, and installing packages runs their install scripts. On npm projects the update goes through `npx -y npm-check-updates`, a third-party tool downloaded from npm at that moment.
  - `depsonar_update` applies the change as soon as it is called (`dry_run` defaults to `false`). `depsonar_update_all` defaults to a preview.
  - `depsonar_install` runs the install command. With `clean: true` it first deletes what was installed in the project: `node_modules`, `vendor`, `.dart_tool` or the build output (`cargo clean`, `gradlew clean`). Go and Python have nothing of the project's own to delete: nothing is cleaned, and the answer says so. In versions up to 4.1.0, `clean` on a Go project ran `go clean -modcache`, which empties the module cache shared by every Go project of the computer.
  - The read-only tools also run commands inside the project (`npm outdated`, `cargo update --dry-run`, `go list`, `composer outdated`...). On a Gradle project the outdated check runs `./gradlew dependencyUpdates`, which executes the project's own Gradle wrapper and build script.
  - The `project` argument accepts any absolute path that holds a manifest, not only folders of the configured projects directory.
  - `depsonar_setup_checker` adds a launchd agent (macOS) or a crontab line (Linux); `depsonar_config` writes `~/.depsonarrc.json`.
- **Commit before an update.** Depsonar keeps no backup and has no undo. `git` is the way back.
- **It updates itself** from npm, unless you start it with `NO_UPDATE_NOTIFIER=1` or `SOFLUTION_AUTO_UPDATE=0` ([Automatic updates](#automatic-updates)).
- **One maintainer, and no audit by an outside firm.** The automated tests cover the parsers and the argument handling, not every ecosystem. What Depsonar claims can be read in the source ([Security](SECURITY.md)).

## Install

### Cursor

Click **Install in Cursor** at the top of this page, or add this to `~/.cursor/mcp.json` and restart Cursor:

```json
{
  "mcpServers": {
    "depsonar": {
      "command": "npx",
      "args": ["-y", "depsonar@latest"]
    }
  }
}
```

The **Install via Web** button opens a page that builds the same entry for other clients. That page is hosted in the GitHub Pages of [BrandCheck](https://github.com/Soflutionltd/BrandCheck), another repository of the same publisher.

### Claude Code

```bash
claude mcp add depsonar -- npx -y depsonar@latest
```

### The Claude desktop app

Download `depsonar.mcpb` from the [latest release](https://github.com/Soflutionltd/depsonar/releases/latest) and open it: the app installs it as an extension (Settings > Extensions). The same bundle is listed in the official [MCP Registry](https://registry.modelcontextprotocol.io) as `com.soflution/depsonar`.

### Any other MCP client

Use the same `npx` entry as for Cursor in the client's MCP settings file.

### Global install

```bash
npm install -g depsonar
```

```json
{
  "mcpServers": {
    "depsonar": {
      "command": "depsonar"
    }
  }
}
```

### From a clone

```bash
git clone https://github.com/Soflutionltd/depsonar.git
cd depsonar && npm install && npm run build
```

```json
{
  "mcpServers": {
    "depsonar": {
      "command": "node",
      "args": ["/path/to/depsonar/bin/supervise.cjs"]
    }
  }
}
```

Restart the client after editing its config.

### Automatic updates

Every install above keeps itself up to date without restarting the client. The MCP client talks to a small supervisor (`bin/supervise.cjs`) that stays connected while the server runs behind it. Ten seconds after start-up and then every 6 hours, the supervisor asks `registry.npmjs.org` for the latest `depsonar` version. When there is a newer one, it runs `npm install` for it in the background, into `~/.soflution/mcp/depsonar/<version>/`, and switches over as soon as no request is in flight (the client is told that the tool list may have changed). A version that fails to start is dropped, the previous one keeps running, and that version is never picked again on that machine.

- **What protects the download:** npm checks the integrity of each package against the registry. Versions 4.0.1 and later carry an npm provenance attestation, and since 4.1.0 they are published from GitHub Actions with npm Trusted Publishing, with no long-lived npm token. The supervisor itself does not verify a signature: it trusts the npm registry and the publisher's npm account.
- **What it needs:** `npm` on the machine. Without it, the installed version keeps running.
- **What it sends:** the request for the latest version, nothing about your machine or your projects.
- **How to turn it off:** start Depsonar with `NO_UPDATE_NOTIFIER=1` or `SOFLUTION_AUTO_UPDATE=0` (it is also off when `CI` is set). No check, no install, no switch.

Started directly with `node dist/index.js`, Depsonar does not update itself: it only mentions a newer version, once, in its first tool result.

---

## What it does

### Dependencies
- **Outdated check** for one project (`depsonar_check`) or for every project of a folder (`depsonar_scan`), with major updates flagged. A `0.x` version that changes its minor number counts as major.
- **Monorepos and mixed repositories**: `depsonar_check`, `depsonar_audit`, `depsonar_cve` and `depsonar_live_cve` also cover the sub-folders that hold their own project, down to 4 levels.
- **Updates** (`depsonar_update`, `depsonar_update_all`) with three levels, `patch`, `minor` (default) and `latest`, and a `dry_run` preview. `patch` currently behaves like `minor`, and the preview is the list of outdated packages, not the exact change ([Known limits](#known-limits)).
- **Ecosystem grouping** of the results for Node projects: Svelte, React, Vue, Supabase, Tailwind, Vite, TypeScript, ESLint, Stripe, testing.
- **Framework detection**, shown in reports and usable as a filter: SvelteKit, Svelte, Next.js, React, Nuxt, Vue, Astro, Remix, SolidStart, Solid.js, Express, Fastify, Hono, Django, Flask, Laravel, Xcode/Swift, Android/Kotlin.
- **Health score** from 0 to 100 (`depsonar_health`): 100, minus 3 per outdated package (40 at most), minus 10 per major update, minus 15 without a lockfile, minus 5 per critical, high or moderate audit finding (30 at most; npm and pnpm audits only).

### Security and compliance
- **Native audit** (`depsonar_audit`): runs `npm audit`, `pnpm audit`, `cargo audit`, `pip-audit`, `composer audit` or `govulncheck` and merges the results.
- **Live OSV scan** (`depsonar_live_cve`): sends the installed package names and versions to the [osv.dev](https://osv.dev) API and reads each advisory. npm, crates.io, PyPI and Go only.
- **Built-in advisory list** (`depsonar_cve`): 11 hand-picked advisories for `svelte`, `@sveltejs/kit`, `@sveltejs/adapter-node`, `devalue`, `next`, `vite`, `express` and `axios`. The newest is dated 2026-01-15, and the report says so when the list is more than 30 days old and nothing matched.
- **Secret scan** (`depsonar_secrets`): 16 patterns (AWS, GitHub, Stripe, Slack, OpenAI, Anthropic and Vercel keys, Supabase JWTs, private keys, database URLs, bearer tokens, generic assignments) over the text files of the working tree, plus a check that `.env` is in `.gitignore`. Findings are shown masked (first and last 4 characters).
- **License check** (`depsonar_licenses`): reads the `license` field of the packages installed at the top level of `node_modules` and flags GPL, AGPL, LGPL, MPL, EUPL, CC-BY-SA, non-commercial (CC-BY-NC) and unrecognised licenses.

### Migration and maintenance
- **Migration detector** (`depsonar_migrate`): looks for Svelte 4 patterns in a project on Svelte 4, and for Next.js patterns in a project on Next.js 13 or 14, with the file and line of each.
- **Changelog preview** (`depsonar_changelog`): for each outdated npm package, the update type and a link to where its changelog should be; for major updates, the description or deprecation notice of the latest version from the npm registry.
- **Deprecated packages** (`depsonar_deprecated`): a built-in list of 19 npm packages with a suggested replacement, plus the `deprecated` field of installed packages when present.
- **Documentation** (`depsonar_docs`, `depsonar_search_package`): the README, changelog and migration guide of an npm package, fetched from the npm registry and from its GitHub repository; a search of the npm registry.
- **Background checker**: scheduled scans through macOS launchd or Linux cron ([details](#background-checker)).

### Environment
- **Runtime versions** (`depsonar_runtimes`): Node.js, Python, Rust, Go, PHP, Ruby, Dart, Swift, with end-of-life flags and a comparison with `.nvmrc`, `.node-version`, `.python-version`, `rust-toolchain.toml` and `engines.node`.
- **Global tools** (`depsonar_toolchain`): npm, pnpm, yarn, bun, composer, cargo, pip, TypeScript, git, docker, Homebrew, vercel, supabase, wrangler.
- **Docker images** (`depsonar_docker`): the `FROM` lines of the project's `Dockerfile` and the `image:` lines of its Compose files, for node, python, ruby, php, golang, rust, nginx, postgres, redis, ubuntu and alpine.
- **GitHub Actions** (`depsonar_actions`): the `uses:` lines of `.github/workflows`, compared with a built-in table of 30 actions.
- **Environment check** (`depsonar_envcheck`): keys of `.env.example` missing from `.env` (names only, never values), missing or duplicate lockfiles, `tsconfig.json` and Svelte configuration hints.

---

## All 25 tools

"Writes" means the tool changes files other than Depsonar's own cache.

| Tool | What it does | Writes |
|------|--------------|--------|
| `depsonar_alerts` | Shows the result of the last background scan (reads the cache, no scan) | no |
| `depsonar_scan` | Outdated check for every project of the projects directory | no |
| `depsonar_check` | Outdated check for one project and its sub-projects | no |
| `depsonar_update` | Runs the update command in one project | **project files** |
| `depsonar_update_all` | Runs the update command in every project (preview by default) | **project files** |
| `depsonar_health` | Health score from 0 to 100 for a project | no |
| `depsonar_install` | Runs the install command, optionally after deleting the installed packages | **project files** |
| `depsonar_audit` | Native security audit (`npm audit`, `cargo audit`...) | no |
| `depsonar_cve` | Check against the built-in advisory list | no |
| `depsonar_live_cve` | Vulnerability scan through the osv.dev API | no |
| `depsonar_changelog` | Update types and changelog links before updating | no |
| `depsonar_migrate` | Framework migration detector | no |
| `depsonar_deprecated` | Deprecated and replaced packages | no |
| `depsonar_secrets` | Secret and API key scan | no |
| `depsonar_licenses` | License check | no |
| `depsonar_runtimes` | Runtime versions and end of life | no |
| `depsonar_toolchain` | Versions of global tools | no |
| `depsonar_docker` | Docker base image check | no |
| `depsonar_actions` | GitHub Actions version check | no |
| `depsonar_envcheck` | `.env`, lockfile and config check | no |
| `depsonar_infra` | Runs most of the checks above over every project, in one report | no |
| `depsonar_docs` | Documentation of an npm package | no |
| `depsonar_search_package` | Search of the npm registry | no |
| `depsonar_setup_checker` | Installs or removes the background checker | **launchd agent or crontab** |
| `depsonar_config` | Shows or sets the projects directory | **`~/.depsonarrc.json`** |

Ten tools can cover several projects: `audit`, `cve`, `live_cve`, `deprecated`, `secrets`, `licenses`, `migrate`, `docker`, `actions` and `envcheck`. Since 4.2.0 they need a scope (`project`, `directory`, or `all: true`), and an argument a tool does not declare is refused. In versions up to 4.1.0, a call without a scope covers every project.

---

## Supported ecosystems

A project is recognised by the first manifest found, in the order of this table. A folder with both `package.json` and `Cargo.toml` is treated as Node.js at its top level.

| Ecosystem | Detected by | Outdated check | Update command | Native audit | osv.dev scan |
|-----------|-------------|----------------|----------------|--------------|--------------|
| Node.js | `package.json` | `npm`, `pnpm`, `yarn` or `bun` `outdated --json` | npm: `npx -y npm-check-updates -u` then `npm install`; `pnpm update`; `yarn upgrade`; `bun update` | `npm audit`, `pnpm audit`. Not for yarn or bun | Every package of `package-lock.json` or `pnpm-lock.yaml`; with another lockfile, direct dependencies only |
| Python | `requirements.txt`, `pyproject.toml`, `Pipfile`, `setup.py` | `pip list --outdated`: the active Python environment, not the project's files | `pip install --upgrade -r requirements.txt`, into the active environment | `pip-audit -r requirements.txt`, when installed | Lines pinned with `==` in `requirements.txt` |
| Rust | `Cargo.toml` | `cargo outdated` when installed, otherwise `cargo update --dry-run` | `cargo update` | `cargo audit`, when installed | Every package of `Cargo.lock` |
| Go | `go.mod` | `go list -m -u -json all` | `go get -u ./...` | `govulncheck`, when installed | Modules of `go.sum` |
| PHP | `composer.json` | `composer outdated --direct` | `composer update` | `composer audit` | no |
| Ruby | `Gemfile` | `bundle outdated` | `bundle update` | no | no |
| Dart/Flutter | `pubspec.yaml` | `flutter pub outdated` or `dart pub outdated` | `dart pub upgrade` | no | no |
| Swift | `Package.swift` | no: the check answers that it is not implemented (Swift Package Manager has no outdated command) | `swift package update` | no | no |
| Kotlin/Java | `build.gradle.kts`, `build.gradle` | Only with the [Gradle Versions Plugin](https://github.com/ben-manes/gradle-versions-plugin) in the project | no: the command only produces the report | no | no |

The built-in advisory list, the license check, the deprecated-package check, the changelog preview, the migration detector and the documentation tools are for npm projects only.

With the `packages` argument, `depsonar_update` updates the named packages only: `pnpm update a b`, `yarn upgrade a b`, `bun update a b`, `npx -y npm-check-updates -u a b`, `pip install --upgrade a b`, `cargo update -p a -p b`, `go get -u a b`, `composer update a b`, `bundle update a b`, `dart pub upgrade a b`, `swift package update a b`. A version can follow the name where the command takes one (`name@version` for pnpm, yarn and go, `name==version` for pip). With cargo, `name@version` names the locked copy to update (useful when two versions of a crate are locked), not the version to reach. Kotlin/Java has no per-package update: the argument is refused there.

## Where the data comes from

| Data | Source | How fresh |
|------|--------|-----------|
| Latest versions | The package manager and the registry it is configured for | Live, at each call |
| `depsonar_audit` | The advisory database of each audit tool (the npm registry for `npm audit`, RustSec for `cargo audit`...) | As fresh as the tool; Depsonar adds nothing |
| `depsonar_live_cve` | `api.osv.dev` | Live, at each call |
| `depsonar_cve` | 11 advisories compiled into the package | Newest entry: 2026-01-15 |
| End-of-life versions, Docker image recommendations, latest versions of GitHub Actions, replaced packages | Tables compiled into the package | Fixed at release; the Docker and Actions tables are dated February 2026 in the source |
| Licenses | The `license` field of each installed `package.json` | What the package declares |
| Docs, changelogs | `registry.npmjs.org` and `raw.githubusercontent.com` | Live, at each call |

## Your data

- **What it reads.** Manifests, lockfiles, `node_modules/*/package.json`, Dockerfiles, Compose files, workflow files, `tsconfig.json`, `.env` and `.env.example` (key names for the environment check, full content for the secret scan), and for `depsonar_secrets` and `depsonar_migrate` the source files of the project. It reads the projects directory, the paths passed to a tool, and its own files.
- **What goes to the assistant.** Tool results go to your MCP client and so to the model behind it: package names and versions, file paths, masked previews of the secrets found (first and last 4 characters), and names of `.env` keys.
- **What leaves your computer, and to whom:**
  - the package managers ask their registries (npmjs.org, PyPI, crates.io, the Go proxy, Packagist, RubyGems, pub.dev, or the registry you configured) about the packages of the project, as they do when you run them yourself;
  - `depsonar_live_cve` sends the names and versions of the installed packages to `api.osv.dev`, a service run by Google;
  - `depsonar_changelog`, `depsonar_toolchain`, `depsonar_docs` and `depsonar_search_package` send package names or your search text to `registry.npmjs.org`, and `depsonar_docs` fetches files from `raw.githubusercontent.com`;
  - `depsonar_runtimes` runs `nvm ls-remote` and `rustup check` when those tools are installed;
  - the update check asks `registry.npmjs.org` for the latest `depsonar` version.
- **What is never sent.** Depsonar sends no source code, no file content and no secret value to any service. There is no telemetry and no account.
- **What it stores**, all in your home folder:
  - `~/.depsonarrc.json`: the projects directory;
  - `~/.depsonar-cache.json`: the last background scan (project names and paths, counts, scores);
  - `~/.depsonar-checker.log`: the log of the background checker;
  - `~/.soflution/mcp/depsonar/`: the versions installed by the automatic update, and its state file;
  - `~/Library/LaunchAgents/com.depsonar.checker.plist` (macOS) or one crontab line (Linux), only after `depsonar_setup_checker`.

---

## Background checker

The background checker scans your projects on a schedule and caches the result, so that `depsonar_alerts` answers at once.

1. A scheduled job runs `npx depsonar --check` every N hours (6 by default) through macOS launchd or Linux cron.
2. It runs the outdated check on every project of the projects directory (no security audit).
3. It writes the result to `~/.depsonar-cache.json` and exits. Nothing stays in memory between runs, and no AI model is called.

Ask the assistant to "set up background checking every 6 hours", which calls `depsonar_setup_checker`. The same tool with `uninstall: true` removes it. `depsonar_alerts` ignores a cache older than 6 hours.

## Dashboard and daemon

`depsonar --dashboard` starts a local web page on `http://127.0.0.1:24681` that lists the projects, shows the outdated packages of each and can run updates. `depsonar --daemon` runs the same scan every 12 hours without the page. Both are optional, and neither is started by the MCP server.

The dashboard's API can start scans and updates, so it only answers to its own page:

- it listens on `127.0.0.1` only;
- a request whose `Host` header is not `127.0.0.1:24681` or `localhost:24681` is refused (a website cannot reach it by pointing its own domain name at your computer), and so is a request sent by another origin; no cross-origin (CORS) header is ever sent;
- every `/api` route needs an access token: 32 random bytes drawn at each launch and printed in the address shown at startup (`http://127.0.0.1:24681/#token=...`). Open that address: the page keeps the token for the tab and takes it out of the address bar. Opened without it, the page loads but shows nothing;
- a request that changes something must be a `POST` with `Content-Type: application/json`.

What remains true: there is no user account, so anyone who can read the startup output (your terminal, or a log file you redirect it to) has the token until the process stops. Run the dashboard only while you use it.

Each project has an "Auto" switch. A project switched on receives the minor updates on its own, without a prompt: from the dashboard and from `--daemon` every 24 hours, and from the background checker at each of its runs. The list is the `autoUpdate` key of `~/.depsonarrc.json`.

In versions up to 4.1.0, the dashboard has none of these protections (any web page open in your browser can send it an update request while it runs), its page file is missing from the npm package, so it works from a git clone only, and the "Auto" switch has no effect ([Known limits](#known-limits)).

## Configuration

The projects directory is the folder whose direct sub-folders are your projects. Depsonar takes the first of: `projectsDir` in `~/.depsonarrc.json` (or `~/.config/depsonar/config.json`), the `DEPSONAR_PROJECTS_DIR` environment variable (`DEPUP_PROJECTS_DIR`, its former name, is still read), then the first existing folder among `~/Projects`, `~/Developer`, `~/Code` and `~/dev`. Versions up to 4.1.0 only read `DEPUP_PROJECTS_DIR`.

```json
{
  "projectsDir": "/home/me/my-projects"
}
```

Or ask the assistant: "Set my projects directory to ~/Code".

## CLI

```bash
depsonar              # Start the MCP server (what an MCP client runs)
depsonar --check      # Run one background scan and exit
depsonar --dashboard  # Start the local dashboard
depsonar --daemon     # Scan every 12 hours, without the dashboard
depsonar --version    # Show the version
depsonar --help       # List the options and the tools
```

---

## Uninstall

```bash
# 1. The background checker, if you set it up
#    (or ask the assistant: depsonar_setup_checker with uninstall: true)
launchctl unload ~/Library/LaunchAgents/com.depsonar.checker.plist   # macOS
rm ~/Library/LaunchAgents/com.depsonar.checker.plist                 # macOS
crontab -e                                                           # Linux: delete the line that contains "depsonar"

# 2. The MCP entry
claude mcp remove depsonar          # Claude Code

# 3. The package and its files
npm uninstall -g depsonar           # only if you installed it globally
rm -rf ~/.soflution/mcp/depsonar    # versions installed by the automatic update
rm -f ~/.depsonarrc.json ~/.depsonar-cache.json ~/.depsonar-checker.log
```

Then, by hand:

- remove the `depsonar` entry from the MCP settings file of each other client (`~/.cursor/mcp.json` for Cursor);
- in the Claude desktop app, remove the extension in **Settings > Extensions**;
- stop a `depsonar --dashboard` or `depsonar --daemon` process you started yourself;
- delete the clone, if you installed from one.

A copy started with `npx` also stays in npm's cache (`~/.npm/_npx`); it does nothing once the MCP entry is gone. Uninstalling does not undo the updates Depsonar made in your projects: those are ordinary changes to your manifests and lockfiles.

## Known limits

**What a clean result means**

- **A clean audit is not "no vulnerability".** `depsonar_audit` reports what the underlying tool knows about the packages in the lockfile, on that day. It says nothing about your own code, about packages no advisory has been written for, or about ecosystems with no audit (Ruby, Dart, Swift, Kotlin/Java, and Node projects on yarn or bun, which are reported as not supported).
- **In the multi-project audit report, only projects with findings or errors are listed.** A project that does not appear was clean. An audit tool that is missing, fails or prints nothing is reported as an error ("NOT audited"), for every ecosystem. In versions up to 4.1.0, an empty output of `pip-audit`, `composer audit` or `govulncheck` is read as clean, and the output of current `govulncheck` versions is never understood: a Go audit always comes back clean.
- **The Python audit only reads `requirements.txt`**, with `pip-audit`. Without that file or that tool, the project is reported as not audited. Packages `pip-audit` could not look up are named in the report.
- **`depsonar_live_cve` skips what it cannot read.** PHP, Ruby, Dart, Swift and Kotlin/Java projects are not queried and come back with no finding. Python is checked only for lines pinned with `==` in `requirements.txt` (not `pyproject.toml`, `poetry.lock` or `uv.lock`). A Node project with only a `yarn.lock` or a bun lockfile is checked for its direct dependencies only.
- **`depsonar_cve` is a short, dated list**, not a vulnerability database: 11 advisories, none after January 2026.
- **Severities are those of the audit tool, never a guess.** `pip-audit` and `govulncheck` give none, and `cargo audit` gives a CVSS vector, not a level: those findings are labelled "unknown". A Composer advisory keeps its own severity when it has one. For Go, each finding says whether `govulncheck` found a call to the vulnerable code. In versions up to 4.1.0 these severities are made up ("high" for PHP and Go, "high" or "moderate" for Python, "low" for Rust).

**Secret scan**

- It finds only what its 16 patterns match. Not covered, among others: OpenAI keys that start with `sk-proj-`, GitHub tokens other than `ghp_`, `ghs_` and `github_pat_`, Stripe restricted and test keys, Google Cloud and Azure keys, npm tokens.
- It reads the working tree only: not the git history, not hidden files or folders other than `.env` and `.env.*`, not files over 500 KB, not folders more than 5 levels below the project root, and only a fixed list of text extensions.
- Lines that start with `#` are skipped outside `.env` files.
- The generic patterns (`password = "..."`, any 24 characters on a line that mentions "vercel", any 40 characters on a line that mentions "aws") produce false positives.
- The `.gitignore` check looks for the exact lines `.env`, `.env*`, `.env.*`, `*.env` or `.env.local`. It does not ask git whether the file is tracked.
- A secret that was committed once must be revoked, whatever a later scan says.

**License check**

- npm projects only, and only with `node_modules` installed. A project whose dependencies could not be read (not an npm project, no `node_modules`, nothing readable in it) is listed as "not checked", with the reason, and is never counted as clean. The report gives the number of packages read.
- It reads the packages at the top level of `node_modules`, symbolic links included. With pnpm's default layout those are the direct dependencies only: the indirect ones, under `node_modules/.pnpm`, are not read. With npm, packages nested inside another package's `node_modules` are not read.
- It trusts the `license` field and does not read license files. A license spelled in a way it does not know is reported as unknown, and listed.
- In versions up to 4.1.0, symbolic links are skipped, so a pnpm project has no package read, and a report with nothing read says "All dependencies use permissive licenses".
- It is a first filter, not legal advice.

**Updates**

- No backup, no undo, no test run. A failed update can leave the project half updated. A step that fails stops the update and is reported as an error.
- `patch` is not implemented as a separate level: it behaves like `minor`. For Python, Rust, Go, Ruby, Swift and bun projects, the level makes no difference.
- `dry_run` shows the list of outdated packages, not the command's exact effect.
- The `packages` argument is checked against the package-name grammar of the project's ecosystem, and each name is handed to the package manager as a separate argument, without a shell. Anything else (a space-separated command, `$(...)`, an option such as `--registry=...`, a name that starts with `-`) is refused before any command runs. It still chooses what gets installed: review it in your MCP client's approval prompt. In versions up to 4.1.0 this argument is pasted into a shell command as written, so it can run any command: update.
- With npm and bun, `packages` takes names only (`name@version` is refused).
- Python updates go to whichever environment `pip` points at. Activate the project's virtual environment before starting the client, or do not use the update tools on Python projects.
- Commands are synchronous and stop after 120 seconds at most. A large monorepo or a slow registry can hit that limit, and the server answers nothing else meanwhile.

**Coverage**

- Projects are found one level below the projects directory. Deeper ones are reached by passing their path.
- Swift has no outdated check: `depsonar_check`, `depsonar_scan` and `depsonar_health` say so instead of listing packages, and `depsonar_update` runs `swift package update` without being able to count what changed. Kotlin/Java has neither update nor audit ([table](#supported-ecosystems)). In versions up to 4.1.0, every pinned Swift package is counted as outdated.
- The migration detector knows Svelte 4 to 5 and Next.js 13 to 14 and 14 to 15, by pattern matching. It does not rewrite code.
- `depsonar_changelog` calls `npm outdated`, whatever the project's package manager, and the changelog link is a guess (`CHANGELOG.md` on the `main` branch of the package's GitHub repository).
- The built-in list of replaced packages includes widely used packages that are not deprecated (lodash, chalk, uuid, dotenv...): read it as suggestions.
- The tables for end-of-life runtimes, Docker images and GitHub Actions are compiled into the package; the Docker and Actions tables are dated February 2026 in the source. A version released since then is unknown to them: for example, the Actions table gives `actions/checkout@v4` as the latest.
- The per-project "Auto" switch runs minor updates unattended, with no test and no backup: switch it on only for projects under git. In version 4.1.0 it has no effect, and the dashboard page is not in the npm package.
- In version 4.1.0 the stale-lockfile check of `depsonar_envcheck` never runs, and the background checker is always scheduled through `npx depsonar --check` instead of the installed script.
- Windows is not supported.

---

## Architecture

```
depsonar/
├── bin/
│   ├── supervise.cjs         # Entry point: supervisor and automatic update
│   └── update.json           # Supervisor settings
├── src/
│   ├── index.ts              # MCP server, or --check / --dashboard / --daemon
│   ├── checker.ts            # Background scanner (cron/launchd)
│   ├── dashboard.ts          # Web dashboard (http://127.0.0.1:24681)
│   ├── update-notice.ts      # Update notice when started without the supervisor
│   ├── constants.ts          # Language markers, commands, server instructions
│   ├── types.ts              # TypeScript interfaces
│   ├── schemas/index.ts      # Zod input validation
│   ├── services/
│   │   ├── project.ts        # Detection, outdated parsing, update commands, cache, config
│   │   ├── formatter.ts      # Reports, tables, alerts formatting
│   │   ├── audit.ts          # Native security audit (npm, pnpm, cargo, pip, composer, go)
│   │   ├── cve.ts            # Built-in advisory list
│   │   ├── osv.ts            # Vulnerability scan through the osv.dev API
│   │   ├── changelog.ts      # Update types and changelog links
│   │   ├── migrate.ts        # Framework migration detector
│   │   ├── deprecated.ts     # Deprecated package detection
│   │   ├── secrets.ts        # Secret and token scanner
│   │   ├── licenses.ts       # License checker
│   │   ├── docs.ts           # npm package documentation and search
│   │   ├── runtimes.ts       # Runtime version checker
│   │   ├── toolchain.ts      # Global toolchain checker
│   │   ├── docker.ts         # Docker image check
│   │   ├── actions.ts        # GitHub Actions check
│   │   └── envcheck.ts       # Environment validator
│   └── tools/index.ts        # The 25 MCP tools
├── tests/                    # node --test suites
├── scripts/build-mcpb.mjs    # Builds the .mcpb bundle
├── dashboard.html            # Dashboard page
├── static/                   # Logo, banner, social preview
├── .mcp/                     # Manifests for the .mcpb bundle and the MCP Registry
├── package.json
├── tsconfig.json
└── LICENSE (MIT)
```

Since 4.2.0, the server sends usage instructions to the MCP client when it connects (`SERVER_INSTRUCTIONS` in `src/constants.ts`).

What changed in each version: [CHANGELOG.md](CHANGELOG.md). Reporting a vulnerability: [SECURITY.md](SECURITY.md).

---

## Also by Soflution

- **[BrandCheck](https://github.com/Soflutionltd/BrandCheck)**: checks whether a brand name is available on domains, social networks, app stores and trademark registers.

---

## License

MIT. Published by [Soflution](https://soflution.com).
