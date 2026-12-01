#!/usr/bin/env node
/**
 * depsonar dashboard v3: Full dependency management interface
 * http://127.0.0.1:24681
 *
 * The API can run commands in the user's projects, so every request is checked: loopback
 * listener, exact Host header (DNS rebinding), same-origin Origin, and a random token that
 * only the address printed at startup carries.
 */
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverProjects, getOutdated, isMajorUpdate,
  groupByEcosystem, buildUpdatePlan,
  computeHealthReport, runSteps, loadConfig, saveConfig,
  getFrameworkVersion, writeCache,
} from "./services/project.js";
import type { CacheEntry } from "./types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = 24681;
const CACHE_PATH = join(homedir(), ".depsonar-cache.json");

// ─── Scan Progress State ───────────────────────────────────────────────
let scanning = false;
let scanProgress = { current: 0, total: 0, currentProject: "", percent: 0 };

function readCacheFile() {
  if (!existsSync(CACHE_PATH)) return null;
  try { return JSON.parse(readFileSync(CACHE_PATH, "utf-8")); } catch { return null; }
}

export const TOKEN_HEADER = "x-depsonar-token";
const MAX_BODY_BYTES = 64 * 1024;
const UPDATE_LEVELS = ["patch", "minor", "latest"];

/** A request refused with a status and a message, instead of a crash or a silent default. */
class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// No Access-Control-Allow-* header anywhere: another origin can neither read a response nor pass a preflight.
function jsonRes(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // An oversized body is left unread: the connection must not be reused.
    ...(status === 413 ? { Connection: "close" } : {}),
  });
  res.end(JSON.stringify(data));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        // Stop reading without cutting the socket, so the 413 answer reaches the client.
        req.removeAllListeners("data");
        req.pause();
        reject(new HttpError(413, `Request body larger than ${MAX_BODY_BYTES} bytes.`));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return typeof value === "string" ? value : "";
}

function sameToken(given: string, expected: string): boolean {
  // Hashed first so both buffers have the same length, whatever was sent.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Refuses, before any route runs, a request that does not come from the dashboard page itself.
 * `port` is the port the server really listens on.
 */
function assertTrustedRequest(req: IncomingMessage, url: string, port: number, token: string): void {
  // The browser sends the name it was given: a rebinding site arrives as "evil.example:24681".
  const host = header(req, "host");
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    throw new HttpError(403, "Refused: this dashboard only answers to 127.0.0.1 or localhost on its own port.");
  }
  const origin = header(req, "origin");
  if (origin && origin !== `http://${host}`) {
    throw new HttpError(403, "Refused: request sent by another origin.");
  }
  if (req.method !== "GET" && req.method !== "POST") {
    throw new HttpError(405, "Only GET and POST are accepted.");
  }
  if (!url.startsWith("/api/")) return;

  if (!sameToken(header(req, TOKEN_HEADER), token)) {
    throw new HttpError(401, "Missing or wrong access token. Open the address printed by `depsonar --dashboard`: it carries the token.");
  }
  if (req.method === "POST" && !/^application\/json\s*(;|$)/i.test(header(req, "content-type"))) {
    throw new HttpError(415, "POST requests must be sent with Content-Type: application/json.");
  }
}

let htmlCache: string | null = null;
function getHtml(): string {
  if (htmlCache) return htmlCache;
  const htmlPath = join(__dirname, "..", "dashboard.html");
  if (!existsSync(htmlPath)) {
    throw new HttpError(500, `Dashboard page not found at ${htmlPath}: the installation is incomplete.`);
  }
  htmlCache = readFileSync(htmlPath, "utf-8");
  return htmlCache;
}

