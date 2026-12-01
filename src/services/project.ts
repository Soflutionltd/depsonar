import { execFileSync, execSync } from "child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from "fs";
import { join, basename, resolve, relative } from "path";
import { homedir } from "os";
import { auditProject } from "./audit.js";
import {
  COMMAND_TIMEOUT,
  ECOSYSTEM_GROUPS,
  FRAMEWORK_DETECTORS,
  LANGUAGE_MARKERS,
  CACHE_FILENAME,
  CACHE_MAX_AGE_MS,
  SERVER_VERSION,
} from "../constants.js";
import type {
  PackageManager,
  Language,
  OutdatedPackage,
  ProjectInfo,
  HealthReport,
  CacheFile,
  CacheEntry,
} from "../types.js";

// ─── Config ────────────────────────────────────────────────────────────

const DEFAULT_PROJECTS_DIRS = [
  join(homedir(), "Projects"),
  join(homedir(), "Developer"),
  join(homedir(), "Code"),
  join(homedir(), "dev"),
];

export function getProjectsDir(): string {
  const configPaths = [
    join(homedir(), ".depsonarrc.json"),
    join(homedir(), ".config", "depsonar", "config.json"),
  ];

  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const config = JSON.parse(readFileSync(configPath, "utf-8"));
        if (config.projectsDir && existsSync(config.projectsDir)) {
          return resolve(config.projectsDir);
        }
      } catch { /* ignore */ }
    }
  }

  // DEPUP_PROJECTS_DIR is the name the variable had before the project was renamed: still read.
  const envDir = process.env.DEPSONAR_PROJECTS_DIR || process.env.DEPUP_PROJECTS_DIR;
  if (envDir && existsSync(envDir)) return resolve(envDir);

  for (const dir of DEFAULT_PROJECTS_DIRS) {
    if (existsSync(dir)) return dir;
  }

  return join(homedir(), "Projects");
}

// ─── Shell Execution ───────────────────────────────────────────────────

export function run(cmd: string, cwd: string): string {
  try {
    return execSync(cmd, {
      cwd,
      encoding: "utf-8",
      timeout: COMMAND_TIMEOUT,
      shell: "/bin/sh",
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "stdout" in err) {
      const stdout = (err as { stdout: string }).stdout;
      if (stdout) return stdout;
    }
    const message =
      err instanceof Error ? err.message
        : err && typeof err === "object" && "stderr" in err ? String((err as { stderr: string }).stderr)
        : String(err);
    throw new Error(`Command failed: ${cmd}\n${message}`);
  }
}

/** One program and its arguments, started without a shell: no argument is ever parsed as shell syntax. */
export interface CommandStep {
  file: string;
  args: string[];
}

export function formatSteps(steps: CommandStep[]): string {
  return steps.map((step) => [step.file, ...step.args].join(" ")).join(" && ");
}

/** Runs each step in order without a shell and stops at the first one that fails. */
export function runSteps(steps: CommandStep[], cwd: string): string {
  let output = "";
  for (const step of steps) {
    try {
      output += execFileSync(step.file, step.args, {
        cwd,
        encoding: "utf-8",
        timeout: COMMAND_TIMEOUT,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, FORCE_COLOR: "0" },
      });
    } catch (err: unknown) {
      const stderr = err && typeof err === "object" && "stderr" in err ? String((err as { stderr: unknown }).stderr).trim() : "";
      const message = stderr || (err instanceof Error ? err.message : String(err));
      throw new Error(`Command failed: ${formatSteps([step])}\n${message}`);
    }
  }
  return output;
}

