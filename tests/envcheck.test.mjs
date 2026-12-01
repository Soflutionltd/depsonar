// Run with: npm test (builds first, then tests dist/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkProjectEnv } from "../dist/services/envcheck.js";

function project(t, lockAgeSeconds) {
  const dir = mkdtempSync(join(tmpdir(), "depsonar-envcheck-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }));
  writeFileSync(join(dir, "package-lock.json"), "{}");
  const now = Date.now() / 1000;
  utimesSync(join(dir, "package.json"), now, now);
  utimesSync(join(dir, "package-lock.json"), now - lockAgeSeconds, now - lockAgeSeconds);
  return dir;
}

const stale = (issues) => issues.filter((issue) => issue.type === "stale_lockfile");

test("a lockfile older than package.json is reported", (t) => {
  const issues = stale(checkProjectEnv(project(t, 3600), "app"));
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /package-lock\.json is older than package\.json\. Run `npm install`/);
});

test("a lockfile written with package.json (within a minute) is not reported", (t) => {
  assert.deepEqual(stale(checkProjectEnv(project(t, 10), "app")), []);
});
