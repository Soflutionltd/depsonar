# Security policy

## Reporting a vulnerability

Report it privately with GitHub's **[Report a vulnerability](https://github.com/Soflutionltd/depsonar/security/advisories/new)** form (Security tab of this repository). Please do not open a public issue for a vulnerability.

Say what you found, how to reproduce it, and which version and system you used (`depsonar --version`). The maintainer answers on the report itself, fixes confirmed vulnerabilities in a new release, and credits you in its notes unless you prefer otherwise.

## Supported versions

Only the latest release on npm is supported. Depsonar updates itself from npm unless it is started with `NO_UPDATE_NOTIFIER=1` or `SOFLUTION_AUTO_UPDATE=0`.

## What Depsonar does on your computer

Depsonar is a local program started by your MCP client, with your user's rights. It has no sandbox of its own.

- **It runs commands.** Package managers (`npm`, `pnpm`, `yarn`, `bun`, `pip`, `cargo`, `go`, `composer`, `bundle`, `dart`, `flutter`, `swift`, `gradle`) and audit tools are started inside your project folders. The update commands, the `npm view` lookups and the Python, PHP and Go audits are started directly, with a list of arguments and no shell. The other checks and the install commands are fixed command lines, written in the source, run through `/bin/sh`: no argument of a tool and no content of a project file is inserted in them.
- **Its update and install tools change your projects.** `depsonar_update`, `depsonar_update_all` and `depsonar_install` rewrite manifests and lockfiles and install packages. Installing a package runs its install scripts. On npm projects, the update downloads and runs `npm-check-updates` through `npx`.
- **A read-only check can still execute project code.** On a Gradle project, the outdated check runs the project's own `./gradlew` and build script; on a Ruby project, `bundle outdated` evaluates the `Gemfile`; on a Python project, `pip-audit -r` can build source packages, which runs their `setup.py`.
- **It reads your `.env` files** for the secret scan and the environment check. Only masked previews (first and last 4 characters) and key names appear in tool results, and those results go to your MCP client and the model behind it.
- **It sends package names and versions** to the registries of your package managers, to `api.osv.dev` (`depsonar_live_cve`) and to `registry.npmjs.org`. The README lists each call under "Your data".
- **It can install a scheduled job** (`depsonar_setup_checker`: a launchd agent or a crontab line) and it writes a few files in your home folder. The README lists them and how to remove them.

## What it protects, and what it does not

Depsonar has no confirmation step of its own. The protection against an unwanted change is the tool-permission prompt of your MCP client.

- **An agent connected to Depsonar can call every tool**, including the ones that write. An agent misled by text it read (a web page, an issue, a file of a repository) can be led to call them. Keep `depsonar_update`, `depsonar_update_all`, `depsonar_install`, `depsonar_setup_checker` and `depsonar_config` on manual approval, and read the arguments before approving: `project` can be any absolute path, and `packages` chooses what gets installed. `packages` is checked against the package-name grammar of the project's ecosystem and handed to the package manager as separate arguments, without a shell; anything that is not a package name (shell syntax, an option, a name starting with `-`) is refused before a command runs.
- **A project you do not trust should not be scanned.** Its manifests decide which packages are installed and which scripts run.
- **The dashboard (`depsonar --dashboard`) only answers to its own page.** It listens on `127.0.0.1:24681` only, refuses any request whose `Host` header is not `127.0.0.1:24681` or `localhost:24681` (DNS rebinding) or that comes from another origin, sends no CORS header, and requires on every `/api` route a random 32-byte token drawn at each launch and carried by the address printed at startup. Requests that change something must be a `POST` with `Content-Type: application/json`. It has no user account: whoever can read the startup output has the token until the process stops, so run it only while you use it. The MCP server never starts it.
- **Two vulnerabilities affect every version up to 4.1.0** and are fixed in the next release: the `packages` argument of `depsonar_update` was inserted in a shell command (command injection by whoever controls that argument, for example an agent misled by text it read), and the dashboard accepted requests from any website open in the browser, without authentication, including the update route that reached the same shell command. Until you run a fixed version, do not start the dashboard and keep `depsonar_update` on manual approval.
- **The automatic update trusts npm.** The supervisor installs the latest `depsonar` from the npm registry with `npm install`, which checks package integrity and runs the install scripts of the dependencies, if any. It does not verify a signature of its own. Versions 4.0.1 and later carry an npm provenance attestation, which `npm audit signatures` verifies; since 4.1.0, releases are published from GitHub Actions with npm Trusted Publishing, without a stored npm token.
- **The results are not a guarantee.** A clean audit, secret scan or license check means the tool found nothing with the sources and patterns it has. The README says what each one covers under "Known limits".

## State of review

Depsonar has one maintainer. No audit report by an outside security firm has been published. The source is public to read, and reports from outside are welcome.