function cmdExists(cmd: string): boolean {
  try {
    execSync(`which ${cmd}`, { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    return true;
  } catch {
    return false;
  }
}

// ─── Language Detection ────────────────────────────────────────────────

export function detectLanguage(dir: string): Language {
  for (const [lang, marker] of Object.entries(LANGUAGE_MARKERS)) {
    if (marker.files.some((f) => existsSync(join(dir, f)))) {
      return lang as Language;
    }
  }
  return "node"; // default
}

export function detectPackageManager(dir: string): PackageManager {
  if (existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock"))) return "bun";
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  return "npm";
}

export function detectFramework(dir: string): string {
  for (const [name, files] of Object.entries(FRAMEWORK_DETECTORS)) {
    if (files.some((f) => {
      // Handle glob patterns for Xcode
      if (f.startsWith("*.")) {
        const ext = f.slice(1);
        try {
          return readdirSync(dir).some((entry) => entry.endsWith(ext));
        } catch { return false; }
      }
      return existsSync(join(dir, f));
    })) return name;
  }

  const lang = detectLanguage(dir);
  try {
    if (lang === "node") {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

      // Frameworks (order matters: specific before generic)
      if (allDeps["solid-start"]) return "SolidStart";
      if (allDeps["solid-js"]) return "Solid.js";
      if (allDeps["@sveltejs/kit"]) return "SvelteKit";
      if (allDeps["svelte"]) return "Svelte";
      if (allDeps["next"]) return "Next.js";
      if (allDeps["react"]) return "React";
      if (allDeps["vue"]) return "Vue";
      if (allDeps["express"]) return "Express";
      if (allDeps["fastify"]) return "Fastify";
      if (allDeps["hono"]) return "Hono";
    }
  } catch { /* ignore */ }

  return LANGUAGE_MARKERS[lang]?.name || "Unknown";
}

export function getProjectInfo(dir: string): ProjectInfo | null {
  const lang = detectLanguage(dir);

  // Must have at least one marker file
  const marker = LANGUAGE_MARKERS[lang];
  if (!marker || !marker.files.some((f) => existsSync(join(dir, f)))) return null;

  let deps: Record<string, string> = {};
  let devDeps: Record<string, string> = {};
  let name = basename(dir);
  let nodeVersion: string | undefined;

  if (lang === "node") {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
      name = pkg.name || name;
      deps = pkg.dependencies || {};
      devDeps = pkg.devDependencies || {};
      nodeVersion = pkg.engines?.node;
    } catch { /* ignore */ }
  } else if (lang === "python") {
    // Read requirements.txt or pyproject.toml for dep names
    try {
      if (existsSync(join(dir, "requirements.txt"))) {
        const lines = readFileSync(join(dir, "requirements.txt"), "utf-8").split("\n");
        for (const line of lines) {
          const match = line.trim().match(/^([a-zA-Z0-9_-]+)/);
          if (match && !line.startsWith("#")) deps[match[1]] = "*";
        }
      }
    } catch { /* ignore */ }
  } else if (lang === "rust") {
    try {
      const cargo = readFileSync(join(dir, "Cargo.toml"), "utf-8");
      const nameMatch = cargo.match(/name\s*=\s*"([^"]+)"/);
      if (nameMatch) name = nameMatch[1];
    } catch { /* ignore */ }
  } else if (lang === "go") {
    try {
      const gomod = readFileSync(join(dir, "go.mod"), "utf-8");
      const moduleMatch = gomod.match(/module\s+(\S+)/);
      if (moduleMatch) name = moduleMatch[1].split("/").pop() || name;
    } catch { /* ignore */ }
  } else if (lang === "php") {
    try {
      const composer = JSON.parse(readFileSync(join(dir, "composer.json"), "utf-8"));
      name = composer.name || name;
      deps = composer.require || {};
      devDeps = composer["require-dev"] || {};
    } catch { /* ignore */ }
  }

  return {
    name,
    path: dir,
    language: lang,
    framework: detectFramework(dir),
    packageManager: lang === "node" ? detectPackageManager(dir) : "npm",
    nodeVersion,
    dependencies: deps,
    devDependencies: devDeps,
  };
}

export function discoverProjects(rootDir?: string): ProjectInfo[] {
  const dir = rootDir || getProjectsDir();
  if (!existsSync(dir)) return [];

  const projects: ProjectInfo[] = [];

  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      const info = getProjectInfo(fullPath);
      if (info) projects.push(info);
    }
  } catch { /* ignore */ }

  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Project Roots (monorepos, nested apps) ────────────────────────────

/** Files an audit tool reads: a folder holding one of them is audited on its own. */
export const AUDIT_LOCKFILES = [
  "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  "Cargo.lock", "composer.lock", "go.sum", "poetry.lock", "Pipfile.lock", "uv.lock", "requirements.txt",
];
export const ROOT_SCAN_MAX_DEPTH = 4;
const ROOT_SCAN_SKIP = new Set(["node_modules", "build", "dist", "target", "vendor", "Pods"]);

