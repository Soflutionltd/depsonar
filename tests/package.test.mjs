// Run with: npm test (builds first, then tests dist/)
// What is published and declared must match what the code needs and can do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getCheckerPath } from "../dist/tools/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the npm package ships the dashboard page next to dist/, where dashboard.js looks for it", () => {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf-8" }));
  const files = pack.files.map((file) => file.path);
  assert.ok(files.includes("dashboard.html"), "dashboard.html is not in the package");
  assert.ok(files.includes("dist/dashboard.js"));
  assert.ok(files.includes("bin/supervise.cjs"));
});

test("the background checker is scheduled with the script that exists in the package", () => {
  const checker = getCheckerPath();
  assert.equal(checker, fileURLToPath(new URL("../dist/checker.js", import.meta.url)));
  assert.ok(existsSync(checker));
});

test("the extension manifest only declares the systems the code runs on", () => {
  const manifest = JSON.parse(readFileSync(new URL("../.mcp/manifest.json", import.meta.url), "utf-8"));
  // Commands go through /bin/sh and `which`: no Windows.
  assert.deepEqual(manifest.compatibility.platforms, ["darwin", "linux"]);
});
