// Run with: npm test (builds first, then tests dist/)
// The per-project auto-update switch: what the dashboard saves is what the background runs read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const serverEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

// A home with two outdated npm projects and fake npm / npx that record their arguments.
function sandbox(t, config) {
  const home = mkdtempSync(join(tmpdir(), "depsonar-autoupdate-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  const log = join(home, "calls.log");
  mkdirSync(bin);
  writeFileSync(log, "");
  for (const name of ["on", "off"]) {
    mkdirSync(join(home, "projects", name), { recursive: true });
    writeFileSync(join(home, "projects", name, "package.json"), JSON.stringify({ name, dependencies: { leftpad: "1.0.0" } }));
  }
  const outdated = '{"leftpad":{"current":"1.0.0","wanted":"1.1.0","latest":"1.1.0"}}';
  for (const tool of ["npm", "npx"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "$(basename "$PWD"): ${tool} $*" >> "${log}"\necho '${outdated}'\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  writeFileSync(join(home, ".depsonarrc.json"), JSON.stringify({ projectsDir: join(home, "projects"), ...config }));
  const env = { HOME: home, USERPROFILE: home, PATH: `${bin}:/usr/bin:/bin` };
  return { home, env, updates: () => readFileSync(log, "utf-8").split("\n").filter((line) => line.includes("npm-check-updates") || line.endsWith("npm install")) };
}

test("loadConfig returns the auto-update list saved in the config file", (t) => {
  const { env } = sandbox(t, { autoUpdate: ["on", 42, "other"] });
  const script = 'import("./dist/services/project.js").then((m) => console.log(JSON.stringify(m.loadConfig().autoUpdate)))';
  const out = execFileSync(process.execPath, ["-e", script], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, encoding: "utf-8" });
  assert.deepEqual(JSON.parse(out), ["on", "other"]);
});

test("the background check updates the projects switched on, and only those", (t) => {
  const { env, updates } = sandbox(t, { autoUpdate: ["on"] });
  execFileSync(process.execPath, [serverEntry, "--check"], { env, stdio: "pipe" });
  assert.deepEqual(updates(), [
    "on: npx -y npm-check-updates -u --target minor",
    "on: npm install",
  ]);
});

test("without the switch, the background check updates nothing", (t) => {
  const { env, updates } = sandbox(t, {});
  execFileSync(process.execPath, [serverEntry, "--check"], { env, stdio: "pipe" });
  assert.deepEqual(updates(), []);
});
