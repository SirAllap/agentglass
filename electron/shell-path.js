// @ts-check
// Resolve the user's login-shell PATH once at startup for GUI-launched builds.
//
// On macOS, an app opened from the Dock, Finder or Spotlight inherits launchd's
// bare default PATH (/usr/bin:/bin:/usr/sbin:/sbin), missing Homebrew
// (/opt/homebrew/bin, /usr/local/bin) and user bins (~/.local/bin) where claude,
// gh and docker live. Packaged Linux builds started from a desktop launcher
// share the same gap. Pure helpers + injectable runner so every branch is
// unit-tested on Linux without spawning a real macOS login shell.

const { execFile } = require("child_process");
const path = require("path");

const SHELL_PATH_MARKER = "__AGENTGLASS_SHELL_PATH__";
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Whether this launch should probe the login shell for PATH.
 * @param {{ platform: string, packaged: boolean }} where
 * @returns {boolean}
 */
function shouldResolveShellPath(where) {
  return where.platform === "darwin" || (where.platform === "linux" && where.packaged);
}

/**
 * Fallback bin directories appended when the login shell cannot answer (or
 * omitted them). Order preserves user-local and Homebrew bins ahead of system
 * defaults.
 * @param {{ platform: string, home?: string }} where
 * @returns {string[]}
 */
function fallbackBinDirs(where) {
  const dirs = [];
  if (where.home) dirs.push(path.posix.join(where.home, ".local", "bin"));
  if (where.platform === "darwin") {
    dirs.push(
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    );
  } else if (where.platform === "linux") {
    dirs.push("/usr/local/bin", "/usr/bin", "/bin");
  }
  return dirs;
}

/**
 * Merge PATH lists preserving first-seen precedence and removing empty or
 * duplicate entries.
 * @param {Array<string | string[] | undefined>} sources
 * @param {string} [delimiter]
 * @returns {string}
 */
function mergePaths(sources, delimiter = ":") {
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const src of sources) {
    if (!src) continue;
    const entries = Array.isArray(src) ? src : src.split(delimiter);
    for (const raw of entries) {
      const entry = raw.trim();
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
  }
  return out.join(delimiter);
}

/**
 * Extract the PATH printed between markers, ignoring any shell greeting, MOTD,
 * or prompt output written before or after our printf.
 * @param {string} stdout
 * @returns {string | null}
 */
function extractMarkedPath(stdout) {
  if (!stdout) return null;
  const start = stdout.indexOf(SHELL_PATH_MARKER);
  if (start < 0) return null;
  const valueStart = start + SHELL_PATH_MARKER.length;
  const end = stdout.indexOf(SHELL_PATH_MARKER, valueStart);
  if (end < 0) return null;
  const extracted = stdout.slice(valueStart, end);
  if (!extracted || extracted.includes("\0") || extracted.includes("\n") || extracted.includes("\r")) {
    return null;
  }
  return extracted;
}

/**
 * Pick the shell binary and argv that prints PATH between markers.
 * @param {{ platform: string, shell?: string }} opts
 * @returns {{ file: string, args: string[] }}
 */
function shellProbeCommand(opts) {
  const raw = (opts.shell || "").trim();
  const file = raw && path.posix.isAbsolute(raw) ? raw : (opts.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const base = path.posix.basename(file);
  const cmd = base === "fish"
    ? `printf '%s%s%s' '${SHELL_PATH_MARKER}' (string join : $PATH) '${SHELL_PATH_MARKER}'`
    : `printf '%s%s%s' '${SHELL_PATH_MARKER}' "$PATH" '${SHELL_PATH_MARKER}'`;
  return { file, args: ["-ilc", cmd] };
}

/**
 * Default async runner executing the shell probe with a strict timeout.
 * @param {string} file
 * @param {string[]} args
 * @param {{ timeoutMs: number, env: NodeJS.ProcessEnv }} opts
 * @returns {Promise<string>}
 */
function runShellProbe(file, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: opts.timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: "SIGKILL",
        env: opts.env,
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(typeof stdout === "string" ? stdout : String(stdout));
      },
    );
  });
}

/**
 * Resolve the user's login-shell PATH and merge it with `currentPath` and
 * platform fallback directories. Never throws; returns `currentPath` unchanged
 * on platforms that do not need shell PATH resolution (Windows, dev Linux).
 *
 * @param {{
 *   platform: string,
 *   packaged: boolean,
 *   currentPath: string | undefined,
 *   shell?: string,
 *   home?: string,
 *   delimiter?: string,
 *   timeoutMs?: number,
 *   env?: NodeJS.ProcessEnv,
 *   probe?: (file: string, args: string[], opts: { timeoutMs: number, env: NodeJS.ProcessEnv }) => Promise<string>,
 * }} opts
 * @returns {Promise<string | undefined>}
 */
async function resolveLoginShellPath(opts) {
  if (!shouldResolveShellPath(opts)) return opts.currentPath;
  const sep = opts.delimiter ?? ":";
  const fallbacks = fallbackBinDirs({ platform: opts.platform, home: opts.home });
  const { file, args } = shellProbeCommand({ platform: opts.platform, shell: opts.shell });
  const runner = opts.probe ?? runShellProbe;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  /** @type {NodeJS.ProcessEnv} */
  const probeEnv = { ...(opts.env ?? process.env), TERM: "dumb" };

  /** @type {string | null} */
  let shellPath = null;
  try {
    const out = await runner(file, args, { timeoutMs, env: probeEnv });
    shellPath = extractMarkedPath(out);
  } catch {
    shellPath = null;
  }

  return mergePaths(
    shellPath ? [shellPath, opts.currentPath, fallbacks] : [opts.currentPath, fallbacks],
    sep,
  );
}

module.exports = {
  SHELL_PATH_MARKER,
  DEFAULT_TIMEOUT_MS,
  shouldResolveShellPath,
  fallbackBinDirs,
  mergePaths,
  extractMarkedPath,
  shellProbeCommand,
  resolveLoginShellPath,
};
