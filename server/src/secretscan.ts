import { isAbsolute, relative, sep } from "node:path";
import type { SecretScanCapability, SecretScanFinding, SecretScanReport } from "../../shared/types.ts";
import { runChild } from "./broker/brokerRun.ts";
import { withSpawnSlot } from "./spawnpool.ts";

let bin: string | null | undefined;
function gitleaksBin(): string | null {
  if (bin === undefined) bin = Bun.which("gitleaks", { PATH: process.env.PATH ?? "" });
  return bin;
}

export function __resetSecretScanForTest() { bin = undefined; }

const install = process.platform === "win32" ? "winget install Gitleaks.Gitleaks" : "brew install gitleaks";
export function secretScanCapability(): SecretScanCapability {
  return gitleaksBin() ? { tool: "gitleaks", present: true } : { tool: "gitleaks", present: false, install };
}

// Only recorded edits count. A file written by a shell alone has no edit event.
export function fleetTargets(root: string, wanted: string[], changedAbs: string[]): string[] {
  const touched = new Set<string>();
  for (const path of changedAbs) {
    if (!isAbsolute(path)) continue;
    const file = relative(root, path);
    if (file && file !== ".." && !file.startsWith(".." + sep) && !isAbsolute(file)) touched.add(file);
  }
  return wanted.filter((file) => touched.has(file));
}

export async function scanStaged(root: string, paths: string[]): Promise<SecretScanReport> {
  const executable = gitleaksBin();
  if (!executable) return { status: "absent", install, findings: [] };
  if (!paths.length) return { status: "ok", findings: [] };

  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // Even on failure, never pass through stderr or raw report fields like Match.
  const failed: SecretScanReport = { status: "error", findings: [] };
  try {
    const out = await withSpawnSlot(() => runChild([
      executable, "git", "--staged", "--report-format", "json", "--report-path", "-",
      "--no-banner", "--redact", "--log-level", "error", "--exit-code", "0",
    ], { cwd: root, env, timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 }));
    if (out.code !== 0 || out.timedOut || out.truncated || out.error) return failed;
    const rows = JSON.parse(out.stdout);
    if (!Array.isArray(rows)) return failed;
    const wanted = new Set(paths);
    const findings: SecretScanFinding[] = [];
    for (const row of rows) {
      const { File: file, StartLine: line, RuleID: rule, Description: description } = row;
      if (typeof file !== "string" || !Number.isInteger(line) || line < 1 ||
          typeof rule !== "string" || typeof description !== "string") return failed;
      if (wanted.has(file)) findings.push({ file, line, rule, description });
    }
    return { status: "ok", findings };
  } catch {
    return failed;
  }
}