/**
 * Finds every project inside `rootDir`, `rootDir` included, down to ROOT_SCAN_MAX_DEPTH levels.
 * "lockfile": folders with a lockfile, one audit each (workspace members share the root's).
 * "manifest": folders with a manifest such as package.json, workspace members included.
 */
export function findProjectRoots(rootDir: string, mode: "lockfile" | "manifest"): ProjectInfo[] {
  const roots: ProjectInfo[] = [];

  const walk = (dir: string, depth: number): void => {
    if (mode === "manifest" || AUDIT_LOCKFILES.some((f) => existsSync(join(dir, f)))) {
      const info = getProjectInfo(dir);
      if (info) roots.push(info);
    }
    if (depth >= ROOT_SCAN_MAX_DEPTH) return;

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || ROOT_SCAN_SKIP.has(entry.name)) continue;
      walk(join(dir, entry.name), depth + 1);
    }
  };

  const start = resolve(rootDir);
  if (existsSync(start)) walk(start, 0);
  return roots.sort((a, b) => a.path.localeCompare(b.path));
}

/** "name (relative/path)" so that nested apps with the same package name stay distinct. */
export function projectRootLabel(baseDir: string, info: ProjectInfo): string {
  return `${info.name} (${relative(resolve(baseDir), info.path) || "."})`;
}

// ─── Multi-language Outdated Parsing ───────────────────────────────────

export function getOutdated(
  projectPath: string,
  info: ProjectInfo
): Record<string, OutdatedPackage> {
  const marker = LANGUAGE_MARKERS[info.language];
  if (!marker) return {};

  switch (marker.parseOutdated) {
    case "npm":
      return getOutdatedNpm(projectPath, info.packageManager);
    case "pip":
      return getOutdatedPip(projectPath);
    case "cargo":
      return getOutdatedCargo(projectPath);
    case "go":
      return getOutdatedGo(projectPath);
    case "composer":
      return getOutdatedComposer(projectPath);
    case "gem":
      return getOutdatedGem(projectPath);
    case "pub":
      return getOutdatedPub(projectPath);
    case "swift":
      return getOutdatedSwift(projectPath);
    case "gradle":
      return getOutdatedGradle(projectPath);
    default:
      return {};
  }
}

