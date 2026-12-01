import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";

// ─── License Compliance Checker ────────────────────────────────────────

export interface LicenseInfo {
  package: string;
  version: string;
  license: string;
  status: "ok" | "warning" | "incompatible" | "unknown";
  note: string;
}

export interface LicenseResult {
  project: string;
  packages: LicenseInfo[];
  totalScanned: number;
  issues: number;
  /** Why no dependency could be read. Null when at least one was: only then does "no issue" mean something. */
  unreadReason: string | null;
}

// Licenses safe for commercial/SaaS use
const PERMISSIVE_LICENSES = new Set([
  "MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0",
  "Unlicense", "0BSD", "CC0-1.0", "BlueOak-1.0.0",
  "Python-2.0", "PSF-2.0", "Zlib",
]);

// Licenses that require attribution but are OK for SaaS
const ATTRIBUTION_REQUIRED = new Set([
  "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause",
]);

// Copyleft licenses - problematic for proprietary/SaaS code
const COPYLEFT_LICENSES = new Set([
  "GPL-2.0", "GPL-2.0-only", "GPL-2.0-or-later",
  "GPL-3.0", "GPL-3.0-only", "GPL-3.0-or-later",
  "AGPL-3.0", "AGPL-3.0-only", "AGPL-3.0-or-later",
  "LGPL-2.1", "LGPL-2.1-only", "LGPL-2.1-or-later",
  "LGPL-3.0", "LGPL-3.0-only", "LGPL-3.0-or-later",
  "EUPL-1.1", "EUPL-1.2",
  "MPL-2.0", // Weak copyleft, but flag for review
  "CC-BY-SA-4.0", "CC-BY-NC-4.0", "CC-BY-NC-SA-4.0",
]);

// Licenses that are explicitly non-commercial
const NON_COMMERCIAL = new Set([
  "CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "CC-BY-NC-ND-4.0",
]);

function classifyLicense(license: string): LicenseInfo["status"] {
  if (!license || license === "UNKNOWN") return "unknown";

  // Handle compound licenses (MIT OR Apache-2.0)
  if (license.includes(" OR ")) {
    const parts = license.split(" OR ").map(l => l.trim().replace(/[()]/g, ""));
    // If any option is permissive, it's OK
    if (parts.some(p => PERMISSIVE_LICENSES.has(p))) return "ok";
  }

  const normalized = license.replace(/[()]/g, "").trim();
  if (PERMISSIVE_LICENSES.has(normalized)) return "ok";
  if (NON_COMMERCIAL.has(normalized)) return "incompatible";
  if (COPYLEFT_LICENSES.has(normalized)) return "warning";
  return "unknown";
}

function getLicenseNote(license: string, status: LicenseInfo["status"]): string {
  if (status === "ok") return "Permissive, safe for commercial use";
  if (status === "incompatible") return "Non-commercial license, cannot use in SaaS";
  if (status === "warning") {
    if (license.includes("AGPL")) return "AGPL: Network copyleft, requires source disclosure for SaaS";
    if (license.includes("GPL")) return "GPL: Copyleft, may require source disclosure";
    if (license.includes("LGPL")) return "LGPL: Weak copyleft, OK for linking but review usage";
    if (license.includes("MPL")) return "MPL: File-level copyleft, review modified files";
    return "Copyleft license, review for your use case";
  }
  return "Unknown license, review manually";
}

export function checkProjectLicenses(projectPath: string, projectName: string): LicenseResult {
  const unread = (unreadReason: string): LicenseResult =>
    ({ project: projectName, packages: [], totalScanned: 0, issues: 0, unreadReason });

  if (!existsSync(join(projectPath, "package.json"))) {
    return unread("not an npm project (no package.json): the license check only reads installed npm packages.");
  }
  const nmDir = join(projectPath, "node_modules");
  if (!existsSync(nmDir)) {
    return unread("no node_modules folder: install the dependencies first, the check reads the installed packages.");
  }

  const packages: LicenseInfo[] = [];
  let totalScanned = 0;
  const record = (pkgDir: string, name: string): void => {
    const info = readPackageLicense(pkgDir, name);
    if (!info) return;
    totalScanned++;
    if (info.status !== "ok") packages.push(info);
  };

  // No test on the entry type: pnpm and workspaces install packages as symbolic links, which
  // are not "directories" for readdir. An entry is a package when it holds a package.json.
  let entries: string[];
  try {
    entries = readdirSync(nmDir);
  } catch (err) {
    return unread(`node_modules could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;

    // Handle scoped packages (@scope/package)
    if (entry.startsWith("@")) {
      let scopedEntries: string[];
      try {
        scopedEntries = readdirSync(join(nmDir, entry));
      } catch {
        continue; // a file named @something, not a scope folder
      }
      for (const scopedEntry of scopedEntries) {
        record(join(nmDir, entry, scopedEntry), `${entry}/${scopedEntry}`);
      }
      continue;
    }

    record(join(nmDir, entry), entry);
  }

  return {
    project: projectName,
    packages,
    totalScanned,
    issues: packages.filter(p => p.status === "incompatible" || p.status === "warning").length,
    unreadReason: totalScanned === 0 ? "node_modules holds no package with a readable package.json." : null,
  };
}

function readPackageLicense(pkgDir: string, name: string): LicenseInfo | null {
  const pkgPath = join(pkgDir, "package.json");
  if (!existsSync(pkgPath)) return null;

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    const license = typeof pkg.license === "string" ? pkg.license
      : typeof pkg.license === "object" && pkg.license?.type ? pkg.license.type
      : Array.isArray(pkg.licenses) ? pkg.licenses.map((l: any) => l.type || l).join(" OR ")
      : "UNKNOWN";

    const status = classifyLicense(license);
    return {
      package: name,
      version: pkg.version || "?",
      license,
      status,
      note: getLicenseNote(license, status),
    };
  } catch { return null; }
}

export function checkAllProjectLicenses(
  projects: Array<{ name: string; path: string }>
): LicenseResult[] {
  // Every project comes back, clean and unread ones included: the report says how many were read.
  return projects.map(p => checkProjectLicenses(p.path, p.name));
}
