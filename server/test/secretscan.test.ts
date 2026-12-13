import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __resetSecretScanForTest, fleetTargets, scanStaged, secretScanCapability } from "../src/secretscan.ts";

const source = await Bun.file(new URL("../src/secretscan.ts", import.meta.url)).text();
let root: string;
let originalPath: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agx-secrets-"));
  originalPath = process.env.PATH;
  __resetSecretScanForTest();
});
afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  __resetSecretScanForTest();
  rmSync(root, { recursive: true, force: true });
});

function fake(script: string) {
  writeFileSync(join(root, "gitleaks"), "#!/bin/sh\n" + script + "\n", { mode: 0o755 });
  process.env.PATH = root;
}

it("reports a missing installation even when there are no fleet targets", async () => {
  process.env.PATH = root;
  expect(secretScanCapability()).toMatchObject({ tool: "gitleaks", present: false });
  const report = await scanStaged(root, ["a.txt"]);
  expect(report.status).toBe("absent");
  expect(report.findings).toEqual([]);
  expect(report.install).toBeTruthy();
  expect((await scanStaged(root, [])).status).toBe("absent");
});

it("scans the index in the checkout and returns only requested finding metadata", async () => {
  const row = { File: "src/a.txt", StartLine: 7, RuleID: "sample", Description: "Example key", Secret: "private", Match: "key=private" };
  fake(`printf '%s\\n' "$@" > args
[ -z "$AGENTGLASS_TOKEN$HTTPS_PROXY$HTTP_PROXY$NODE_ENV" ] || exit 2
printf '%s\\n' '${JSON.stringify([row, { ...row, File: "other.txt" }])}'`);
  expect(secretScanCapability().present).toBe(true);
  const report = await scanStaged(root, ["src/a.txt"]);
  expect(readFileSync(join(root, "args"), "utf8").trim().split("\n")).toEqual([
    "git", "--staged", "--report-format", "json", "--report-path", "-", "--no-banner",
    "--redact", "--log-level", "error", "--exit-code", "0",
  ]);
  expect(report).toEqual({
    status: "ok", findings: [{ file: "src/a.txt", line: 7, rule: "sample", description: "Example key" }],
  });
});

for (const script of ["echo '[]'; exit 1", "echo invalid", "echo '{}'", "echo '[{}]'"]) {
  it(`does not clear a failed or malformed report (${script})`, async () => {
    fake(script);
    expect(await scanStaged(root, ["a.txt"])).toEqual({ status: "error", findings: [] });
  });
}

it("intersects the selection with recorded edits inside this checkout", () => {
  expect(fleetTargets("/work/app", ["a.txt", "src/b.txt", "../app2/c.txt", "c.txt"], [
    "/work/app/src/b.txt", "/work/app/src/b.txt", "/work/app/d.txt", "/work/app2/c.txt", "/work/app/../c.txt",
  ])).toEqual(["src/b.txt"]);
});

it.skipIf(!Bun.which("gitleaks"))("reports the staged line even after the working copy changes", async () => {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, env: { PATH: originalPath, HOME: root, GIT_CONFIG_NOSYSTEM: "1" } });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  };
  git("init", "-q");
  const token = "ghp_" + "aBcDef123456789012345678901234567890";
  writeFileSync(join(root, "a.txt"), "example\nkey=" + token + "\n");
  git("add", "a.txt");
  writeFileSync(join(root, "a.txt"), "example\n");
  const report = await scanStaged(root, ["a.txt"]);
  expect(report.status).toBe("ok");
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]).toMatchObject({ file: "a.txt", line: 2 });
  expect(JSON.stringify(report)).not.toContain(token);
  git("add", "a.txt");
  expect(await scanStaged(root, ["a.txt"])).toEqual({ status: "ok", findings: [] });
});

it("keeps network calls out of the scanner", () => {
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  expect(code).not.toMatch(/\bfetch\s*\(|https?:\/\//);
});
