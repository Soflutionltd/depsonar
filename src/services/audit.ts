import { execSync, spawnSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

// ─── Security Audit Scanner ────────────────────────────────────────────

export interface VulnerabilityInfo {
  package: string;
  /** As the audit tool gives it. "unknown" when the tool gives none: a severity is never made up. */
  severity: "critical" | "high" | "moderate" | "low" | "info" | "unknown";
  title: string;
  url: string;
  fixVersion: string | null;
  currentVersion: string | null;
}

export interface AuditResult {
  project: string;
  language: string;
  vulnerabilities: VulnerabilityInfo[];
  totalVulnerabilities: number;
  critical: number;
  high: number;
  moderate: number;
  low: number;
  auditCommand: string;
  error: string | null;
}

export interface AuditOptions {
  /** Node only: skip devDependencies (`npm audit --omit=dev`, `pnpm audit --prod`). Other languages audit everything. */
  production?: boolean;
}

function cmd(command: string, cwd: string, timeout = 30_000): string | null {
  try {
    return execSync(command, {
      encoding: "utf-8",
      timeout,
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch (e: any) {
    // npm audit exits non-zero when vulns found
    if (e.stdout) return e.stdout.toString().trim();
    if (e.stderr) return e.stderr.toString().trim();
    return null;
  }
}

interface ToolRun {
  /** Exit code, null when the tool could not be started or was killed. */
  status: number | null;
  stdout: string;
  stderr: string;
  /** Why the tool did not run to its end (not found, timeout), null otherwise. */
  failure: string | null;
}

/** Runs an audit tool without a shell and keeps exit code, stdout and stderr apart. */
function runTool(file: string, args: string[], cwd: string, timeout = 60_000): ToolRun {
  const run = spawnSync(file, args, {
    cwd, encoding: "utf-8", timeout, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
  });
  const failure = !run.error ? null
    : (run.error as NodeJS.ErrnoException).code === "ETIMEDOUT" ? `timed out after ${timeout / 1000}s`
    : run.error.message;
  return { status: run.status, stdout: (run.stdout ?? "").trim(), stderr: (run.stderr ?? "").trim(), failure };
}

/** "tool failed (exit code 2): first line of stderr", for an audit that produced nothing usable. */
function describeFailure(tool: string, run: ToolRun): string {
  const reason = run.failure ?? `exit code ${run.status}`;
  const detail = run.stderr.split("\n").find((line) => line.trim()) ?? "no output";
  return `${tool} did not produce a result (${reason}): ${detail.trim().slice(0, 300)}. The project was NOT audited.`;
}

const KNOWN_SEVERITIES = ["critical", "high", "moderate", "low", "info"] as const;

/** The severity a tool reports, in our vocabulary ("medium" is "moderate"); "unknown" for anything else. */
function readSeverity(value: unknown): VulnerabilityInfo["severity"] {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  if (text === "medium") return "moderate";
  return (KNOWN_SEVERITIES as readonly string[]).includes(text) ? (text as VulnerabilityInfo["severity"]) : "unknown";
}

function resultFrom(project: string, language: string, auditCommand: string, vulns: VulnerabilityInfo[], error: string | null = null): AuditResult {
  const count = (severity: VulnerabilityInfo["severity"]) => vulns.filter((v) => v.severity === severity).length;
  return {
    project, language, vulnerabilities: vulns, totalVulnerabilities: vulns.length,
    critical: count("critical"), high: count("high"), moderate: count("moderate"), low: count("low"),
    auditCommand, error,
  };
}

function cmdExists(name: string): boolean {
  try {
    execSync(`which ${name}`, { stdio: "pipe" });
    return true;
  } catch { return false; }
}

// ─── NPM / PNPM Audit ─────────────────────────────────────────────────

function auditNode(projectPath: string, projectName: string, options: AuditOptions): AuditResult {
  // Detect PM
  const pm = existsSync(join(projectPath, "pnpm-lock.yaml")) ? "pnpm"
    : existsSync(join(projectPath, "yarn.lock")) ? "yarn"
    : existsSync(join(projectPath, "bun.lockb")) || existsSync(join(projectPath, "bun.lock")) ? "bun"
    : "npm";

  const auditCmd = pm === "pnpm" ? `pnpm audit${options.production ? " --prod" : ""} --json`
    : pm === "yarn" ? "yarn audit --json"
    : `npm audit${options.production ? " --omit=dev" : ""} --json`;

  if (pm === "yarn" || pm === "bun") {
    return emptyResult(projectName, "node", auditCmd, `Audit output of ${pm} is not supported yet: run it by hand.`);
  }

  const raw = cmd(auditCmd, projectPath, 60_000);
  if (!raw) return emptyResult(projectName, "node", auditCmd, "Audit command failed or timed out.");
  return parseNodeAudit(raw, projectName, auditCmd);
}

/**
 * Reads `npm audit --json` (v7+: `vulnerabilities`, one entry per package) and
 * `pnpm audit --json` (`advisories`, one entry per advisory, no `total`).
 * Counts come from `metadata.vulnerabilities`, as each tool reports them.
 */
export function parseNodeAudit(raw: string, projectName: string, auditCmd: string): AuditResult {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyResult(projectName, "node", auditCmd, `Failed to parse audit output: ${raw.slice(0, 200)}`);
  }

  if (data.error) {
    const message = typeof data.error === "object" ? data.error.summary || data.error.code : String(data.error);
    return emptyResult(projectName, "node", auditCmd, `Audit failed: ${message}`);
  }
  const meta = data.metadata?.vulnerabilities;
  if (!meta || (!data.vulnerabilities && !data.advisories)) {
    return emptyResult(projectName, "node", auditCmd, "Unrecognized audit output (no vulnerabilities, advisories or metadata).");
  }

  const vulns: VulnerabilityInfo[] = [];
  for (const [pkg, info] of Object.entries(data.vulnerabilities ?? {}) as any[]) {
    const via = Array.isArray(info.via) ? info.via : [];
    const advisory = via.find((v: any) => typeof v === "object" && v.title);
    vulns.push({
      package: pkg,
      severity: readSeverity(info.severity),
      title: advisory?.title || `Vulnerability in ${pkg}`,
      url: advisory?.url || "",
      fixVersion: typeof info.fixAvailable === "object" ? info.fixAvailable?.version || null : info.fixAvailable ? "available" : null,
      currentVersion: info.range || null,
    });
  }
  for (const advisory of Object.values(data.advisories ?? {}) as any[]) {
    vulns.push({
      package: advisory.module_name,
      severity: readSeverity(advisory.severity),
      title: advisory.title || `Vulnerability in ${advisory.module_name}`,
      url: advisory.url || "",
      fixVersion: advisory.patched_versions || null,
      currentVersion: advisory.findings?.[0]?.version || null,
    });
  }

  const count = (key: "critical" | "high" | "moderate" | "low" | "info"): number => Number(meta[key] ?? 0);
  return {
    project: projectName,
    language: "node",
    vulnerabilities: vulns,
    totalVulnerabilities: Number(meta.total ?? count("critical") + count("high") + count("moderate") + count("low") + count("info")),
    critical: count("critical"),
    high: count("high"),
    moderate: count("moderate"),
    low: count("low"),
    auditCommand: auditCmd,
    error: null,
  };
}

// ─── Cargo Audit (Rust) ────────────────────────────────────────────────

function auditRust(projectPath: string, projectName: string): AuditResult {
  if (!cmdExists("cargo-audit") && !cmdExists("cargo")) {
    return emptyResult(projectName, "rust", "cargo audit", "cargo-audit not installed. Run: cargo install cargo-audit");
  }

  const raw = cmd("cargo audit --json", projectPath, 60_000);
  if (!raw) return emptyResult(projectName, "rust", "cargo audit --json", "Audit command failed.");

  try {
    const data = JSON.parse(raw);
    const vulns: VulnerabilityInfo[] = (data.vulnerabilities?.list || []).map((v: any) => ({
      package: v.advisory?.package || "unknown",
      severity: mapRustSeverity(v.advisory?.cvss),
      title: v.advisory?.title || "Unknown vulnerability",
      url: v.advisory?.url || "",
      fixVersion: v.versions?.patched?.[0] || null,
      currentVersion: v.package?.version || null,
    }));

    return {
      project: projectName,
      language: "rust",
      vulnerabilities: vulns,
      totalVulnerabilities: vulns.length,
      critical: vulns.filter(v => v.severity === "critical").length,
      high: vulns.filter(v => v.severity === "high").length,
      moderate: vulns.filter(v => v.severity === "moderate").length,
      low: vulns.filter(v => v.severity === "low").length,
      auditCommand: "cargo audit --json",
      error: null,
    };
  } catch {
    return emptyResult(projectName, "rust", "cargo audit --json", "Failed to parse audit output.");
  }
}

// cargo audit gives a CVSS vector ("CVSS:3.1/AV:N/...") or nothing, not a score: only a real
// number is turned into a severity.
function mapRustSeverity(cvss: unknown): VulnerabilityInfo["severity"] {
  if (typeof cvss !== "number" || Number.isNaN(cvss)) return "unknown";
  const score = cvss;
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "moderate";
  return "low";
}

// ─── Pip Audit (Python) ────────────────────────────────────────────────

function auditPython(projectPath: string, projectName: string): AuditResult {
  const auditCmd = "pip-audit --format=json -r requirements.txt";
  // pip itself has no audit command: without pip-audit nothing can be checked.
  if (!cmdExists("pip-audit")) {
    return emptyResult(projectName, "python", auditCmd, "pip-audit is not installed: the project was NOT audited. Install it with: pip install pip-audit");
  }
  if (!existsSync(join(projectPath, "requirements.txt"))) {
    return emptyResult(projectName, "python", auditCmd, "No requirements.txt: the project was NOT audited (pip-audit is only run on requirements.txt).");
  }

  // pip-audit exits 1 both when it finds vulnerabilities (JSON on stdout) and when it fails (nothing on stdout).
  const run = runTool("pip-audit", ["--format=json", "-r", "requirements.txt"], projectPath);
  if (run.failure || !run.stdout) return emptyResult(projectName, "python", auditCmd, describeFailure("pip-audit", run));
  return parsePipAudit(run.stdout, projectName, auditCmd);
}

/** Reads `pip-audit --format=json`. pip-audit gives no severity: every finding is "unknown". */
export function parsePipAudit(raw: string, projectName: string, auditCmd: string): AuditResult {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyResult(projectName, "python", auditCmd, `Failed to parse pip-audit output: ${raw.slice(0, 200)}. The project was NOT audited.`);
  }
  const dependencies = Array.isArray(data) ? data : data?.dependencies;
  if (!Array.isArray(dependencies)) {
    return emptyResult(projectName, "python", auditCmd, "Unrecognized pip-audit output (no dependencies list). The project was NOT audited.");
  }

  const vulns: VulnerabilityInfo[] = dependencies.flatMap((d: any) =>
    (Array.isArray(d.vulns) ? d.vulns : []).map((v: any): VulnerabilityInfo => ({
      package: d.name,
      severity: "unknown",
      title: v.id || "Vulnerability",
      url: v.aliases?.[0] ? `https://nvd.nist.gov/vuln/detail/${v.aliases[0]}` : "",
      fixVersion: v.fix_versions?.[0] || null,
      currentVersion: d.version || null,
    }))
  );
  // A dependency pip-audit could not look up is not a clean one.
  const skipped = dependencies.filter((d: any) => d.skip_reason).map((d: any) => String(d.name));
  const error = skipped.length > 0
    ? `${skipped.length} package(s) skipped by pip-audit, NOT audited: ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? "…" : ""}`
    : null;
  return resultFrom(projectName, "python", auditCmd, vulns, error);
}

// ─── Composer Audit (PHP) ──────────────────────────────────────────────

function auditPhp(projectPath: string, projectName: string): AuditResult {
  const auditCmd = "composer audit --format=json";
  if (!cmdExists("composer")) {
    return emptyResult(projectName, "php", auditCmd, "Composer is not installed: the project was NOT audited.");
  }

  // composer exits non-zero when it finds advisories: the JSON on stdout decides, not the exit code.
  const run = runTool("composer", ["audit", "--format=json"], projectPath);
  if (run.failure || !run.stdout) return emptyResult(projectName, "php", auditCmd, describeFailure("composer audit", run));
  return parseComposerAudit(run.stdout, projectName, auditCmd);
}

/** Reads `composer audit --format=json`. The severity is the advisory's own, "unknown" when it has none. */
export function parseComposerAudit(raw: string, projectName: string, auditCmd: string): AuditResult {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyResult(projectName, "php", auditCmd, `Failed to parse composer audit output: ${raw.slice(0, 200)}. The project was NOT audited.`);
  }
  // No advisory: composer writes "advisories": [] ; otherwise an object keyed by package.
  if (!data || typeof data.advisories !== "object" || data.advisories === null) {
    return emptyResult(projectName, "php", auditCmd, "Unrecognized composer audit output (no advisories field). The project was NOT audited.");
  }

  const vulns: VulnerabilityInfo[] = [];
  for (const [pkg, advisories] of Object.entries(data.advisories) as any[]) {
    for (const adv of (Array.isArray(advisories) ? advisories : Object.values(advisories ?? {})) as any[]) {
      vulns.push({
        package: adv.packageName || pkg,
        severity: readSeverity(adv.severity),
        title: adv.title || adv.advisoryId || "Vulnerability",
        url: adv.link || "",
        fixVersion: null,
        currentVersion: adv.affectedVersions || null,
      });
    }
  }
  return resultFrom(projectName, "php", auditCmd, vulns);
}

// ─── Go Vulncheck ──────────────────────────────────────────────────────

function auditGo(projectPath: string, projectName: string): AuditResult {
  const auditCmd = "govulncheck -json ./...";
  if (!cmdExists("govulncheck")) {
    return emptyResult(projectName, "go", auditCmd, "govulncheck is not installed: the project was NOT audited. Install it with: go install golang.org/x/vuln/cmd/govulncheck@latest");
  }

  // With -json, govulncheck exits 0 whether or not it finds something: any other exit is a failure.
  const run = runTool("govulncheck", ["-json", "./..."], projectPath, 120_000);
  if (run.failure || run.status !== 0 || !run.stdout) {
    return emptyResult(projectName, "go", auditCmd, describeFailure("govulncheck", run));
  }
  return parseGovulncheck(run.stdout, projectName, auditCmd);
}

/** Splits a stream of JSON values written one after the other (govulncheck prints indented objects). */
function parseJsonStream(raw: string): any[] {
  const values: any[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) values.push(JSON.parse(raw.slice(start, i + 1)));
      if (depth < 0) throw new Error("unbalanced braces");
    } else if (depth === 0 && char.trim()) {
      throw new Error(`unexpected text outside a JSON object: ${raw.slice(i, i + 40)}`);
    }
  }
  if (depth !== 0 || inString) throw new Error("output ends in the middle of a JSON object");
  return values;
}

