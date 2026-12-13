import { expect, it } from "bun:test";
import { absentNotice, findingsTitle, needsSecretAck } from "../src/lib/secretScan.ts";

it("warns about a missing installation without implying a successful check", () => {
  const text = absentNotice({ tool: "gitleaks", present: false });
  expect(text).toMatch(/not installed/i);
  expect(text).toMatch(/will not be checked/i);
  expect(text).not.toMatch(/clean/i);
  expect(absentNotice({ tool: "gitleaks", present: true })).toBeNull();
  expect(absentNotice()).toBeNull();
});

it("only asks for acknowledgement of findings from a completed scan", () => {
  const findings = [{ file: "a.txt", line: 3, rule: "sample", description: "Example key" }];
  expect(needsSecretAck({ status: "ok", findings })).toBe(true);
  expect(needsSecretAck({ status: "ok", findings: [] })).toBe(false);
  expect(needsSecretAck({ status: "absent", findings })).toBe(false);
  expect(needsSecretAck({ status: "error", findings })).toBe(false);
});

it("counts possible secrets in the dialog title", () => {
  expect(findingsTitle(1)).toBe("1 possible secret in staged changes");
  expect(findingsTitle(2)).toBe("2 possible secrets in staged changes");
});

const panel = await Bun.file(new URL("../src/components/GitPanel.tsx", import.meta.url)).text();
for (const [action, next] of [["doCommit", "api.gitCommitStaged("], ["doAmend", "await ask("], ["openReview", "setReviewing(true)"]]) {
  it(`checks the staged files before ${action} proceeds`, () => {
    const start = panel.indexOf(`const ${action} = async (`);
    expect(start).toBeGreaterThan(-1);
    const body = panel.slice(start, panel.indexOf("\n  };", start));
    const guard = body.indexOf("await commitSecretGuard(");
    expect(guard).toBeGreaterThan(-1);
    expect(body.indexOf(next)).toBeGreaterThan(guard);
  });
}
