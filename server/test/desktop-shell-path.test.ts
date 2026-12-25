/*
 * GUI-launched desktop apps on macOS (Dock / Finder / Spotlight) and packaged
 * Linux desktop entries inherit a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin),
 * so claude, gh and docker installed via Homebrew or ~/.local/bin report as
 * missing in Settings > Requirements until the login-shell PATH is merged in
 * before spawning the sidecar (#698).
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const shellPath = require(resolve(import.meta.dir, "..", "..", "electron", "shell-path.js"));
const MAIN = readFileSync(resolve(import.meta.dir, "..", "..", "electron", "main.js"), "utf8");

describe("login-shell PATH resolution (#698)", () => {
  it("resolves on darwin and packaged linux, and leaves win32 and dev linux alone", () => {
    expect(shellPath.shouldResolveShellPath({ platform: "darwin", packaged: true })).toBe(true);
    expect(shellPath.shouldResolveShellPath({ platform: "darwin", packaged: false })).toBe(true);
    expect(shellPath.shouldResolveShellPath({ platform: "linux", packaged: true })).toBe(true);
    expect(shellPath.shouldResolveShellPath({ platform: "linux", packaged: false })).toBe(false);
    expect(shellPath.shouldResolveShellPath({ platform: "win32", packaged: true })).toBe(false);
  });

  it("extracts PATH between markers even when shell startup prints noisy banners", () => {
    const noisy = [
      "Welcome to zsh!",
      "Last login: Fri Dec 25 09:00:00 on ttys000",
      `${shellPath.SHELL_PATH_MARKER}/Users/dev/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin${shellPath.SHELL_PATH_MARKER}`,
      "goodbye",
    ].join("\n");
    expect(shellPath.extractMarkedPath(noisy)).toBe(
      "/Users/dev/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    );
    expect(shellPath.extractMarkedPath("no markers here")).toBeNull();
    expect(shellPath.extractMarkedPath(`${shellPath.SHELL_PATH_MARKER}${shellPath.SHELL_PATH_MARKER}`)).toBeNull();
    expect(shellPath.extractMarkedPath(`${shellPath.SHELL_PATH_MARKER}/a\n/b${shellPath.SHELL_PATH_MARKER}`)).toBeNull();
  });

  it("picks the right shell probe command for zsh, bash, fish, and missing SHELL", () => {
    const zsh = shellPath.shellProbeCommand({ platform: "darwin", shell: "/bin/zsh" });
    expect(zsh.file).toBe("/bin/zsh");
    expect(zsh.args[0]).toBe("-ilc");
    expect(zsh.args[1]).toContain('"$PATH"');

    const fish = shellPath.shellProbeCommand({ platform: "darwin", shell: "/opt/homebrew/bin/fish" });
    expect(fish.file).toBe("/opt/homebrew/bin/fish");
    expect(fish.args[1]).toContain("string join : $PATH");

    const fallbackMac = shellPath.shellProbeCommand({ platform: "darwin", shell: "" });
    expect(fallbackMac.file).toBe("/bin/zsh");

    const fallbackLinux = shellPath.shellProbeCommand({ platform: "linux", shell: "relative-shell" });
    expect(fallbackLinux.file).toBe("/bin/sh");
  });

  it("merges login-shell PATH ahead of launchd PATH and deduplicates entries", async () => {
    let seenCmd = "";
    const resolved = await shellPath.resolveLoginShellPath({
      platform: "darwin",
      packaged: true,
      currentPath: "/usr/bin:/bin:/usr/sbin:/sbin",
      shell: "/bin/zsh",
      home: "/Users/alice",
      probe: async (file: string, args: string[]) => {
        seenCmd = `${file} ${args[0]}`;
        return `${shellPath.SHELL_PATH_MARKER}/Users/alice/.local/bin:/opt/homebrew/bin:/usr/bin:/bin${shellPath.SHELL_PATH_MARKER}`;
      },
    });

    expect(seenCmd).toBe("/bin/zsh -ilc");
    const parts = resolved.split(":");
    expect(parts.slice(0, 4)).toEqual([
      "/Users/alice/.local/bin",
      "/opt/homebrew/bin",
      "/usr/bin",
      "/bin",
    ]);
    expect(parts).toContain("/usr/local/bin");
    expect(parts).toContain("/usr/sbin");
    expect(parts).toContain("/sbin");
    expect(new Set(parts).size).toBe(parts.length);
  });

  it("falls back to current PATH plus Homebrew and ~/.local/bin when the shell probe fails or times out", async () => {
    const resolved = await shellPath.resolveLoginShellPath({
      platform: "darwin",
      packaged: true,
      currentPath: "/usr/bin:/bin:/usr/sbin:/sbin",
      shell: "/bin/zsh",
      home: "/Users/alice",
      probe: async () => {
        throw new Error("ETIMEDOUT");
      },
    });

    const parts = resolved.split(":");
    expect(parts).toContain("/usr/bin");
    expect(parts).toContain("/Users/alice/.local/bin");
    expect(parts).toContain("/opt/homebrew/bin");
    expect(parts).toContain("/opt/homebrew/sbin");
    expect(parts).toContain("/usr/local/bin");
    expect(new Set(parts).size).toBe(parts.length);
  });

  it("merges login-shell PATH on packaged Linux and skips dev Linux", async () => {
    const packagedLinux = await shellPath.resolveLoginShellPath({
      platform: "linux",
      packaged: true,
      currentPath: "/usr/bin:/bin",
      shell: "/bin/bash",
      home: "/home/bob",
      probe: async () => `${shellPath.SHELL_PATH_MARKER}/home/bob/.cargo/bin:/usr/bin:/bin${shellPath.SHELL_PATH_MARKER}`,
    });
    const parts = packagedLinux.split(":");
    expect(parts[0]).toBe("/home/bob/.cargo/bin");
    expect(parts).toContain("/home/bob/.local/bin");
    expect(parts).toContain("/usr/local/bin");

    const devLinux = await shellPath.resolveLoginShellPath({
      platform: "linux",
      packaged: false,
      currentPath: "/custom/dev/path",
      probe: async () => {
        throw new Error("should not probe in dev Linux");
      },
    });
    expect(devLinux).toBe("/custom/dev/path");
  });

  it("is wired into electron/main.js before spawning the sidecar", () => {
    expect(MAIN).toContain('require("./shell-path.js")');
    const ensureOpen = MAIN.indexOf("async function ensureServer(");
    const ensureBody = MAIN.slice(ensureOpen, MAIN.indexOf("\n}\n", ensureOpen));
    const awaitShellIdx = ensureBody.indexOf("await ensureShellPath()");
    const sidecarEnvIdx = ensureBody.indexOf("sidecarEnv(port)");
    expect(awaitShellIdx).toBeGreaterThan(-1);
    expect(sidecarEnvIdx).toBeGreaterThan(awaitShellIdx);
  });
});
