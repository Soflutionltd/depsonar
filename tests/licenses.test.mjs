// Run with: npm test (builds first, then tests dist/)
// A license report must never say "all permissive" about dependencies it did not read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkProjectLicenses, checkAllProjectLicenses } from "../dist/services/licenses.js";
import { formatLicenses } from "../dist/services/formatter.js";

function project(t, name = "app") {
  const root = mkdtempSync(join(tmpdir(), "depsonar-licenses-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name }));
  return dir;
}

// The layout pnpm writes: real packages under node_modules/.pnpm, symbolic links at the top level.
function installPnpmStyle(dir, name, manifest) {
  const store = join(dir, "node_modules", ".pnpm", `${name.replace("/", "+")}@1.0.0`, "node_modules", name);
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "package.json"), JSON.stringify({ name, version: "1.0.0", ...manifest }));
  const link = join(dir, "node_modules", name);
  mkdirSync(join(link, ".."), { recursive: true });
  symlinkSync(store, link, "dir");
}

test("packages installed by pnpm (symbolic links) are read, scoped ones included", (t) => {
  const dir = project(t);
  installPnpmStyle(dir, "left-pad", { license: "MIT" });
  installPnpmStyle(dir, "copyleft-lib", { license: "GPL-3.0" });
  installPnpmStyle(dir, "@scope/mystery", {});

  const result = checkProjectLicenses(dir, "app");
  assert.equal(result.totalScanned, 3);
  assert.equal(result.unreadReason, null);
  assert.equal(result.issues, 1);
  assert.deepEqual(result.packages.map((p) => [p.package, p.status]).sort(), [
    ["@scope/mystery", "unknown"],
    ["copyleft-lib", "warning"],
  ]);
});

test("no node_modules: the report says nothing was read, never that all is permissive", (t) => {
  const dir = project(t);
  const result = checkProjectLicenses(dir, "app");
  assert.match(result.unreadReason, /no node_modules folder/);

  const report = formatLicenses([result]);
  assert.match(report, /No dependency was read/);
  assert.match(report, /\*\*app\*\*: no node_modules folder/);
  assert.doesNotMatch(report, /permissive/);
});

test("an empty node_modules and a project that is not npm are reported as unread too", (t) => {
  const dir = project(t);
  mkdirSync(join(dir, "node_modules"));
  assert.match(checkProjectLicenses(dir, "app").unreadReason, /holds no package/);

  const python = mkdtempSync(join(tmpdir(), "depsonar-licenses-py-"));
  t.after(() => rmSync(python, { recursive: true, force: true }));
  writeFileSync(join(python, "requirements.txt"), "requests==2.32.0\n");
  assert.match(checkProjectLicenses(python, "py").unreadReason, /not an npm project/);
});

test("unknown licenses are listed for a single project even without a copyleft one", (t) => {
  const dir = project(t);
  installPnpmStyle(dir, "left-pad", { license: "MIT" });
  installPnpmStyle(dir, "mystery", { license: "Custom-EULA" });

  const report = formatLicenses([checkProjectLicenses(dir, "app")]);
  assert.match(report, /\| mystery \| Custom-EULA \| ❓ unknown \|/);
  assert.match(report, /\*\*2\*\* installed package\(s\) read/);
  assert.doesNotMatch(report, /✅/);
});

test("a clean result states how many packages were read, and a mixed scan keeps the unread projects", (t) => {
  const clean = project(t, "clean");
  installPnpmStyle(clean, "left-pad", { license: "MIT" });
  const bare = project(t, "bare");

  assert.match(formatLicenses([checkProjectLicenses(clean, "clean")]), /✅[\s\S]*\*\*1\*\* installed package\(s\) read in \*\*1\*\* project/);

  const report = formatLicenses(checkAllProjectLicenses([{ name: "clean", path: clean }, { name: "bare", path: bare }]));
  assert.match(report, /Not checked: no dependency read \(1 project\(s\)\)/);
  assert.match(report, /\*\*bare\*\*/);
});