// ─── Inline scan with progress tracking ────────────────────────────────
// getOutdated uses execSync, so we yield the event loop between each project
function yieldEvent(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

async function runScanWithProgress() {
  const projects = discoverProjects();
  if (projects.length === 0) return;

  scanProgress = { current: 0, total: projects.length, currentProject: "", percent: 0 };
  const entries: CacheEntry[] = [];

  for (let i = 0; i < projects.length; i++) {
    const info = projects[i];
    scanProgress.current = i;
    scanProgress.currentProject = info.name;
    scanProgress.percent = Math.round((i / projects.length) * 100);

    // Yield so HTTP server can respond to progress polls
    await yieldEvent();

    try {
      const outdated = getOutdated(info.path, info);
      const outdatedCount = Object.keys(outdated).length;
      const majorCount = Object.entries(outdated).filter(([, pkg]) =>
        isMajorUpdate(pkg.current, pkg.latest)
      ).length;

      let score = 100;
      score -= Math.min(outdatedCount * 3, 40);
      score -= majorCount * 10;
      score = Math.max(0, Math.min(100, score));

      entries.push({
        project: info.name, path: info.path, language: info.language,
        framework: info.framework, outdatedCount, majorCount,
        securityIssues: null, score, checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error(`[dashboard] ${info.name}: check failed: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }

    scanProgress.current = i + 1;
    scanProgress.percent = Math.round(((i + 1) / projects.length) * 100);
  }

  writeCache(entries);
  scanProgress = { current: projects.length, total: projects.length, currentProject: "Done", percent: 100 };
}

// ─── Request Handler ───────────────────────────────────────────────────
async function handleRequest(req: IncomingMessage, res: ServerResponse, token: string) {
  const url = req.url || "/";
  const port = (req.socket.address() as AddressInfo).port;
  assertTrustedRequest(req, url, port, token);
  const isGet = req.method === "GET";

  // API: Overview + progress
  if (url === "/api/status" && isGet) {
    const cache = readCacheFile();
    const base = cache || { projects: [], updatedAt: null };
    return jsonRes(res, { ...base, scanning, scanProgress });
  }

  // API: Scan progress only (lightweight poll)
  if (url === "/api/scan/progress" && isGet) {
    return jsonRes(res, { scanning, ...scanProgress });
  }

  // API: Project detail (live scan)
  if (url.startsWith("/api/project/") && isGet) {
    let projectName: string;
    try {
      projectName = decodeURIComponent(url.replace("/api/project/", "").split("?")[0]);
    } catch {
      throw new HttpError(400, "The project name in the address is not valid percent-encoding.");
    }
    const projects = discoverProjects();
    const info = projects.find(p => p.name === projectName);
    if (!info) return jsonRes(res, { error: "Project not found" }, 404);

    try {
      const outdated = getOutdated(info.path, info);
      const grouped = groupByEcosystem(outdated);
      const health = computeHealthReport(info);

      const enrichedGroups: Record<string, any[]> = {};
      for (const [ecosystem, items] of Object.entries(grouped)) {
        enrichedGroups[ecosystem] = items.map(([name, pkg]) => ({
          name, ...pkg,
          updateType: isMajorUpdate(pkg.current, pkg.latest) ? "major"
            : pkg.current !== pkg.wanted ? "minor" : "patch",
        }));
      }

      return jsonRes(res, {
        project: info.name, path: info.path,
        language: info.language, framework: info.framework,
        packageManager: info.packageManager,
        outdatedCount: Object.keys(outdated).length,
        majorCount: Object.values(outdated).filter(p => isMajorUpdate(p.current, p.latest)).length,
        securityIssues: health.securityIssues, health, groups: enrichedGroups,
        updateCommands: {
          safe: buildUpdatePlan(info, undefined, "minor").display,
          latest: buildUpdatePlan(info, undefined, "latest").display,
        },
      });
    } catch (err: any) {
      return jsonRes(res, { error: err.message }, 500);
    }
  }

  // API: Trigger scan
  if (url === "/api/scan" && req.method === "POST") {
    if (scanning) return jsonRes(res, { error: "Scan already in progress" }, 409);
    scanning = true;
    jsonRes(res, { started: true });
    try { await runScanWithProgress(); } catch (e) { console.error("[dashboard] Scan error:", e); }
    scanning = false;
    return;
  }

  // API: Update dependencies
  if (url === "/api/update" && req.method === "POST") {
    const { project, packages, level = "minor", dryRun = false } = await readJsonBody(req);
    if (typeof project !== "string") throw new HttpError(400, "`project` must be a string.");
    if (packages !== undefined && typeof packages !== "string") throw new HttpError(400, "`packages` must be a string.");
    if (typeof level !== "string" || !UPDATE_LEVELS.includes(level)) {
      throw new HttpError(400, `\`level\` must be one of: ${UPDATE_LEVELS.join(", ")}.`);
    }
    if (typeof dryRun !== "boolean") throw new HttpError(400, "`dryRun` must be true or false.");
    const projects = discoverProjects();
    const info = projects.find(p => p.name === project);
    if (!info) return jsonRes(res, { error: "Project not found" }, 404);
    let plan;
    try {
      plan = buildUpdatePlan(info, packages, level);
    } catch (err: any) {
      return jsonRes(res, { error: err.message, success: false }, 400);
    }
    if (dryRun) return jsonRes(res, { command: plan.display, dryRun: true });
    try {
      const output = runSteps(plan.steps, info.path);
      return jsonRes(res, { command: plan.display, output, success: true });
    } catch (err: any) {
      return jsonRes(res, { command: plan.display, error: err.message, success: false });
    }
  }

  // API: Get auto-update config
  if (url === "/api/autoupdate" && req.method === "GET") {
    const config = loadConfig();
    return jsonRes(res, { autoUpdate: config.autoUpdate });
  }

  // API: Toggle auto-update
  if (url === "/api/autoupdate" && req.method === "POST") {
    const { project, enabled } = await readJsonBody(req);
    if (typeof project !== "string") throw new HttpError(400, "`project` must be a string.");
    if (typeof enabled !== "boolean") throw new HttpError(400, "`enabled` must be true or false.");
    const config = loadConfig();
    const list = config.autoUpdate;
    if (enabled && !list.includes(project)) list.push(project);
    else if (!enabled) { const idx = list.indexOf(project); if (idx >= 0) list.splice(idx, 1); }
    saveConfig({ autoUpdate: list });
    return jsonRes(res, { autoUpdate: list });
  }

  if (url.startsWith("/api/")) throw new HttpError(404, "Unknown API route or method.");
  if (!isGet) throw new HttpError(405, "The page is served with GET only.");

  // Serve HTML. It holds no secret: the token stays in the address the user opened.
  const html = getHtml();
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(html);
}

/** The HTTP server, not yet listening, and the token its API requires (new at every launch). */
export function createDashboardServer(): { server: Server; token: string } {
  const token = randomBytes(32).toString("hex");
  const server = createServer((req, res) => {
    handleRequest(req, res, token).catch((err: unknown) => {
      if (res.headersSent) return;
      if (err instanceof HttpError) return jsonRes(res, { error: err.message }, err.status);
      console.error("[depsonar] Dashboard request failed:", err);
      jsonRes(res, { error: err instanceof Error ? err.message : String(err) }, 500);
    });
  });
  return { server, token };
}

/**
 * Listens on the loopback address only. `schedule: false` leaves out the background scans
 * and auto-updates (tests).
 */
export function startDashboard(port = PORT, schedule = true): { server: Server; token: string } {
  const { server, token } = createDashboardServer();
  server.listen(port, "127.0.0.1", () => {
  const listeningPort = (server.address() as AddressInfo).port;
  console.error(`[depsonar] Dashboard v3 running. Open this address (it carries this launch's access token):`);
  console.error(`[depsonar]   http://127.0.0.1:${listeningPort}/#token=${token}`);
  if (!schedule) return;

  // ─── Built-in Background Scheduler ─────────────────────────────────
  const SCAN_INTERVAL = 12 * 60 * 60 * 1000; // 12h
  const UPDATE_INTERVAL = 24 * 60 * 60 * 1000; // 24h

  async function backgroundScan() {
    if (scanning) return;
    console.error("[depsonar] Background scan starting...");
    scanning = true;
    try { await runScanWithProgress(); } catch (e) { console.error("[depsonar] Background scan error:", e); }
    scanning = false;
    console.error("[depsonar] Background scan complete.");
  }

  async function backgroundAutoUpdate() {
    const config = loadConfig();
    const autoList = config.autoUpdate;
    if (!autoList.length) return;
    console.error(`[depsonar] Auto-updating ${autoList.length} projects (minor+patch only)...`);
    const projects = discoverProjects();
    let ok = 0, fail = 0;
    for (const name of autoList) {
      const info = projects.find(p => p.name === name);
      if (!info) continue;
      try {
        runSteps(buildUpdatePlan(info, undefined, "minor").steps, info.path);
        ok++;
        console.error(`[depsonar]   ✓ ${name}`);
      } catch (e: any) {
        fail++;
        console.error(`[depsonar]   ✗ ${name}: ${e.message}`);
      }
    }
    console.error(`[depsonar] Auto-update done: ${ok} updated, ${fail} failed.`);
    // Rescan after updates
    if (ok > 0) await backgroundScan();
  }

  // Initial scan on startup (after 10s to let things settle)
  setTimeout(backgroundScan, 10_000);

  // Periodic scan every 12h
  setInterval(backgroundScan, SCAN_INTERVAL);

  // Periodic auto-update every 24h (only projects with auto-update toggle ON)
  setInterval(backgroundAutoUpdate, UPDATE_INTERVAL);
});
  return { server, token };
}

// Started directly (`depsonar-dashboard`), not imported by index.js or a test.
function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isDirectRun()) startDashboard();
