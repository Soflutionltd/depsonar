// Run with: npm test (builds first, then tests dist/)
// The dashboard API can run commands: only the page it serves, opened with this launch's token, may call it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// A home of its own, set before the server reads any configuration.
const home = mkdtempSync(join(tmpdir(), "depsonar-dashboard-"));
const app = join(home, "projects", "app");
mkdirSync(app, { recursive: true });
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", version: "1.0.0" }));
writeFileSync(join(home, ".depsonarrc.json"), JSON.stringify({ projectsDir: join(home, "projects") }));
process.env.HOME = home;
process.env.USERPROFILE = home;

const { createDashboardServer, startDashboard, TOKEN_HEADER } = await import("../dist/dashboard.js");

let server;
let token;
let port;

before(async () => {
  // The real start-up path, on a free port, without the background scheduler.
  ({ server, token } = startDashboard(0, false));
  await new Promise((resolve) => server.once("listening", resolve));
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

// node:http lets a test send any Host and Origin, which fetch() forbids.
function request({ method = "GET", path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const page = () => ({ [TOKEN_HEADER]: token, origin: `http://127.0.0.1:${port}` });
const dryRunUpdate = (headers, payload = { project: "app", dryRun: true }) =>
  request({ method: "POST", path: "/api/update", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });

test("the token is 32 random bytes, new for each server", () => {
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.notEqual(createDashboardServer().token, token);
});

test("the server listens on the loopback address only", () => {
  assert.equal(server.address().address, "127.0.0.1");
});

test("a request without the token is refused on every API route", async () => {
  for (const path of ["/api/status", "/api/scan/progress", "/api/project/app", "/api/autoupdate"]) {
    const res = await request({ path });
    assert.equal(res.status, 401, path);
  }
  for (const path of ["/api/update", "/api/scan", "/api/autoupdate"]) {
    const res = await request({ method: "POST", path, headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401, path);
  }
  const wrong = await dryRunUpdate({ [TOKEN_HEADER]: "0".repeat(64) });
  assert.equal(wrong.status, 401);
  assert.match(JSON.parse(wrong.text).error, /access token/);
});

test("a request with another Host is refused, token or not (DNS rebinding)", async () => {
  for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`, `localhost.evil.example:${port}`]) {
    const api = await dryRunUpdate({ ...page(), host });
    assert.equal(api.status, 403, host);
    const html = await request({ path: "/", headers: { host } });
    assert.equal(html.status, 403, host);
  }
});

test("a request sent by another origin is refused, token or not", async () => {
  for (const origin of ["https://evil.example", "http://evil.example", `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`, "null"]) {
    const res = await dryRunUpdate({ ...page(), origin });
    assert.equal(res.status, 403, origin);
    assert.match(JSON.parse(res.text).error, /another origin/);
  }
});

test("no response opens the API to other origins", async () => {
  const preflight = await request({
    method: "OPTIONS", path: "/api/update",
    headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  assert.notEqual(Math.floor(preflight.status / 100), 2);
  for (const res of [preflight, await request({ path: "/api/status", headers: page() }), await request({ path: "/" })]) {
    const cors = Object.keys(res.headers).filter((name) => name.startsWith("access-control-"));
    assert.deepEqual(cors, []);
  }
});

test("a request that changes something must be a POST with a JSON content type", async () => {
  const form = await request({
    method: "POST", path: "/api/update",
    headers: { ...page(), "content-type": "text/plain" },
    body: JSON.stringify({ project: "app", dryRun: true }),
  });
  assert.equal(form.status, 415);
  const viaGet = await request({ path: "/api/update", headers: page() });
  assert.equal(viaGet.status, 404);
  const viaPut = await request({ method: "PUT", path: "/api/autoupdate", headers: { ...page(), "content-type": "application/json" }, body: "{}" });
  assert.equal(viaPut.status, 405);
  const notJson = await dryRunUpdate(page(), undefined);
  assert.equal((await request({ method: "POST", path: "/api/update", headers: { ...page(), "content-type": "application/json" }, body: "{" })).status, 400);
  assert.equal(notJson.status, 200);
});

test("the page itself is accepted: read, preview an update, switch auto-update", async () => {
  const html = await request({ path: "/" });
  assert.equal(html.status, 200);
  assert.match(html.headers["content-type"], /text\/html/);
  assert.equal(html.headers["x-frame-options"], "DENY");
  assert.equal(html.text.includes(token), false, "the page must not carry the token");
  assert.match(html.text, /X-Depsonar-Token/);

  const status = await request({ path: "/api/status", headers: page() });
  assert.equal(status.status, 200);
  assert.deepEqual(JSON.parse(status.text).projects, []);

  const viaLocalhost = await request({ path: "/api/status", headers: { [TOKEN_HEADER]: token, host: `localhost:${port}`, origin: `http://localhost:${port}` } });
  assert.equal(viaLocalhost.status, 200);

  const preview = await dryRunUpdate(page());
  assert.equal(preview.status, 200);
  assert.deepEqual(JSON.parse(preview.text), { command: "npx -y npm-check-updates -u --target minor && npm install", dryRun: true });

  const toggled = await request({
    method: "POST", path: "/api/autoupdate",
    headers: { ...page(), "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ project: "app", enabled: true }),
  });
  assert.equal(toggled.status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".depsonarrc.json"), "utf-8")).autoUpdate, ["app"]);
});

test("a hostile packages value sent by the page is refused and runs nothing", async () => {
  const marker = join(home, "marker");
  for (const packages of [`a; touch ${marker}`, "$(id)", "--registry=http://evil"]) {
    const res = await dryRunUpdate(page(), { project: "app", packages, dryRun: false });
    assert.equal(res.status, 400, packages);
    assert.match(JSON.parse(res.text).error, /Refused package/);
  }
  assert.equal(existsSync(marker), false);
  const badLevel = await dryRunUpdate(page(), { project: "app", level: "everything", dryRun: true });
  assert.equal(badLevel.status, 400);
});

test("a project or package name cannot break out of the page's inline handlers", async () => {
  const vm = await import("node:vm");
  const html = readFileSync(new URL("../dashboard.html", import.meta.url), "utf-8");
  assert.doesNotMatch(html, /'\$\{esc\(/, "a name is still placed between quotes with esc() alone");

  const context = vm.createContext({ seen: [], pwned: false });
  vm.runInContext(`${html.match(/^function esc\(s\)\{.*\}$/m)[0]}\n${html.match(/^function jsArg\(s\)\{.*\}$/m)[0]}`, context);
  const decodeAttribute = (text) => text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  for (const name of ["app", "');pwned=true;('", '");pwned=true;("', "\\');pwned=true;//", "</script><img src=x onerror=pwned=true>", "a&quot;);pwned=true;//", "line\nbreak"]) {
    context.name = name;
    const attribute = vm.runInContext("`openDetail(${jsArg(name)})`", context);
    assert.doesNotMatch(attribute, /["<>]/, "the attribute value would end early");
    vm.runInContext(`function openDetail(value){ seen.push(value) }\n${decodeAttribute(attribute)}`, context);
    assert.equal(context.seen.at(-1), name);
    assert.equal(context.pwned, false, `code ran for ${JSON.stringify(name)}`);
  }
});