function getOutdatedNpm(projectPath: string, pm: PackageManager): Record<string, OutdatedPackage> {
  try {
    const raw = run(`${pm} outdated --json`, projectPath);
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);

    if (Array.isArray(parsed)) {
      const result: Record<string, OutdatedPackage> = {};
      for (const item of parsed) {
        result[item.name || item.package] = {
          current: item.current || "?",
          wanted: item.wanted || item.current || "?",
          latest: item.latest || "?",
          type: item.dependencyType,
        };
      }
      return result;
    }
    // npm leaves out "current" for a package that is not installed (no node_modules yet).
    const result: Record<string, OutdatedPackage> = {};
    for (const [name, item] of Object.entries(parsed as Record<string, Partial<OutdatedPackage>>)) {
      result[name] = {
        ...item,
        current: item.current ?? "not installed",
        wanted: item.wanted ?? item.latest ?? "?",
        latest: item.latest ?? "?",
      };
    }
    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${pm} outdated failed in ${projectPath}: ${reason}`);
  }
}

/**
 * Outdated check for a project that is one of several being scanned: a project whose check
 * fails is reported with its error instead of stopping the whole scan.
 */
export function checkOutdated(
  projectPath: string,
  info: ProjectInfo
): { outdated: Record<string, OutdatedPackage>; error?: string } {
  try {
    return { outdated: getOutdated(projectPath, info) };
  } catch (err) {
    const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { outdated: {}, error: reason };
  }
}

function getOutdatedPip(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("pip") && !cmdExists("pip3")) return {};
  try {
    const pipCmd = cmdExists("pip3") ? "pip3" : "pip";
    const raw = run(`${pipCmd} list --outdated --format=json`, projectPath);
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw) as Array<{ name: string; version: string; latest_version: string }>;

    const result: Record<string, OutdatedPackage> = {};
    for (const item of parsed) {
      result[item.name] = {
        current: item.version,
        wanted: item.latest_version,
        latest: item.latest_version,
      };
    }
    return result;
  } catch { return {}; }
}

function getOutdatedCargo(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("cargo")) {
    throw new Error("cargo is not installed: the Rust dependencies cannot be checked.");
  }
  if (cmdExists("cargo-outdated")) {
    const raw = run("cargo outdated --format json", projectPath);
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    const result: Record<string, OutdatedPackage> = {};
    for (const dep of parsed.dependencies || []) {
      if (dep.project !== dep.latest) {
        result[dep.name] = {
          current: dep.project,
          wanted: dep.compat,
          latest: dep.latest,
        };
      }
    }
    return result;
  }
  // Without the cargo-outdated plugin, cargo itself lists every compatible update and every
  // newer incompatible version ("available"), on stderr, without touching Cargo.lock.
  return parseCargoDryRun(run("cargo update --dry-run --verbose 2>&1", projectPath));
}

/** Parses `cargo update --dry-run --verbose`: "Updating x v1 -> v2" and "Unchanged x v1 (available: v3)". */
export function parseCargoDryRun(output: string): Record<string, OutdatedPackage> {
  const result: Record<string, OutdatedPackage> = {};
  const add = (name: string, entry: OutdatedPackage) => {
    result[result[name] ? `${name}@${entry.current}` : name] = entry;
  };
  for (const line of output.split("\n")) {
    const updating = line.match(/^\s*Updating (\S+) v(\S+) -> v(\S+)(?: \(available: v([^)\s]+)\))?/);
    if (updating) {
      const [, name, current, wanted, latest] = updating;
      add(name, { current, wanted, latest: latest ?? wanted });
      continue;
    }
    const unchanged = line.match(/^\s*Unchanged (\S+) v(\S+) \(available: v([^)\s]+)\)/);
    if (unchanged) {
      const [, name, current, latest] = unchanged;
      add(name, { current, wanted: current, latest });
    }
  }
  return result;
}

function getOutdatedGo(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("go")) return {};
  try {
    const raw = run("go list -m -u -json all", projectPath);
    if (!raw.trim()) return {};

    // go list outputs multiple JSON objects, not an array
    const result: Record<string, OutdatedPackage> = {};
    const objects = raw.split("\n}\n").filter((s) => s.trim());

    for (let obj of objects) {
      obj = obj.trim();
      if (!obj.endsWith("}")) obj += "}";
      try {
        const parsed = JSON.parse(obj);
        if (parsed.Update && parsed.Version) {
          const name = parsed.Path.split("/").slice(-2).join("/");
          result[name] = {
            current: parsed.Version,
            wanted: parsed.Update.Version,
            latest: parsed.Update.Version,
          };
        }
      } catch { /* skip malformed */ }
    }
    return result;
  } catch { return {}; }
}

function getOutdatedComposer(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("composer")) return {};
  try {
    const raw = run("composer outdated --format=json --direct", projectPath);
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);

    const result: Record<string, OutdatedPackage> = {};
    for (const item of parsed.installed || []) {
      if (item.version !== item.latest) {
        result[item.name] = {
          current: item.version,
          wanted: item.latest,
          latest: item.latest,
        };
      }
    }
    return result;
  } catch { return {}; }
}

function getOutdatedGem(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("bundle")) return {};
  try {
    const raw = run("bundle outdated --parseable", projectPath);
    if (!raw.trim()) return {};

    const result: Record<string, OutdatedPackage> = {};
    for (const line of raw.split("\n")) {
      // Format: gem-name (newest X.Y.Z, installed X.Y.Z)
      const match = line.match(/(\S+)\s+\(newest\s+(\S+),\s+installed\s+(\S+)/);
      if (match) {
        result[match[1]] = {
          current: match[3],
          wanted: match[2],
          latest: match[2],
        };
      }
    }
    return result;
  } catch { return {}; }
}

function getOutdatedPub(projectPath: string): Record<string, OutdatedPackage> {
  if (!cmdExists("dart") && !cmdExists("flutter")) return {};
  try {
    const cmd = cmdExists("flutter") ? "flutter pub outdated --json" : "dart pub outdated --json";
    const raw = run(cmd, projectPath);
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);

    const result: Record<string, OutdatedPackage> = {};
    for (const pkg of parsed.packages || []) {
      if (pkg.current?.version && pkg.latest?.version && pkg.current.version !== pkg.latest.version) {
        result[pkg.package] = {
          current: pkg.current.version,
          wanted: pkg.resolvable?.version || pkg.latest.version,
          latest: pkg.latest.version,
        };
      }
    }
    return result;
  } catch { return {}; }
}

/** The ecosystem has no way to tell which packages are outdated: not a failure, and never "up to date". */
export class OutdatedCheckUnsupportedError extends Error {}

function getOutdatedSwift(projectPath: string): never {
  // Swift Package Manager has no outdated command, and comparing each pin with the tags of its
  // repository is not done here. Listing the pins as "outdated" would be false: say so instead.
  let pinned = "";
  const resolvedPath = join(projectPath, "Package.resolved");
  if (existsSync(resolvedPath)) {
    try {
      const resolved = JSON.parse(readFileSync(resolvedPath, "utf-8"));
      const pins = resolved.pins || resolved.object?.pins || [];
      pinned = ` ${pins.length} package(s) are pinned in Package.resolved; none was compared with a newer version.`;
    } catch {
      pinned = " Package.resolved could not be read.";
    }
  }
  throw new OutdatedCheckUnsupportedError(
    `Swift: the outdated check is not implemented (Swift Package Manager has no command for it).${pinned}`
  );
}

function getOutdatedGradle(projectPath: string): Record<string, OutdatedPackage> {
  // Requires gradle-versions-plugin (com.github.ben-manes.versions)
  const gradlew = join(projectPath, "gradlew");
  if (!existsSync(gradlew) && !cmdExists("gradle")) return {};

  try {
    const cmd = existsSync(gradlew)
      ? "./gradlew dependencyUpdates -Drevision=release --output-formatter json"
      : "gradle dependencyUpdates -Drevision=release --output-formatter json";

    const raw = run(cmd, projectPath);

    // Look for the JSON report file
    const reportPath = join(projectPath, "build", "dependencyUpdates", "report.json");
    if (!existsSync(reportPath)) return {};

    const report = JSON.parse(readFileSync(reportPath, "utf-8"));
    const result: Record<string, OutdatedPackage> = {};

    for (const dep of report.outdated?.dependencies || []) {
      const name = dep.group ? `${dep.group}:${dep.name}` : dep.name;
      result[name] = {
        current: dep.version || "?",
        wanted: dep.available?.release || dep.available?.milestone || dep.version,
        latest: dep.available?.release || dep.available?.milestone || dep.version,
      };
    }
    return result;
  } catch { return {}; }
}

// ─── Ecosystem Grouping ────────────────────────────────────────────────

export function groupByEcosystem(
  outdated: Record<string, OutdatedPackage>
): Record<string, [string, OutdatedPackage][]> {
  const groups: Record<string, [string, OutdatedPackage][]> = {};

  for (const [name, info] of Object.entries(outdated)) {
    let matched = false;
    for (const [ecosystem, pattern] of Object.entries(ECOSYSTEM_GROUPS)) {
      if (pattern.test(name)) {
        if (!groups[ecosystem]) groups[ecosystem] = [];
        groups[ecosystem].push([name, info]);
        matched = true;
        break;
      }
    }
    if (!matched) {
      if (!groups["other"]) groups["other"] = [];
      groups["other"].push([name, info]);
    }
  }

  return groups;
}

export function isMajorUpdate(current: string, latest: string): boolean {
  const [curMajor, curMinor] = current.replace(/^[^0-9]*/, "").split(".");
  const [latMajor, latMinor] = latest.replace(/^[^0-9]*/, "").split(".");
  if (curMajor === "" || latMajor === "") return false;
  // Semver: below 1.0.0 the minor number is the breaking one (0.12 -> 0.13 is a major update).
  if (curMajor === "0" && latMajor === "0") return curMinor !== latMinor;
  return curMajor !== latMajor;
}

export function getFrameworkVersion(info: ProjectInfo): string | null {
  const allDeps = { ...info.dependencies, ...info.devDependencies };
  switch (info.framework) {
    case "SvelteKit": return allDeps["@sveltejs/kit"] || allDeps["svelte"] || null;
    case "Svelte": return allDeps["svelte"] || null;
    case "Next.js": return allDeps["next"] || null;
    case "React": return allDeps["react"] || null;
    case "Nuxt": return allDeps["nuxt"] || null;
    case "Vue": return allDeps["vue"] || null;
    case "Astro": return allDeps["astro"] || null;
    case "SolidStart": return allDeps["solid-start"] || allDeps["solid-js"] || null;
    case "Solid.js": return allDeps["solid-js"] || null;
    default: return null;
  }
}

// ─── Security Audit ────────────────────────────────────────────────────

export interface SecurityCount {
  /** Critical, high and moderate advisories. `null` when the project could not be audited. */
  issues: number | null;
  /** Why no audit ran, when `issues` is null. */
  notAudited: string | null;
}

/** Counts through the same audit as `depsonar_audit`: a missing tool or a failed command is "not audited", never 0. */
export function getSecurityIssues(projectPath: string, info: ProjectInfo): SecurityCount {
  const audit = auditProject(projectPath, info.name, info.language);
  if (audit.error) return { issues: null, notAudited: audit.error };
  return { issues: audit.critical + audit.high + audit.moderate, notAudited: null };
}

// ─── Health Score ──────────────────────────────────────────────────────

export function computeHealthReport(info: ProjectInfo): HealthReport {
  const outdated = getOutdated(info.path, info);
  const outdatedCount = Object.keys(outdated).length;
  const majorUpdates = Object.entries(outdated).filter(([, pkg]) =>
    isMajorUpdate(pkg.current, pkg.latest)
  ).length;

  const lockfiles = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lockb",
    "Cargo.lock", "go.sum", "composer.lock", "Gemfile.lock", "pubspec.lock", "Pipfile.lock",
    "Package.resolved", "gradle.lockfile"];
  const lockfileExists = lockfiles.some((lf) => existsSync(join(info.path, lf)));

  let score = 100;
  score -= Math.min(outdatedCount * 3, 40);
  score -= majorUpdates * 10;
  if (!lockfileExists) score -= 15;

  const security = getSecurityIssues(info.path, info);
  const securityIssues = security.issues;
  score -= Math.min((securityIssues ?? 0) * 5, 30);
  score = Math.max(0, Math.min(100, score));

  const recommendations: string[] = [];
  if (!lockfileExists) recommendations.push(`Missing lockfile. Run install to generate one.`);
  if (majorUpdates > 0) recommendations.push(`${majorUpdates} major update(s). Review changelogs before updating.`);
  if (securityIssues === null) recommendations.push(`Security not audited: ${security.notAudited} The score does not count vulnerabilities.`);
  else if (securityIssues > 0) recommendations.push(`${securityIssues} security issue(s). Run audit fix.`);
  if (outdatedCount > 10) recommendations.push("Many outdated packages. Start with minor/patch updates.");
  if (score === 100) {
    recommendations.push(securityIssues === null ? "Dependencies are up to date." : "All good! Dependencies are up to date.");
  }

  return {
    project: info.name,
    language: info.language,
    framework: info.framework,
    frameworkVersion: getFrameworkVersion(info),
    nodeVersion: info.nodeVersion ?? null,
    packageManager: info.packageManager,
    lockfileExists,
    outdatedCount,
    majorUpdates,
    securityIssues,
    securityNotAudited: security.notAudited,
    score,
    recommendations,
  };
}

// ─── Update Commands ───────────────────────────────────────────────────

interface PackageGrammar {
  /** What a valid name looks like, quoted in the refusal message. */
  example: string;
  name: RegExp;
  /** Separator between name and version when the update command of this ecosystem accepts one. */
  versionSeparator?: string;
}

// A version, a tag or a pseudo-version: starts with a letter or a digit, so it is never read as an option.
const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

// Every grammar starts with a letter, a digit, "@" or "_": a package argument can never be an option ("-x").
const PACKAGE_GRAMMARS: Record<Language, PackageGrammar | null> = {
  // npm's own rule (validate-npm-package-name), plus the capitals of legacy names, minus a leading "-" or ".".
  node: { example: "svelte, @sveltejs/kit, vite@6.4.1", name: /^(@[A-Za-z0-9~][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~][A-Za-z0-9._~-]*$/, versionSeparator: "@" },
  python: { example: "requests, django==5.2.1", name: /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/, versionSeparator: "==" },
  rust: { example: "serde, tokio@1.40.0", name: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, versionSeparator: "@" },
  go: { example: "golang.org/x/text, github.com/gin-gonic/gin@v1.10.0", name: /^[A-Za-z0-9][A-Za-z0-9._~-]*(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/, versionSeparator: "@" },
  php: { example: "symfony/console", name: /^[a-z0-9]([_.-]?[a-z0-9]+)*\/[a-z0-9](([_.]|-{1,2})?[a-z0-9]+)*$/ },
  ruby: { example: "rails", name: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ },
  dart: { example: "http, flutter_riverpod", name: /^[a-z_][a-z0-9_]*$/ },
  swift: { example: "swift-argument-parser", name: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ },
  kotlin: null,
};

/**
 * Splits the `packages` argument and checks every entry against the grammar of the ecosystem.
 * Anything else is refused before a single command runs: these strings become process arguments.
 */
export function parsePackageSpecs(packages: string | undefined, language: Language): string[] {
  const specs = (packages ?? "").split(/\s+/).filter(Boolean);
  if (specs.length === 0) return [];

  const langName = LANGUAGE_MARKERS[language]?.name ?? language;
  const grammar = PACKAGE_GRAMMARS[language];
  if (!grammar) {
    throw new Error(`Updating chosen packages is not supported for ${langName} projects. Leave \`packages\` empty.`);
  }

  for (const spec of specs) {
    const separator = grammar.versionSeparator;
    const cut = separator ? spec.indexOf(separator, 1) : -1;
    const name = cut === -1 ? spec : spec.slice(0, cut);
    const version = cut === -1 || !separator ? null : spec.slice(cut + separator.length);
    if (!grammar.name.test(name) || (version !== null && !SAFE_VERSION.test(version))) {
      throw new Error(
        `Refused package ${JSON.stringify(spec)}: not a valid ${langName} package name` +
        (separator ? ` (optionally followed by ${separator}version)` : "") +
        `. Expected for example: ${grammar.example}. Nothing was run.`
      );
    }
  }
  return specs;
}