/**
 * Reads `govulncheck -json`: a stream of messages ({"config"}, {"osv"}, {"finding"}...).
 * A vulnerability is reported once per module. govulncheck gives no severity: "unknown".
 */
export function parseGovulncheck(raw: string, projectName: string, auditCmd: string): AuditResult {
  let messages: any[];
  try {
    messages = parseJsonStream(raw);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return emptyResult(projectName, "go", auditCmd, `Failed to parse govulncheck output (${reason}). The project was NOT audited.`);
  }
  if (!messages.some((message) => message?.config)) {
    return emptyResult(projectName, "go", auditCmd, "Unrecognized govulncheck output (no config message). The project was NOT audited.");
  }

  const summaries = new Map<string, string>();
  for (const message of messages) {
    if (message?.osv?.id) summaries.set(message.osv.id, message.osv.summary || "");
  }

  const byModule = new Map<string, VulnerabilityInfo & { called: boolean }>();
  for (const message of messages) {
    const finding = message?.finding;
    if (!finding?.osv) continue;
    const frame = finding.trace?.[0] ?? {};
    const key = `${finding.osv}|${frame.module ?? ""}`;
    const known = byModule.get(key);
    const called = Boolean(frame.function);
    if (known) {
      known.called = known.called || called;
      continue;
    }
    byModule.set(key, {
      package: frame.module || "unknown",
      severity: "unknown",
      title: [finding.osv, summaries.get(finding.osv)].filter(Boolean).join(": "),
      url: `https://pkg.go.dev/vuln/${finding.osv}`,
      fixVersion: finding.fixed_version || null,
      currentVersion: frame.version || null,
      called,
    });
  }

  const vulns = [...byModule.values()].map(({ called, ...vuln }): VulnerabilityInfo => ({
    ...vuln,
    title: called ? `${vuln.title} (the vulnerable code is called)` : `${vuln.title} (govulncheck found no call to the vulnerable code)`,
  }));
  return resultFrom(projectName, "go", auditCmd, vulns);
}

// ─── Helpers & Exports ─────────────────────────────────────────────────

function emptyResult(project: string, language: string, auditCommand: string, error: string | null): AuditResult {
  return {
    project, language, vulnerabilities: [], totalVulnerabilities: 0,
    critical: 0, high: 0, moderate: 0, low: 0, auditCommand, error,
  };
}

export function auditProject(projectPath: string, projectName: string, language: string, options: AuditOptions = {}): AuditResult {
  switch (language) {
    case "node": return auditNode(projectPath, projectName, options);
    case "rust": return auditRust(projectPath, projectName);
    case "python": return auditPython(projectPath, projectName);
    case "php": return auditPhp(projectPath, projectName);
    case "go": return auditGo(projectPath, projectName);
    default: return emptyResult(projectName, language, "N/A", `No audit tool available for ${language}.`);
  }
}

export function auditAllProjects(
  projects: Array<{ name: string; path: string; language: string }>
): AuditResult[] {
  return projects
    .map((p) => auditProject(p.path, p.name, p.language))
    .filter((r) => r.totalVulnerabilities > 0 || r.error);
}
