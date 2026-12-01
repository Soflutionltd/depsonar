// Run with: npm test (builds first, then tests dist/)
// Package names are process arguments, never shell text: anything that is not a name is refused before a command runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { buildUpdatePlan, parsePackageSpecs, runSteps } from "../dist/services/project.js";
import { getProjectChangelog } from "../dist/services/changelog.js";

const serverEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const project = (language, packageManager = "npm") => ({
  name: "app", path: "/nowhere", language, framework: "none", packageManager, dependencies: {}, devDependencies: {},
});

const hostile = (marker) => [
  `a; touch ${marker}`,
  "$(id)",
  "`id`",
  "a && b",
  "--registry=http://evil",
  "-g",
  "--latest",
  "a|b",
  "a>b",
  "../x",
  "a\nb;c",
];

const languages = ["node", "python", "rust", "go", "php", "ruby", "dart", "swift", "kotlin"];

// A folder of fake package managers: each one writes its arguments to a log, so a test can prove nothing ran.
function fakeTools(dir, stdout = "") {
  const bin = join(dir, "bin");
  const log = join(dir, "calls.log");
  mkdirSync(bin, { recursive: true });
  for (const name of ["npm", "npx", "pnpm", "yarn", "bun", "pip", "pip3", "cargo", "go", "composer", "bundle", "dart", "swift"]) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\nprintf '%s' "${name}" >> "${log}"\nfor a in "$@"; do printf ' [%s]' "$a" >> "${log}"; done\nprintf '\\n' >> "${log}"\ncat <<'JSON'\n${stdout}\nJSON\n`
    );
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, log, calls: () => (existsSync(log) ? readFileSync(log, "utf-8") : "") };
}

test("hostile package arguments are refused in every ecosystem", () => {
  for (const language of languages) {
    for (const bad of hostile("/tmp/depsonar-never")) {
      assert.throws(
        () => buildUpdatePlan(project(language), bad, "minor"),
        /Refused package|not supported for/,
        `${language} accepted ${JSON.stringify(bad)}`
      );
    }
  }
});

test("a refused package names the offender and says nothing ran", () => {
  assert.throws(
    () => parsePackageSpecs("svelte --registry=http://evil", "node"),
    (err) => err.message.includes('"--registry=http://evil"') && err.message.includes("Nothing was run")
  );
  assert.throws(() => parsePackageSpecs("okhttp", "kotlin"), /not supported for Kotlin\/Java/);
});

test("valid packages become separate arguments, one per package", () => {
  const steps = (language, pm, packages, level) => buildUpdatePlan(project(language, pm), packages, level).steps;

  assert.deepEqual(steps("node", "pnpm", "svelte @sveltejs/kit@2.5.0", "latest"), [
    { file: "pnpm", args: ["update", "svelte", "@sveltejs/kit@2.5.0", "--latest"] },
  ]);
  assert.deepEqual(steps("node", "yarn", "JSONStream", "minor"), [{ file: "yarn", args: ["upgrade", "JSONStream"] }]);
  assert.deepEqual(steps("node", "bun", "hono", "minor"), [{ file: "bun", args: ["update", "hono"] }]);
  assert.deepEqual(steps("node", "npm", "vite  svelte", "minor"), [
    { file: "npx", args: ["-y", "npm-check-updates", "-u", "--target", "minor", "vite", "svelte"] },
    { file: "npm", args: ["install"] },
  ]);
  assert.deepEqual(steps("node", "npm", undefined, "latest"), [
    { file: "npx", args: ["-y", "npm-check-updates", "-u"] },
    { file: "npm", args: ["install"] },
  ]);
  assert.deepEqual(steps("python", "npm", "requests django==5.2.1", "minor"), [
    { file: "pip", args: ["install", "--upgrade", "requests", "django==5.2.1"] },
  ]);
  assert.deepEqual(steps("python", "npm", "", "minor"), [
    { file: "pip", args: ["install", "--upgrade", "-r", "requirements.txt"] },
  ]);
  assert.deepEqual(steps("rust", "npm", "serde tokio@1.40.0", "minor"), [
    { file: "cargo", args: ["update", "-p", "serde", "-p", "tokio@1.40.0"] },
  ]);
  assert.deepEqual(steps("go", "npm", "golang.org/x/text@v0.20.0", "minor"), [
    { file: "go", args: ["get", "-u", "golang.org/x/text@v0.20.0"] },
  ]);
  assert.deepEqual(steps("go", "npm", undefined, "minor"), [{ file: "go", args: ["get", "-u", "./..."] }]);
  assert.deepEqual(steps("php", "npm", "symfony/console", "latest"), [
    { file: "composer", args: ["update", "symfony/console", "--with-all-dependencies"] },
  ]);
  assert.deepEqual(steps("ruby", "npm", "rails", "minor"), [{ file: "bundle", args: ["update", "rails"] }]);
  assert.deepEqual(steps("dart", "npm", "http", "latest"), [
    { file: "dart", args: ["pub", "upgrade", "--major-versions", "http"] },
  ]);
  assert.deepEqual(steps("swift", "npm", "swift-argument-parser", "minor"), [
    { file: "swift", args: ["package", "update", "swift-argument-parser"] },
  ]);
});

test("npm and bun take names only: a version is refused, not silently ignored", () => {
  assert.throws(() => buildUpdatePlan(project("node", "npm"), "vite@6.4.1", "minor"), /names only/);
  assert.throws(() => buildUpdatePlan(project("node", "bun"), "@scope/pkg@1.0.0", "minor"), /names only/);
});

test("runSteps starts programs without a shell and stops at the first failure", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "depsonar-steps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "marker");
  const shellText = `$(touch ${marker}); \`touch ${marker}\` && touch ${marker}`;

  const echoed = runSteps(
    [{ file: process.execPath, args: ["-e", "process.stdout.write(process.argv[1])", shellText] }],
    dir
  );
  assert.equal(echoed, shellText);
  assert.equal(existsSync(marker), false, "shell syntax in an argument was executed");

  assert.throws(
    () => runSteps(
      [
        { file: process.execPath, args: ["-e", "console.error('first step broke'); process.exit(3)"] },
        { file: process.execPath, args: ["-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`] },
      ],
      dir
    ),
    /Command failed: .*first step broke/s
  );
  assert.equal(existsSync(marker), false, "the step after a failure still ran");
});

test("depsonar_update refuses a hostile packages argument before any command runs", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "depsonar-update-"));
  const app = join(home, "projects", "app");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", dependencies: { leftpad: "1.0.0" } }));
  writeFileSync(join(home, ".depsonarrc.json"), JSON.stringify({ projectsDir: join(home, "projects") }));
  const tools = fakeTools(home, '{"leftpad":{"current":"1.0.0","wanted":"1.0.0","latest":"2.0.0"}}');
  const marker = join(home, "marker");

  const client = new Client({ name: "depsonar-packages-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: { HOME: home, USERPROFILE: home, PATH: `${tools.bin}:/usr/bin:/bin` },
      stderr: "pipe",
    })
  );
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });

  for (const bad of hostile(marker)) {
    for (const dry_run of [false, true]) {
      const result = await client.callTool({ name: "depsonar_update", arguments: { project: app, packages: bad, dry_run } });
      assert.equal(result.isError, true, `accepted ${JSON.stringify(bad)}`);
      assert.match(result.content[0].text, /Refused package/);
    }
  }
  assert.equal(tools.calls(), "", "a command ran although every call was refused");
  assert.equal(existsSync(marker), false);

  // A valid name reaches the package manager as one argument per package.
  const accepted = await client.callTool({ name: "depsonar_update", arguments: { project: app, packages: "leftpad" } });
  assert.notEqual(accepted.isError, true, accepted.content[0].text);
  assert.match(tools.calls(), /^npx \[-y\] \[npm-check-updates\] \[-u\] \[--target\] \[minor\] \[leftpad\]\nnpm \[install\]$/m);
});

