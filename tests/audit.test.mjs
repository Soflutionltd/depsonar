// Run with: npm test (builds first, then tests dist/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { findProjectRoots, projectRootLabel, getProjectInfo, getSecurityIssues } from "../dist/services/project.js";
import { formatAudit, formatHealthReport } from "../dist/services/formatter.js";
import { auditProject, parseNodeAudit, parsePipAudit, parseComposerAudit, parseGovulncheck } from "../dist/services/audit.js";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "depsonar-roots-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const pkg = (name) => JSON.stringify({ name, version: "1.0.0" });

test("findProjectRoots: the folder itself, nested lockfiles, nothing under node_modules or dot folders", (t) => {
  const root = tree({
    "package.json": pkg("monorepo"),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "apps/web/package.json": pkg("web"),
    "apps/api/package.json": pkg("api"),
    "apps/api/package-lock.json": "{}",
    "node_modules/dep/package.json": pkg("dep"),
    "node_modules/dep/package-lock.json": "{}",
    ".svelte-kit/out/package.json": pkg("generated"),
    ".svelte-kit/out/package-lock.json": "{}",
    "a/b/c/d/e/package.json": pkg("too-deep"),
    "a/b/c/d/e/package-lock.json": "{}",
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const lockfileRoots = findProjectRoots(root, "lockfile").map((r) => projectRootLabel(root, r));
  assert.deepEqual(lockfileRoots, ["monorepo (.)", "api (apps/api)"]);

  const manifestRoots = findProjectRoots(root, "manifest").map((r) => projectRootLabel(root, r));
  assert.deepEqual(manifestRoots, ["monorepo (.)", "api (apps/api)", "web (apps/web)"]);
});

test("findProjectRoots: an app one level down, without anything at the top", (t) => {
  const root = tree({ "app/package.json": pkg("site"), "app/package-lock.json": "{}", "notes/readme.md": "x" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(findProjectRoots(root, "lockfile").map((r) => projectRootLabel(root, r)), ["site (app)"]);
});

test("parseNodeAudit: pnpm format (advisories, no total)", () => {
  const raw = JSON.stringify({
    advisories: {
      1: { module_name: "tar", severity: "critical", title: "Path traversal", url: "https://x/1", patched_versions: ">=7.5.19", findings: [{ version: "7.4.3" }] },
      2: { module_name: "vite", severity: "high", title: "File read", url: "https://x/2", patched_versions: ">=6.4.4", findings: [{ version: "5.4.0" }] },
    },
    metadata: { vulnerabilities: { info: 0, low: 3, moderate: 2, high: 1, critical: 1 } },
  });
  const result = parseNodeAudit(raw, "web (.)", "pnpm audit --json");
  assert.equal(result.error, null);
  assert.equal(result.totalVulnerabilities, 7);
  assert.equal(result.critical, 1);
  assert.equal(result.high, 1);
  assert.equal(result.moderate, 2);
  assert.equal(result.low, 3);
  assert.deepEqual(result.vulnerabilities.map((v) => [v.package, v.severity, v.currentVersion]), [
    ["tar", "critical", "7.4.3"],
    ["vite", "high", "5.4.0"],
  ]);
});

test("parseNodeAudit: npm v7+ format (vulnerabilities, with total)", () => {
  const raw = JSON.stringify({
    vulnerabilities: {
      devalue: { severity: "high", via: [{ title: "Prototype pollution", url: "https://x/3" }], fixAvailable: true, range: "<=5.9.2" },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
  });
  const result = parseNodeAudit(raw, "site (.)", "npm audit --json");
  assert.equal(result.error, null);
  assert.equal(result.totalVulnerabilities, 1);
  assert.equal(result.high, 1);
  assert.equal(result.vulnerabilities[0].title, "Prototype pollution");
});

test("parseNodeAudit: a clean project stays clean, without error", () => {
  const raw = JSON.stringify({ vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } });
  const result = parseNodeAudit(raw, "site (.)", "npm audit --json");
  assert.equal(result.error, null);
  assert.equal(result.totalVulnerabilities, 0);
});

test("parseNodeAudit: failures are reported, never shown as clean", () => {
  assert.match(parseNodeAudit("not json", "x", "npm audit --json").error, /Failed to parse/);
  assert.match(
    parseNodeAudit(JSON.stringify({ error: { code: "ENOLOCK", summary: "This command requires an existing lockfile." } }), "x", "npm audit --json").error,
    /requires an existing lockfile/,
  );
  assert.match(parseNodeAudit(JSON.stringify({ something: "else" }), "x", "pnpm audit --json").error, /Unrecognized audit output/);
});

// Network: npm resolves the lockfile and queries the advisory database.
test("auditProject production: devDependencies are left out", (t) => {
  const root = tree({
    "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: { minimist: "1.2.5" }, devDependencies: { lodash: "4.17.20" } }),
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execSync("npm install --package-lock-only --ignore-scripts", { cwd: root, stdio: "ignore" });

  const all = auditProject(root, "fixture", "node");
  assert.equal(all.error, null);
  assert.equal(all.auditCommand, "npm audit --json");
  assert.deepEqual(all.vulnerabilities.map((v) => v.package).sort(), ["lodash", "minimist"]);

  const production = auditProject(root, "fixture", "node", { production: true });
  assert.equal(production.error, null);
  assert.equal(production.auditCommand, "npm audit --omit=dev --json");
  assert.deepEqual(production.vulnerabilities.map((v) => v.package), ["minimist"]);
});

// ─── Python, PHP, Go: "the tool said nothing" is never "no vulnerability" ───────────────

// Puts fake audit tools first on PATH for one test. Each prints `stdout`, `stderr` and exits with `code`.
const realPath = process.env.PATH;
function withFakeTools(t, tools) {
  const bin = mkdtempSync(join(tmpdir(), "depsonar-fake-tools-"));
  for (const [name, { stdout = "", stderr = "", code = 0 }] of Object.entries(tools)) {
    writeFileSync(join(bin, `${name}.out`), stdout);
    writeFileSync(join(bin, name), `#!/bin/sh\ncat "${join(bin, `${name}.out`)}"\nprintf '%s' '${stderr}' >&2\nexit ${code}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // Only the fake tools and the two system commands the code and the fakes need: a real composer, go or
  // pip-audit installed in /usr/bin (as on CI runners) must not be found.
  for (const name of ["which", "cat"]) {
    const real = ["/usr/bin", "/bin"].map((dir) => join(dir, name)).find((path) => existsSync(path));
    symlinkSync(real, join(bin, name));
  }
  process.env.PATH = bin;
  t.after(() => {
    process.env.PATH = realPath;
    rmSync(bin, { recursive: true, force: true });
  });
}

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), "depsonar-audit-lang-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

const noFinding = (result) => {
  assert.equal(result.totalVulnerabilities, 0);
  return result.error;
};

test("python: a missing tool, a missing requirements.txt, an empty output and a crash are errors, not a clean audit", (t) => {
  const root = fixture(t, { "requirements.txt": "requests==2.0.0\n" });

  withFakeTools(t, {});
  assert.match(noFinding(auditProject(root, "py", "python")), /pip-audit is not installed.*NOT audited/);

  withFakeTools(t, { "pip-audit": { stdout: "", stderr: "ERROR: network unreachable", code: 1 } });
  assert.match(noFinding(auditProject(root, "py", "python")), /pip-audit did not produce a result \(exit code 1\): ERROR: network unreachable.*NOT audited/);

  withFakeTools(t, { "pip-audit": { stdout: "", code: 0 } });
  assert.match(noFinding(auditProject(root, "py", "python")), /did not produce a result.*no output/);

  withFakeTools(t, { "pip-audit": { stdout: "Traceback (most recent call last)", code: 2 } });
  assert.match(noFinding(auditProject(root, "py", "python")), /Failed to parse pip-audit output/);

  const bare = fixture(t, { "pyproject.toml": "[project]\nname='x'\n" });
  withFakeTools(t, { "pip-audit": { stdout: '{"dependencies":[]}' } });
  assert.match(noFinding(auditProject(bare, "py", "python")), /No requirements.txt.*NOT audited/);
});

test("python: findings keep the tool's data, severity is unknown, a clean run is clean, skipped packages are said", (t) => {
  const root = fixture(t, { "requirements.txt": "requests==2.0.0\n" });
  const report = {
    dependencies: [
      { name: "requests", version: "2.0.0", vulns: [
        { id: "PYSEC-2018-28", fix_versions: ["2.20.0"], aliases: ["CVE-2018-18074"] },
        { id: "GHSA-j8r2-6x86-q33q", fix_versions: [], aliases: [] },
      ] },
      { name: "idna", version: "3.7", vulns: [] },
      { name: "localpkg", skip_reason: "Dependency not found on PyPI" },
    ],
    fixes: [],
  };
  withFakeTools(t, { "pip-audit": { stdout: JSON.stringify(report), code: 1 } });
  const result = auditProject(root, "py", "python");
  assert.equal(result.totalVulnerabilities, 2);
  assert.deepEqual(result.vulnerabilities.map((v) => [v.package, v.severity, v.title, v.fixVersion]), [
    ["requests", "unknown", "PYSEC-2018-28", "2.20.0"],
    ["requests", "unknown", "GHSA-j8r2-6x86-q33q", null],
  ]);
  assert.deepEqual([result.critical, result.high, result.moderate, result.low], [0, 0, 0, 0]);
  assert.match(result.error, /1 package\(s\) skipped by pip-audit, NOT audited: localpkg/);

  const text = formatAudit([result]);
  assert.match(text, /2 of unknown severity/);
  assert.match(text, /\| requests \| ❓ unknown \| PYSEC-2018-28 \|/);
  assert.match(text, /skipped by pip-audit/);

  const clean = parsePipAudit('{"dependencies":[{"name":"idna","version":"3.7","vulns":[]}],"fixes":[]}', "py", "pip-audit");
  assert.equal(clean.error, null);
  assert.equal(clean.totalVulnerabilities, 0);
  assert.match(parsePipAudit('{"unexpected":true}', "py", "pip-audit").error, /Unrecognized pip-audit output/);
});

test("php: an empty output or a failure is an error; severities are composer's own, or unknown", (t) => {
  const root = fixture(t, { "composer.json": "{}", "composer.lock": "{}" });

  withFakeTools(t, {});
  assert.match(noFinding(auditProject(root, "php", "php")), /Composer is not installed.*NOT audited/);

  withFakeTools(t, { composer: { stdout: "", stderr: "Could not open input file", code: 1 } });
  assert.match(noFinding(auditProject(root, "php", "php")), /composer audit did not produce a result \(exit code 1\): Could not open input file/);

  const report = {
    advisories: {
      "symfony/http-kernel": [
        { advisoryId: "PKSA-1", packageName: "symfony/http-kernel", title: "Open redirect", link: "https://x/1", affectedVersions: ">=5.0,<5.4.20", severity: "high" },
        { advisoryId: "PKSA-2", packageName: "symfony/http-kernel", title: "No severity given", link: "https://x/2", affectedVersions: "<5.0" },
      ],
      "guzzlehttp/guzzle": [{ advisoryId: "PKSA-3", title: "Header leak", severity: "medium" }],
    },
    abandoned: {},
  };
  withFakeTools(t, { composer: { stdout: JSON.stringify(report), code: 1 } });
  const result = auditProject(root, "php", "php");
  assert.equal(result.error, null);
  assert.deepEqual(result.vulnerabilities.map((v) => [v.package, v.severity]), [
    ["symfony/http-kernel", "high"],
    ["symfony/http-kernel", "unknown"],
    ["guzzlehttp/guzzle", "moderate"],
  ]);
  assert.deepEqual([result.totalVulnerabilities, result.high, result.moderate], [3, 1, 1]);

  const clean = parseComposerAudit('{"advisories":[],"abandoned":[]}', "php", "composer audit");
  assert.deepEqual([clean.error, clean.totalVulnerabilities], [null, 0]);
  assert.match(parseComposerAudit('{"abandoned":[]}', "php", "composer audit").error, /Unrecognized composer audit output/);
});

// What govulncheck v1 really prints with -json: indented objects one after the other, not one per line.
const govulncheckOutput = `{
  "config": {
    "protocol_version": "v1.0.0",
    "scanner_name": "govulncheck",
    "scan_level": "symbol"
  }
}
{
  "progress": {
    "message": "Scanning your code and 12 packages across 3 dependent modules for known vulnerabilities..."
  }
}
{
  "osv": {
    "id": "GO-2024-2687",
    "summary": "HTTP/2 CONTINUATION flood in net/http {braces} and \\"quotes\\"",
    "aliases": ["CVE-2023-45288"]
  }
}
{
  "finding": {
    "osv": "GO-2024-2687",
    "fixed_version": "v0.23.0",
    "trace": [{ "module": "golang.org/x/net", "version": "v0.17.0" }]
  }
}
{
  "finding": {
    "osv": "GO-2024-2687",
    "fixed_version": "v0.23.0",
    "trace": [{ "module": "golang.org/x/net", "version": "v0.17.0", "package": "golang.org/x/net/http2", "function": "readFrames" }]
  }
}
{
  "osv": { "id": "GO-2023-1840", "summary": "Unsafe behavior in setuid binaries" }
}
{
  "finding": {
    "osv": "GO-2023-1840",
    "fixed_version": "v1.20.5",
    "trace": [{ "module": "stdlib", "version": "v1.20.1" }]
  }
}
`;

test("go: the real govulncheck -json stream is read, one entry per vulnerable module, severity unknown", () => {
  const result = parseGovulncheck(govulncheckOutput, "goapp", "govulncheck -json ./...");
  assert.equal(result.error, null);
  assert.equal(result.totalVulnerabilities, 2);
  assert.deepEqual(result.vulnerabilities.map((v) => [v.package, v.severity, v.currentVersion, v.fixVersion]), [
    ["golang.org/x/net", "unknown", "v0.17.0", "v0.23.0"],
    ["stdlib", "unknown", "v1.20.1", "v1.20.5"],
  ]);
  assert.match(result.vulnerabilities[0].title, /^GO-2024-2687: HTTP\/2 CONTINUATION flood.*\(the vulnerable code is called\)$/);
  assert.match(result.vulnerabilities[1].title, /found no call to the vulnerable code/);
  assert.deepEqual([result.critical, result.high], [0, 0]);

  const clean = parseGovulncheck('{\n  "config": { "scanner_name": "govulncheck" }\n}\n', "goapp", "govulncheck");
  assert.deepEqual([clean.error, clean.totalVulnerabilities], [null, 0]);
});

test("go: a missing tool, a build failure, an empty or truncated output are errors, not a clean audit", (t) => {
  const root = fixture(t, { "go.mod": "module example.com/goapp\n", "go.sum": "" });

  withFakeTools(t, {});
  assert.match(noFinding(auditProject(root, "goapp", "go")), /govulncheck is not installed.*NOT audited/);

  withFakeTools(t, { govulncheck: { stdout: "", stderr: "govulncheck: loading packages: build failed", code: 1 } });
  assert.match(noFinding(auditProject(root, "goapp", "go")), /govulncheck did not produce a result \(exit code 1\): govulncheck: loading packages: build failed.*NOT audited/);

  withFakeTools(t, { govulncheck: { stdout: "", code: 0 } });
  assert.match(noFinding(auditProject(root, "goapp", "go")), /did not produce a result/);

  withFakeTools(t, { govulncheck: { stdout: govulncheckOutput.slice(0, 200), code: 0 } });
  assert.match(noFinding(auditProject(root, "goapp", "go")), /Failed to parse govulncheck output/);

  withFakeTools(t, { govulncheck: { stdout: '{"vulnerability":{"id":"GO-1"}}', code: 0 } });
  assert.match(noFinding(auditProject(root, "goapp", "go")), /Unrecognized govulncheck output/);

  withFakeTools(t, { govulncheck: { stdout: govulncheckOutput, code: 0 } });
  assert.equal(auditProject(root, "goapp", "go").totalVulnerabilities, 2);
});

test("the report sorts critical findings first and keeps an error next to findings", () => {
  const vulnerability = (name, severity) => ({ package: name, severity, title: name, url: "", fixVersion: null, currentVersion: null });
  const text = formatAudit([{
    project: "app", language: "node", auditCommand: "npm audit --json", error: "partial result",
    vulnerabilities: [vulnerability("low-one", "low"), vulnerability("unknown-one", "unknown"), vulnerability("critical-one", "critical"), vulnerability("high-one", "high")],
    totalVulnerabilities: 4, critical: 1, high: 1, moderate: 0, low: 1,
  }]);
  const position = (name) => text.indexOf(`| ${name} |`);
  assert.ok(position("critical-one") < position("high-one"), "critical first");
  assert.ok(position("high-one") < position("unknown-one"));
  assert.ok(position("unknown-one") < position("low-one"));
  assert.match(text, /\*\*app\*\*: partial result/);
});

test("node: a finding without a severity is unknown, not moderate", () => {
  const raw = JSON.stringify({
    vulnerabilities: { odd: { via: [{ title: "No severity" }], fixAvailable: false, range: "*" } },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 1 } },
  });
  assert.equal(parseNodeAudit(raw, "app", "npm audit --json").vulnerabilities[0].severity, "unknown");
});

test("health: a project that could not be audited shows 'not audited', never 0 security issues", (t) => {
  const root = fixture(t, { "requirements.txt": "requests==2.0.0\n" });
  const info = getProjectInfo(root);

  withFakeTools(t, {});
  const missing = getSecurityIssues(root, info);
  assert.equal(missing.issues, null);
  assert.match(missing.notAudited, /pip-audit is not installed/);

  const report = {
    project: "py", language: "python", framework: "", frameworkVersion: null, nodeVersion: null,
    packageManager: info.packageManager, lockfileExists: true, outdatedCount: 0, majorUpdates: 0,
    securityIssues: missing.issues, securityNotAudited: missing.notAudited, score: 100, recommendations: [],
  };
  assert.match(formatHealthReport(report), /\| Security issues \| not audited \|/);

  const found = { dependencies: [{ name: "requests", version: "2.0.0", vulns: [{ id: "PYSEC-1", fix_versions: ["2.1.0"], description: "x" }] }], fixes: [] };
  withFakeTools(t, { "pip-audit": { stdout: JSON.stringify(found), code: 1 } });
  const audited = getSecurityIssues(root, info);
  assert.equal(audited.notAudited, null);
  assert.equal(typeof audited.issues, "number");
});
