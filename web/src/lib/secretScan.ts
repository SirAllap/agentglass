import type { SecretScanCapability, SecretScanReport } from "../../../shared/types.ts";

export function absentNotice(cap?: SecretScanCapability): string | null {
  return cap?.present === false ? "Gitleaks is not installed. Staged changes will not be checked for secrets." : null;
}

export function needsSecretAck(report: SecretScanReport): boolean {
  return report.status === "ok" && report.findings.length > 0;
}

export function findingsTitle(n: number): string {
  return `${n} possible secret${n === 1 ? "" : "s"} in staged changes`;
}