test("depsonar_changelog never hands a hostile dependency name to npm view", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "depsonar-changelog-"));
  const marker = join(dir, "marker");
  const outdated = {
    [`a; touch ${marker}`]: { current: "1.0.0", wanted: "1.0.0", latest: "2.0.0" },
    "--registry=http://evil": { current: "1.0.0", wanted: "1.0.0", latest: "2.0.0" },
    leftpad: { current: "1.0.0", wanted: "1.0.0", latest: `2.0.0$(touch ${marker})` },
    vite: { current: "5.0.0", wanted: "5.0.0", latest: "6.0.0" },
  };
  const tools = fakeTools(dir, JSON.stringify(outdated));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }));
  const previousPath = process.env.PATH;
  process.env.PATH = `${tools.bin}:/usr/bin:/bin`;
  t.after(() => {
    process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  });

  const result = getProjectChangelog(dir, "app");

  assert.equal(existsSync(marker), false, "a dependency name was executed by a shell");
  const views = tools.calls().split("\n").filter((line) => line.includes("[view]"));
  assert.deepEqual(views, [
    "npm [view] [vite] [repository.url] [homepage] [--json]",
    "npm [view] [vite@6.0.0] [description] [deprecated] [--json]",
  ]);
  const skipped = result.entries.filter((entry) => /Not looked up/.test(entry.releaseNotes ?? ""));
  assert.equal(skipped.length, 3);
});
