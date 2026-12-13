import type { SecretScanCapability, SecretScanFinding } from "../../../../shared/types.ts";
import { absentNotice } from "../../lib/secretScan.ts";

export function SecretScanNotice({ cap }: { cap?: SecretScanCapability }) {
  const notice = absentNotice(cap);
  if (!notice) return null;
  return (
    <div className="text-[12px]" style={{ color: "var(--warning)" }} role="status">
      <div>{notice}</div>
      {cap?.install && <code className="mr-2">{cap.install}</code>}
      <a className="underline" href={cap?.installUrl ?? "https://github.com/gitleaks/gitleaks#installing"}
        target="_blank" rel="noopener noreferrer">Installation instructions</a>
    </div>
  );
}

export function SecretFindingList({ findings }: { findings: SecretScanFinding[] }) {
  return (
    <ul className="agx-scroll max-h-[220px] overflow-y-auto space-y-2 text-[12px] break-words">
      {findings.map(({ file, line, rule, description }, i) => (
        <li key={i}><code>{file}:{line}</code> {description || rule}</li>
      ))}
    </ul>
  );
}