/** True when `name` (and `version`, if given) can be handed to the registry tools of this ecosystem as arguments. */
export function isPackageName(name: string, language: Language, version?: string): boolean {
  const grammar = PACKAGE_GRAMMARS[language];
  return Boolean(grammar?.name.test(name)) && (version === undefined || SAFE_VERSION.test(version));
}

function splitConstant(command: string): CommandStep {
  const [file, ...args] = command.split(" ");
  return { file, args };
}

export interface UpdatePlan {
  steps: CommandStep[];
  /** The same steps as one line, for reports. */
  display: string;
}

/**
 * The commands an update runs, as argument lists for runSteps (no shell).
 * Throws when `packages` holds anything that is not a package name of the project's ecosystem.
 */
export function buildUpdatePlan(info: ProjectInfo, packages: string | undefined, level: string): UpdatePlan {
  const specs = parsePackageSpecs(packages, info.language);
  const steps = buildUpdateSteps(info, specs, level);
  return { steps, display: formatSteps(steps) };
}

function buildUpdateSteps(info: ProjectInfo, specs: string[], level: string): CommandStep[] {
  const marker = LANGUAGE_MARKERS[info.language];
  if (!marker) return [{ file: info.packageManager, args: ["update"] }];
  const latest = level === "latest";

  if (info.language === "node") {
    const pm = info.packageManager;
    if (pm === "pnpm") return [{ file: "pnpm", args: ["update", ...specs, ...(latest ? ["--latest"] : [])] }];
    if (pm === "yarn") return [{ file: "yarn", args: ["upgrade", ...specs, ...(latest ? ["--latest"] : [])] }];

    const versioned = specs.find((spec) => spec.indexOf("@", 1) !== -1);
    if (versioned) {
      throw new Error(
        `Refused package ${JSON.stringify(versioned)}: with ${pm}, \`packages\` takes names only, not name@version. Nothing was run.`
      );
    }
    if (pm === "bun") return [{ file: "bun", args: ["update", ...specs] }];
    // npm: npm update only bumps within semver range, useless for real updates
    // Use npx npm-check-updates to actually bump package.json then npm install
    return [
      { file: "npx", args: ["-y", "npm-check-updates", "-u", ...(latest ? [] : ["--target", "minor"]), ...specs] },
      { file: "npm", args: ["install"] },
    ];
  }

  if (info.language === "python") {
    return [{ file: "pip", args: ["install", "--upgrade", ...(specs.length > 0 ? specs : ["-r", "requirements.txt"])] }];
  }

  const base = splitConstant(latest ? marker.updateLatestCmd : marker.updateCmd);
  if (specs.length === 0) return [base];

  switch (info.language) {
    case "rust": return [{ file: "cargo", args: ["update", ...specs.flatMap((spec) => ["-p", spec])] }];
    case "go": return [{ file: "go", args: ["get", "-u", ...specs] }];
    case "php": return [{ file: "composer", args: ["update", ...specs, ...(latest ? ["--with-all-dependencies"] : [])] }];
    default: return [{ file: base.file, args: [...base.args, ...specs] }];
  }
}

// ─── Cache ─────────────────────────────────────────────────────────────

function getCachePath(): string {
  return join(homedir(), CACHE_FILENAME);
}

export function readCache(): CacheFile | null {
  const path = getCachePath();
  if (!existsSync(path)) return null;

  try {
    const stat = statSync(path);
    const age = Date.now() - stat.mtimeMs;
    if (age > CACHE_MAX_AGE_MS) return null; // expired

    return JSON.parse(readFileSync(path, "utf-8"));
  } catch { return null; }
}

export function writeCache(entries: CacheEntry[]): void {
  const cache: CacheFile = {
    version: SERVER_VERSION,
    updatedAt: new Date().toISOString(),
    projects: entries,
  };
  writeFileSync(getCachePath(), JSON.stringify(cache, null, 2) + "\n", "utf-8");
}

export function getCacheStatus(): { exists: boolean; age: string; projectCount: number; alerts: number } {
  const cache = readCache();
  if (!cache) return { exists: false, age: "none", projectCount: 0, alerts: 0 };

  const ageMs = Date.now() - new Date(cache.updatedAt).getTime();
  const hours = Math.floor(ageMs / 3600000);
  const minutes = Math.floor((ageMs % 3600000) / 60000);
  const age = hours > 0 ? `${hours}h ${minutes}m ago` : `${minutes}m ago`;

  const alerts = cache.projects.filter((p) => p.outdatedCount > 0).length;

  return { exists: true, age, projectCount: cache.projects.length, alerts };
}

// ─── Config ────────────────────────────────────────────────────────────

export function loadConfig(): { projectsDir: string; ignoredPackages: string[]; autoUpdate: string[] } {
  const configPaths = [
    join(homedir(), ".depsonarrc.json"),
    join(homedir(), ".config", "depsonar", "config.json"),
  ];

  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const raw = JSON.parse(readFileSync(configPath, "utf-8"));
        return {
          projectsDir: raw.projectsDir ? resolve(raw.projectsDir) : getProjectsDir(),
          ignoredPackages: raw.ignoredPackages || [],
          // Names of the projects the dashboard, --daemon and the background checker update on their own.
          autoUpdate: Array.isArray(raw.autoUpdate) ? raw.autoUpdate.filter((name: unknown) => typeof name === "string") : [],
        };
      } catch { /* ignore */ }
    }
  }
  return { projectsDir: getProjectsDir(), ignoredPackages: [], autoUpdate: [] };
}

export function saveConfig(config: Record<string, unknown>): string {
  const configPath = join(homedir(), ".depsonarrc.json");
  const existing = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf-8"))
    : {};
  const merged = { ...existing, ...config };
  writeFileSync(configPath, JSON.stringify(merged, null, 2) + "\n", "utf-8");
  return configPath;
}
