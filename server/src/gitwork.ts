// Live git working-tree adapter — the backend for agentglass's lazygit-style
// Source Control panel. Everything reads the repo on disk RIGHT NOW (never the
// telemetry snapshot). All git calls are arg-array spawns scoped with `-C root`
// (never a shell string); paths are validated to stay inside the repo root; and
// every mutating op is gated by AGENTGLASS_GIT_WRITE_DISABLED=1.

import { resolve, basename, relative, dirname, sep, delimiter, join } from "node:path";
import { seedWorktree, type SeedReport } from "./worktreeseed.ts";
import { statSync, readFileSync, writeFileSync, readdirSync, readlinkSync, existsSync, mkdirSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { readdir, stat } from "node:fs/promises";
import { git, gitAsync, safeAbs, repoRootOfAsync, currentBranch } from "./git.ts";
import { configuredRepoDirs, panelRepoDirs, workspaceRoots, hiddenProjects, inScopeReal, staysIn, envLimit } from "./config.ts";
import { worktreeParent, gitDir } from "./worktree.ts";
import { observe, noteResolved, noteReopened, stopFor, forget } from "./mergesession.ts";
import { backoff, entered, finished, setIntervalAs, setTimeoutAs } from "./loopwatch.ts";
import type {
  ConflictBlock, ConflictFile, ConflictSegment, MergeSessionView, BlockChoice, MergeInfo, MergeSide,
  GitFileChange, GitBranchInfo, WorkingTree, GitRepoRef, GitActionResult, DiffHunk, GitFileStatus,
  GitBranch, GitCommit, GitStash, GitWorktree, GitGraphLine, GitTreeState,
  GitRemote, GitRemoteBranch, GitTag, GitLastFetch, GitRangeCounts, GitReflogEntry, WorktreeLeftovers, LeftoverEntry, BlockedByOwner,
} from "../../shared/types.ts";
import { reflogEnableArgv, reflogOff } from "../../shared/gitReflog.ts";
import { protectedList, isProtectedBranch } from "../../shared/gitProtected.ts";
import { amendRefusal } from "../../shared/gitAmend.ts";
import { spawnOut } from "./spawnOut.ts";
import { runChild } from "./broker/brokerRun.ts";
import { secretScanCapability } from "./secretscan.ts";
import { forgetWorktreeBranch } from "./ownBranchCommit.ts";
import { clearTask as clearFlowDone } from "./flowDone.ts";

export const GIT_WRITE_ENABLED = envLimit("AGENTGLASS_GIT_WRITE_DISABLED") !== "1";
const UNTRACKED_MAX_BYTES = 512 * 1024; // don't inline-diff huge new files

/**
 * Validate that `root` is the top-level of a git repo; return the abs root.
 *
 * Cached, because this is the first line of nearly every function in this file
 * and it costs a subprocess: on a panel poll it ran a dozen times a second to
 * re-derive an answer that changes only if someone moves a directory. A repo's
 * top level does not move under a running app; a *miss* is not cached, so a
 * path that becomes a repo later is picked up.
 */
const ROOT_TTL_MS = 60_000;
const rootCache = new Map<string, { at: number; top: string }>();

/** Awaited, like every git call in this file: its first rev-parse per checkout
 *  is a cold spawn, and a synchronous one holds the loop the terminal rides. */
async function repoRootAsync(root: unknown): Promise<string | null> {
  const abs = safeAbs(root);
  if (!abs) return null;
  const hit = rootCache.get(abs);
  if (hit && Date.now() - hit.at < ROOT_TTL_MS) return hit.top;
  const top = await gitAsync(abs, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return null;
  const t = top.stdout.trim();
  if (!t) return null;
  if (rootCache.size > 200) rootCache.clear();
  rootCache.set(abs, { at: Date.now(), top: t });
  return t;
}

/** Resolve a repo-relative path and reject anything escaping the root. */
function inRepo(root: string, rel: string): string | null {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return null;
  const abs = resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + sep)) return null;
  return abs;
}

// Strip the diff prefix, /dev/null, and C-style git quoting from a diff path.
//
// The prefix is normally `a/` and `b/`, and git.ts pins the config that decides
// so on every call. This also accepts the mnemonic set — `c/` commit, `i/`
// index, `w/` worktree, `o/` object — because that is what a repo with
// `diff.mnemonicPrefix` emits, and a path that keeps its prefix does not merely
// look wrong: it is passed back to `git add`, which then fails with "did not
// match any files" on a file that is sitting right there.
function pathFrom(s: string): string {
  s = s.trim().replace(/\t.*$/, "");
  if (s === "/dev/null") return "/dev/null";
  if (s.startsWith('"') && s.endsWith('"')) { try { s = JSON.parse(s); } catch { /* keep raw */ } }
  if (/^[abciwo]\//.test(s)) s = s.slice(2);
  return s;
}

/** Parse `git diff` / `git diff --cached` output into FileChange-shaped hunks. */
function parseDiff(root: string, text: string, staged: boolean): GitFileChange[] {
  const out: GitFileChange[] = [];
  const lines = text.split("\n");
  // `git diff` ends with a trailing "\n" → a phantom empty element that would
  // otherwise be pushed as a spurious blank context line on the last hunk.
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const now = Date.now();
  let i = 0, id = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("diff --git ")) { i++; continue; }
    const header = lines[i];
    i++;
    let oldPath: string | null = null, newPath: string | null = null, binary = false;
    let status: GitFileStatus["status"] = "modified";
    const hunks: DiffHunk[] = [];
    let additions = 0, deletions = 0;
    // meta lines up to the first hunk / next file
    while (i < lines.length && !lines[i].startsWith("diff --git ") && !lines[i].startsWith("@@")) {
      const ln = lines[i];
      if (ln.startsWith("--- ")) oldPath = pathFrom(ln.slice(4));
      else if (ln.startsWith("+++ ")) newPath = pathFrom(ln.slice(4));
      else if (ln.startsWith("new file")) status = "added";
      else if (ln.startsWith("deleted file")) status = "deleted";
      else if (ln.startsWith("rename from ")) { status = "renamed"; oldPath = ln.slice(12).trim(); }
      else if (ln.startsWith("rename to ")) newPath = ln.slice(10).trim();
      else if (ln.startsWith("Binary files")) binary = true;
      i++;
    }
    // hunks
    while (i < lines.length && lines[i].startsWith("@@")) {
      const m = lines[i].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      i++;
      if (!m) continue;
      const hunk: DiffHunk = { oldStart: +m[1], oldLines: m[2] ? +m[2] : 1, newStart: +m[3], newLines: m[4] ? +m[4] : 1, lines: [] };
      while (i < lines.length && !lines[i].startsWith("@@") && !lines[i].startsWith("diff --git ")) {
        const l = lines[i];
        if (l.startsWith("\\")) { i++; continue; } // "\ No newline at end of file"
        if (l[0] === "+") additions++;
        else if (l[0] === "-") deletions++;
        hunk.lines.push(l.length ? l : " ");
        i++;
      }
      hunks.push(hunk);
    }
    if (newPath === "/dev/null") status = "deleted";
    if (oldPath === "/dev/null") status = "added";
    const relNew = newPath && newPath !== "/dev/null" ? newPath : null;
    const relOld = oldPath && oldPath !== "/dev/null" ? oldPath : null;
    let rel = relNew ?? relOld ?? "";
    // Binary files carry no ---/+++ lines; recover the path from the header.
    if (!rel) { const hm = header.match(/ b\/(.+)$/); if (hm) rel = pathFrom("b/" + hm[1]); }
    out.push({
      id: id++, timestamp: now, source_app: "git", session_id: staged ? "staged" : "unstaged", tool: "git",
      file_path: rel ? resolve(root, rel) : rel, additions, deletions, hunks,
      status, staged, binary,
      oldPath: relOld && relOld !== rel ? resolve(root, relOld) : undefined,
    });
  }
  return out;
}

/**
 * `ls-files --others` walks every directory not already known to be fully
 * untracked, and on the checkout this panel is left open on that walk is the
 * single most expensive thing asked of git at idle — repeated on a fixed poll,
 * for as long as the tab sits there.
 *
 * `core.untrackedCache` is git's own answer to exactly this shape of caller,
 * but it answers by writing into the repo being read — a `git config` key and
 * an index rewrite, in a checkout that may not be ours to change (this app
 * only ever reads other people's repositories). So the cache lives here
 * instead: the result, held in our own process, for as long as nothing this
 * app knows of could have changed it. `afterMutation()` clears it the instant
 * one of our own writes could have added or removed an untracked file; the
 * TTL below is only the fallback for a file dropped in by something we can't
 * see, like an editor or another terminal.
 */
const UNTRACKED_TTL_MS = 5_000;
const untrackedResultCache = new Map<string, { at: number; files: GitFileChange[] }>();

/** Build all-added GitFileChange entries for untracked files. */
async function untracked(root: string): Promise<GitFileChange[]> {
  const hit = untrackedResultCache.get(root);
  if (hit && Date.now() - hit.at < UNTRACKED_TTL_MS) return hit.files;
  const r = await gitAsync(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (r.code !== 0) return [];
  const now = Date.now();
  const out: GitFileChange[] = [];
  let id = 10000;
  for (const rel of r.stdout.split("\0")) {
    if (!rel) continue;
    const abs = resolve(root, rel);
    let binary = false, content = "";
    try {
      // An untracked link is shown, never followed: its target may be anywhere.
      if (!staysIn(root, abs) || statSync(abs).size > UNTRACKED_MAX_BYTES) binary = true;
      else content = readFileSync(abs, "utf8");
    } catch { continue; }
    if (!binary && content.includes("\0")) binary = true;
    const arr = binary ? [] : content.split("\n");
    if (arr.length && arr[arr.length - 1] === "") arr.pop();
    const hunk: DiffHunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: arr.length, lines: arr.map((l) => "+" + l) };
    out.push({
      id: id++, timestamp: now, source_app: "git", session_id: "unstaged", tool: "git",
      file_path: abs, additions: arr.length, deletions: 0, hunks: binary ? [] : [hunk],
      status: "untracked", staged: false, binary,
    });
  }
  untrackedResultCache.set(root, { at: now, files: out });
  return out;
}

/**
 * What git is in the middle of, if anything.
 *
 * A repo mid-rebase behaves differently from a clean one — half the commit
 * operations are unavailable and the useful action is continue/abort/skip — so
 * the header has to say so rather than showing a branch name as if nothing were
 * happening. Probing `.git` is how git itself decides, and it costs one stat
 * per state instead of a subprocess.
 *
 * A linked worktree's `.git` is a *file* pointing at the real dir, and these
 * state files live in the per-worktree dir rather than the shared one — so this
 * resolves through gitDir() rather than assuming `<root>/.git`.
 */
function treeState(root: string): GitTreeState {
  const dir = gitDir(root);
  if (!dir) return "clean";
  if (existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply"))) return "rebasing";
  if (existsSync(join(dir, "MERGE_HEAD"))) return "merging";
  if (existsSync(join(dir, "CHERRY_PICK_HEAD"))) return "cherry-picking";
  if (existsSync(join(dir, "REVERT_HEAD"))) return "reverting";
  if (existsSync(join(dir, "BISECT_LOG"))) return "bisecting";
  return "clean";
}

async function branchInfo(root: string): Promise<GitBranchInfo> {
  // The two independent opening reads — the branch name and its upstream —
  // fired together and awaited, so neither is a synchronous spawn holding the
  // loop the terminal rides. This whole function was a chain of blocking git()
  // calls on the /git/tree poll; it is the one the load harness pinned as the
  // last stall once /git/status was moved off.
  const [name, upstream] = await Promise.all([
    currentBranch(root),
    gitAsync(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).then((r) => r.stdout.trim() || null),
  ]);
  const detached = name === "(detached)";
  let ahead = 0, behind = 0;
  if (upstream) {
    const c = (await gitAsync(root, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`])).stdout.trim().split(/\s+/);
    behind = Number(c[0]) || 0;
    ahead = Number(c[1]) || 0;
  }
  // What this branch was cut from, and how far it has drifted — the header's
  // "sync" affordance. Cheap and cached; nothing here is per-branch fan-out.
  const base = detached ? null : await baseOf(root, name);
  return {
    name, upstream, ahead, behind, detached, state: treeState(root),
    base,
    behindBase: base ? await behindBase(root, name, base) : 0,
    // Two rev-parses, so only when the answer can change a decision: the
    // panel asks it to decide whether being behind upstream is a reason to
    // refuse a base merge, and that question only exists while behind.
    upstreamIsBase: upstream && base && behind > 0 ? await sameBranch(root, upstream, base) : undefined,
    canUndoMerge: await undoableMerge(root, ahead, upstream),
  };
}

/** Full working-tree state for one repo. */
export async function workingTree(rootIn: unknown): Promise<WorkingTree> {
  const root = await repoRootAsync(rootIn);
  if (!root) {
    return { root: String(rootIn ?? ""), branch: { name: "", upstream: null, ahead: 0, behind: 0, detached: false }, staged: [], unstaged: [], clean: true, writeEnabled: GIT_WRITE_ENABLED, error: "not a git repository" };
  }
  // The four reads this is made of, run together rather than one after another
  // — and awaited, so the 618ms this measured at is wall clock instead of a
  // terminal that has stopped echoing. It is on a 2.5s poll whenever the panel
  // is open.
  const [stagedOut, unstagedOut, others, branch, clashOut] = await Promise.all([
    gitAsync(root, ["-c", "core.quotePath=false", "diff", "--cached"]),
    gitAsync(root, ["-c", "core.quotePath=false", "diff"]),
    untracked(root),
    branchInfo(root),
    gitAsync(root, ["-c", "core.quotePath=false", "diff", "--name-only", "--diff-filter=U"]),
  ]);
  const staged = parseDiff(root, stagedOut.stdout, true);
  // A conflicted file prints as `diff --cc`, which parseDiff skips, so a stash apply or merge
  // that clashed left the tree "clean" and the panel never offered to resolve it. Name them.
  const clashed: GitFileChange[] = clashOut.stdout.split("\n").filter(Boolean).map((rel, n) => ({
    id: 20000 + n, timestamp: Date.now(), source_app: "git", session_id: "unstaged", tool: "git",
    file_path: resolve(root, rel), additions: 0, deletions: 0, hunks: [],
    status: "unmerged", staged: false, binary: false,
  }));
  const unstaged = [...parseDiff(root, unstagedOut.stdout, false), ...clashed, ...others];
  return {
    root, branch, staged, unstaged,
    secretScan: secretScanCapability(),
    clean: staged.length === 0 && unstaged.length === 0,
    writeEnabled: GIT_WRITE_ENABLED,
  };
}

/** Git's empty-tree hash, to diff a repo's very first commit (which has no
 *  parent to diff against) as an all-added change. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * The last commit's changes — its subject and the files it touched.
 *
 * The "committed" side of File changes: what you just committed, and only that,
 * so your three files survive being committed instead of vanishing into the
 * working tree's absence. Deliberately one commit, not the branch: the branch
 * is hundreds of files of a whole ticket's work and its merged-in base, none of
 * which "what did I just commit" is asking about.
 */
export async function lastCommitChanges(rootIn: unknown): Promise<{ subject: string; changes: GitFileChange[] }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { subject: "", changes: [] };
  // The last NON-MERGE commit, not HEAD: a "merge master into branch" is one
  // commit that touches every file the merge brought — 161 files on a real
  // branch here, none of them yours — and `git diff HEAD^ HEAD` of it froze the
  // whole view. Skipping merges lands on the actual last piece of work.
  const commit = (await gitAsync(root, ["rev-list", "--no-merges", "--max-count=1", "HEAD"])).stdout.trim();
  if (!commit) return { subject: "", changes: [] };
  const [subjectOut, parentOut] = await Promise.all([
    gitAsync(root, ["log", "-1", "--format=%s", commit]),
    gitAsync(root, ["rev-parse", "--verify", "--quiet", `${commit}^`]),
  ]);
  const from = parentOut.stdout.trim() ? `${commit}^` : EMPTY_TREE;
  const diff = await gitAsync(root, ["-c", "core.quotePath=false", "diff", from, commit]);
  return { subject: subjectOut.stdout.trim(), changes: parseDiff(root, diff.stdout, false) };
}

/** How deep to look for repos below a configured root. Projects are commonly
 *  grouped a level or two down (`code/current_project/alavera_app`), and going
 *  deeper mostly finds vendored checkouts. */
const REPO_SCAN_DEPTH = (() => {
  // Number("abc") is NaN, and NaN <= 0 is false, so a garbage env var made the
  // recursion bottomless. Fall back to the default and cap the ceiling.
  const d = Number(process.env.AGENTGLASS_REPO_DEPTH);
  return Number.isFinite(d) ? Math.max(1, Math.min(8, d)) : 4;
})();

/** Directories that never hold a project worth listing — package caches,
 *  dependency trees and build output, all of which contain git checkouts.
 *  (Exported: the terminal's command scan skips the same trees.) */
export const SKIP_DIRS = new Set([
  "node_modules", "vendor", "target", "dist", "build", "Build",
  ".worktrees", ".venv", "venv", "__pycache__", "site-packages",
]);

/** A CI runner keeps its own checkout of the repo it builds — often one per
 *  runner instance. They're the same project, cloned N times, and would crowd
 *  out everything else in the picker. */
export const skippedDir = (name: string) =>
  name.startsWith(".") || SKIP_DIRS.has(name) || name.startsWith("actions-runner") || name === "_work";

/**
 * Git repos at or below a base directory (cheap: an fs stat of `<dir>/.git`,
 * no subprocess per candidate).
 *
 * Descent stops as soon as a repo is found: a checkout vendored inside another
 * (`skia/buildtools`, `ladybird/Build/vcpkg`) is part of its parent, not a
 * project of its own, and listing it would bury the real ones. Hidden
 * directories are skipped too — `~/.tmux/plugins`, `~/.cache/yay` and friends
 * are full of clones nobody thinks of as their projects.
 */
export function reposUnder(baseDir: string, depth = REPO_SCAN_DEPTH): string[] {
  const out: string[] = [];
  // The base may itself be a repo — pointing the setting straight at one
  // project is the obvious thing to try, and only looking at its children
  // returned nothing at all.
  try {
    statSync(resolve(baseDir, ".git"));
    return [baseDir];
  } catch { /* a container directory: walk it */ }
  const walk = (dir: string, left: number) => {
    try {
      statSync(resolve(dir, ".git"));
      out.push(dir);
      return; // a repo owns everything under it
    } catch { /* keep looking below */ }
    if (left <= 0) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (skippedDir(ent.name)) continue;
      walk(resolve(dir, ent.name), left - 1);
    }
  };
  try {
    for (const ent of readdirSync(baseDir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (skippedDir(ent.name)) continue;
      walk(resolve(baseDir, ent.name), depth - 1);
    }
  } catch { /* unreadable base dir */ }
  return out;
}

// firstRunRoots() and codeRootsOf() lived here: a conventional-homes guess
// (~/code, ~/src, …) and the parents-of-known-projects inference that together
// drove the speculative filesystem walk. Both are gone — discoverRepos no longer
// crawls the disk on the whole-machine path, so there is nothing for them to
// feed. See the note in discoverRepos for what replaced them (telemetry +
// configured dirs + own repo) and why.

/** Repos agentglass offers in the panel: the server's own repo, every project
 *  the transcript scan found, any repo seen in recent telemetry, and
 *  env-configured extras (AGENTGLASS_REPOS=path1:path2,
 *  AGENTGLASS_REPO_DIRS=dir1:dir2 — path.delimiter-separated, so `;` on
 *  Windows). No blind directory sweep — see discoverRepos.
 *
 *  `knownRoots` are already-resolved project roots, so they're added directly.
 *  They matter because the panel would otherwise only reach repos that sit next
 *  to agentglass itself or produced a parseable diff — a project on another
 *  disk entirely would never show up. */
/** Branch + dirty count for one repo, in a single git call. `--branch` prepends
 *  a `##` header naming the branch, so asking separately would double the
 *  process count for data already in hand — including ahead/behind, which the
 *  same header already carries as "[ahead 1, behind 2]". Reading it here is
 *  free; computing it with rev-list would be one more subprocess per repo, and
 *  this runs for every repo in the sweep.
 *
 *  Both counts are only as fresh as the last fetch — they compare against the
 *  local origin/* refs, not the remote. See startAutoFetch(). */
/**
 * When work last landed on each checkout's branch, cached hard.
 *
 * The dirty count next to it has to be fresh — it changes as you edit — but a
 * commit date does not: it moves when you commit, and `run()` clears this the
 * moment anything writes. Measured without the cache on a repo with eighteen
 * checkouts, `/git/repos` spawned 36 processes and burned 4.1 seconds of CPU
 * every five seconds, half of it re-asking eighteen branches for a date that
 * had not changed since the last time. While the user was typing in a terminal
 * this same process serves.
 */
const TIP_TTL_MS = 60_000;
const tipCache = new Map<string, { at: number; ms: number }>();

async function tipDate(root: string): Promise<number> {
  const hit = tipCache.get(root);
  if (hit && Date.now() - hit.at < TIP_TTL_MS) return hit.ms;
  const r = await gitAsync(root, ["log", "-1", "--format=%ct", "HEAD"]);
  const ms = r.code === 0 ? (Number(r.stdout.trim()) || 0) * 1000 : 0;
  if (tipCache.size > 400) tipCache.clear();
  tipCache.set(root, { at: Date.now(), ms });
  return ms;
}

async function repoRef(root: string): Promise<GitRepoRef | null> {
  // Two questions, asked at once: what is dirty here (fresh every time), and
  // when work last landed on this branch (cached — see tipDate).
  const [r, tip] = await Promise.all([
    gitAsync(root, ["status", "--porcelain=v1", "--branch"]),
    tipDate(root),
  ]);
  if (r.code !== 0) return null;
  const lines = r.stdout.split("\n").filter(Boolean);
  const head = lines[0]?.startsWith("##") ? lines[0] : "";
  // "## main...origin/main [ahead 1]" · "## HEAD (no branch)"
  // The name ends at the "..." upstream separator or at whitespace — not at the
  // first dot, which is legal in a branch name (release-1.2.0 truncated to
  // "release-1").
  const m = head.match(/^## (?:No commits yet on )?(.+?)(?:\.\.\.|\s|$)/);
  const branch = head.includes("(no branch)") ? "(detached)" : m?.[1] ?? "(detached)";
  // Free (one stat + one small read, no subprocess), and it's what lets every
  // panel say "this is a worktree of X" rather than showing a bare directory
  // name that happens to look like a project.
  const parent = worktreeParent(root);
  return {
    root, name: basename(root), branch, dirty: lines.length - (head ? 1 : 0),
    ahead: Number(head.match(/ahead (\d+)/)?.[1]) || 0,
    behind: Number(head.match(/behind (\d+)/)?.[1]) || 0,
    touchedAt: touchedAt(root, tip),
    ...(parent ? { worktreeOf: parent } : {}),
  };
}

/**
 * One checkout's row, read now and never from `repoCache`.
 *
 * The pill under a terminal pane names a branch and a changed-files count, and
 * the list it used to read them from is held 15 s (45 while a shell is in use,
 * see backoff()): measured, a rename or a new file took 13-15 s to show in an
 * idle server, and the panel never re-asked. This is the one `git status` the
 * focused pane's checkout costs, which is why asking it every few seconds is
 * affordable where asking for the whole list is not. The ceiling: it knows one
 * checkout, so a card elsewhere on the list is as old as that list is.
 */
export async function repoNow(rootIn: unknown): Promise<GitRepoRef | null> {
  const top = await repoRootAsync(rootIn);
  return top ? repoRef(top) : null;
}

/**
 * When this checkout was last worked in — what the pickers sort on.
 *
 * `HEAD` and the reflog (`logs/HEAD`) inside the checkout's own git dir,
 * whichever is newer. Git appends to the reflog every time HEAD moves — commit,
 * checkout, merge, rebase, reset, pull — and rewrites HEAD on a branch switch,
 * so between them they answer "when did I last do something here" for two
 * stats and no subprocess. A linked worktree has its own pair under
 * `.git/worktrees/<dir>/`, which is what makes this per-checkout rather than
 * per-repository.
 *
 * NOT the index, which is the obvious choice and the wrong one: `git status`
 * refreshes it and writes it back, and this server runs `git status` against
 * every checkout on a five-second sweep to fill in the dirty counts. The
 * timestamp would have been "when the picker last polled", identical
 * everywhere, and the order would have come out as whichever parallel status
 * happened to finish last. Measured, not assumed — a backdated index came back
 * stamped `now` after a single status.
 *
 * NOT the working tree's own files either: a build writing into `dist/` would
 * make an untouched checkout look like the freshest one on the machine.
 *
 * 0 when it could not be read; those sort last rather than first.
 */
function touchedAt(root: string, tipMs: number): number {
  const dir = gitDir(root);
  if (!dir) return tipMs;
  let newest = tipMs;
  // HEAD itself, not the reflog beside it: a symref file git rewrites on
  // checkout and leaves alone otherwise.
  try { newest = Math.max(newest, statSync(join(dir, "HEAD")).mtimeMs); } catch { /* mid-write, or gone */ }
  return Math.round(newest);
}

// Opening git, terminal and chat each asks for the same list, and a user
// flipping between panels asks again seconds later. The answer is a directory
// sweep plus a git call per repo, so it's worth holding briefly — short enough
// that a branch switch or a new file shows up almost immediately.
/**
 * How long the repo list is held.
 *
 * Was five seconds, which on a repo with eighteen checkouts meant eighteen
 * `git status` calls — 2.9 seconds of CPU — every five seconds, forever, for
 * the dirty dots in a dropdown. Nothing here needs that: the *selected* repo's
 * working tree has its own 2.5s poll through `/git/tree`, and a dot beside a
 * checkout you are not looking at can be a few seconds old. Every write still
 * clears this immediately, so anything you do shows up at once.
 *
 * Read per call, not fixed at import, for the reason spawnpool's limit() gives:
 * a module constant is decided by whichever file imports this first, which in a
 * test run is never the file doing the overriding. The load harness leans on it
 * to shrink the window so the pathological shape — a sweep that outlasts its own
 * TTL, which is what pins a whole-machine install at 99.9% — reproduces in
 * seconds instead of needing a filesystem large enough to walk for fifteen.
 */
const repoCacheMs = () => Number(process.env.AGENTGLASS_REPO_CACHE_MS ?? 15_000);
// A small map rather than one slot: the scoped panels and the machine-wide
// project picker ask with different keys, and alternating between them must
// not evict each other's still-fresh answer (each miss re-runs a directory
// sweep plus a git subprocess per repo).
const repoCache = new Map<string, { at: number; repos: GitRepoRef[] }>();

/** Drop cached repo listings touching `root`. Keys are scope-dependent and a
 *  worktree's counts live in its parent's listing too, so this clears the lot:
 *  the list is one directory sweep and is about to be asked for again anyway. */
export function invalidateRepos(root?: string): void {
  repoCache.clear();
  // Committing or staging changes what is dirty, and this is the one place
  // every write in this file passes through.
  dirtyCache.clear();
  // A commit or a checkout moves the tip date too, and both go through run().
  tipCache.clear();
  // And the untracked-file list: a stage, commit or discard can add or remove
  // one, and there's no other signal that tells this process so.
  if (root) untrackedResultCache.delete(root);
  else untrackedResultCache.clear();
}

/**
 * The projects the app knew before the picker listed folders: every place the
 * recent changes were made in and every project the scanner has seen, each as
 * the project it belongs to — a worktree folds into its main checkout. What an
 * upgrade seeds the folders with; see seedRepoDirs. A project removed from the
 * list is kept: the list goes on hiding it, and one outside every folder could
 * never be shown again once put back.
 *
 * The same sources as the explicit "look for projects" sweep below, minus the
 * server's own checkout and AGENTGLASS_REPOS: those were listed because of how
 * this process was started, not because anybody worked there, and a fresh
 * install run from a checkout would otherwise never see its first run.
 */
export async function knownProjectRoots(paths: string[], knownRoots: string[]): Promise<string[]> {
  const dirs = new Set<string>();
  for (const p of paths) { const a = safeAbs(p); if (a) dirs.add(dirname(a)); }
  for (const r of knownRoots) { const a = safeAbs(r); if (a) dirs.add(a); }
  const tops = await Promise.all([...dirs].map((d) => repoRootOfAsync(d)));
  const out = new Set<string>();
  for (const t of tops) {
    if (!t) continue;
    out.add(worktreeParent(t) ?? t);
  }
  return [...out];
}

export async function discoverRepos(
  paths: string[],
  knownRoots: string[] = [],
  /** `ignoreScope`: the project picker asking, which has to see past the open
   *  project. `rootsOnly`: and only under the folders the person added — the
   *  picker's list. Without it the picker's answer is the old sweep of every
   *  place the app has seen an agent run, which is now its explicit "look for
   *  projects" and never its default. */
  opts: { ignoreScope?: boolean; rootsOnly?: boolean } = {},
): Promise<GitRepoRef[]> {
  /*
   * A project removed from the list is removed from every list but the picker's.
   *
   * Hiding used to stop at the picker, which read as a button that did nothing:
   * the three removed projects were gone from "Open a project" and still there
   * in the unscoped Diff view, in the checkout dropdown of pull requests, and
   * in every other panel that asks this function who is on the machine. The
   * sweep still finds them — that is deliberate, and why the path is remembered
   * rather than the folder touched — so the removal is applied here, at the one
   * place all of those panels come through.
   *
   * The picker (`ignoreScope`) is the exception, because it is the only surface
   * that can put one back, and a list it cannot see is a list it cannot restore
   * from. The open project is the other: whoever scoped the cockpit to a folder
   * asked for it by name, and answering with nothing would be a blank app.
   */
  const hide = opts.ignoreScope ? [] : hiddenProjects();
  // The workspace is part of the key: switching projects at runtime must not
  // serve the old scope's answer for the next five seconds. So is the hidden
  // set — removing a project has to show up before the cache expires.
  // `\\1` between the two lists, so a removed project and a known root cannot
  // add up to the key of a different pair.
  // So are the added folders, and which list is being asked for: adding a
  // folder in the picker has to list its projects on the very next read. The
  // picker's list keys on the scope too, because it always carries the open
  // projects' rows. The scope is joined with its own separator, so two open
  // projects cannot read as one open project and one hidden one.
  const only = configuredRepoDirs();
  const scope = workspaceRoots().join("\\3");
  const key = [opts.ignoreScope ? (opts.rootsOnly ? "roots\\3" + scope : "*") : scope, ...hide, "\\1", ...knownRoots, "\\2", ...only].join("\\0");
  const hit = repoCache.get(key);
  // Held longer while a shell is in use or the loop is stalling: this sweep is
  // eighteen `git status` calls on a worktree-heavy repo, and none of them is
  // worth a late keystroke. See backoff().
  if (hit && Date.now() - hit.at < repoCacheMs() * backoff()) return hit.repos;
  if (repoCache.size > 8) repoCache.clear(); // scope churn — don't hoard stale lists
  const roots = new Set<string>();

  // Opened for one project: that project is the whole answer. No sweeping, no
  // neighbours, no repos that merely showed up in telemetry — the point of
  // scoping to a directory is that nothing else appears. Its linked worktrees
  // come along because they *are* the project, on other branches.
  // (`ignoreScope` is the project *picker* asking — choosing a different
  // project requires seeing more than the current one.)
  const open = opts.ignoreScope ? [] : workspaceRoots();
  if (open.length) {
    // Each open project, in the order they were chosen — usually one.
    const selves = await Promise.all(open.map((root) => repoRootAsync(root)));
    const found = new Set<string>();
    await Promise.all(open.map(async (root, i) => {
      const self = selves[i];
      // The scope may be a repo ("this project") or a plain folder ("my projects
      // live in here" — e.g. ~/code picked in the app). A repo brings its linked
      // worktrees, because they ARE the project on other branches; a container
      // folder brings every repo found from that folder inward, and nothing else.
      const here = self
        // `worktreeListAsync`, not `worktrees`: this needs the paths and nothing
        // else, and the richer call computes a base branch and a `rev-list --count`
        // per checkout — which on a repo with 17 worktrees is 34 subprocesses, on
        // the most frequently requested endpoint in the app. Async, so even the one
        // `worktree list` it does need is off the thread the terminal rides rather
        // than a synchronous spawn between keystrokes.
        ? [self, ...(await worktreeListAsync(self)).map((w) => w.path).filter((p) => p && p !== self)]
        : reposUnder(root);
      for (const r of here) found.add(r);
    }));
    const refs = await Promise.all([...found].map((r) => repoRef(r)));
    const scoped = refs.filter((r): r is GitRepoRef => !!r);
    // The project itself first, then its worktrees. Dirtiest-first is the right
    // order among peers, but it shouldn't bury the main checkout behind a
    // worktree that happens to have more edits open — the dropdown is read as
    // "the project, and the branches I have checked out beside it".
    // The project itself stays at the top — it is the thing the others are
    // worktrees OF, and hunting for it in a list of seventeen is not a thing
    // anyone should have to do. Below it, most recently worked in first: on a
    // ticket-per-worktree repo that is the only ordering that puts what you are
    // doing today above what you did in March. Dirty-first used to be the rule
    // and is subsumed by it — staging a file touches the index.
    scoped.sort((a, b) =>
      Number(!!a.worktreeOf) - Number(!!b.worktreeOf) || b.touchedAt - a.touchedAt || a.name.localeCompare(b.name));
    const kept = notHidden(scoped, hide, selves.map((s, i) => s ?? open[i]!));
    repoCache.set(key, { at: Date.now(), repos: kept });
    return kept;
  }

  // "Whole machine" does not mean "walk the machine". agentglass discovers
  // projects from what it already knows — where agents have actually run — not by
  // speculatively crawling the disk. The old path did the latter: firstRunRoots()
  // guessed at ~/code, ~/src and six more conventional homes, codeRootsOf() added
  // the parent directory of every known project, and reposUnder() then recursed
  // each of those to REPO_SCAN_DEPTH with readdirSync. On an unconfigured
  // whole-machine install that is a blind sweep of the user's home — pure
  // JS/native with zero git subprocesses — and on a real ~/code it outran its own
  // cache and pinned a core at 99.9% while the terminal sharing this one thread
  // froze. Measured in the load harness (AGX_LOAD_WHOLE_MACHINE=1): the walk was
  // the loop stall the watchdog named GET /git/repos.
  //
  // So the walk is gone. Each source that remains describes a project the app has
  // a concrete reason to know about:
  //
  //   * telemetry — the project/cwd paths of turns agents have actually run (the
  //     PRIMARY source; already in hand as `paths`, one indexed query upstream in
  //     getChanges, ~0 cost here);
  //   * transcript-scanned project roots (`knownRoots`);
  //   * directories the user explicitly configured (repoDirs / AGENTGLASS_REPOS);
  //   * agentglass's own repo.
  //
  // A project with none of those — no history, never configured — no longer
  // appears on its own. That is the deliberate trade: the user names it once with
  // `repoDirs` and it is back for good, and in exchange the panels reflect the
  // fleet's activity rather than the filesystem's contents.
  //
  // The picker went one step further (`rootsOnly`): it lists the added folders
  // and nothing else, because "where agents have run" on a real machine is also
  // a dotfiles checkout and an editor's config repo, which nobody chose as a
  // project. The sweep above is its explicit "look for projects" button.
  // The one place a directory *walk* is still invited — and only because the user
  // named the directory. `~/code` in repoDirs is an explicit "my repos live
  // here", which is bounded and predictable in a way that crawling $HOME never
  // was; a configured directory is about scope, not about disabling discovery
  // within it, so the result is still filtered to `only` at the end.
  for (const base of only) for (const r of reposUnder(base)) roots.add(r);
  if (opts.rootsOnly) {
    // The picker's list: the added folders, and the projects open right now
    // wherever they are — a list that could not show what is open would leave
    // no row to un-tick. Nothing the app merely saw an agent run in.
    for (const open of workspaceRoots()) {
      const self = await repoRootOfAsync(open);
      for (const r of self ? [self] : reposUnder(open)) roots.add(r);
    }
  } else {
    // Every git rev-parse below is awaited through the spawn pool, not spawnSync:
    // on this path they blocked the loop one subprocess at a time — the server's
    // own repo, each env repo, and each telemetry directory — on the endpoint the
    // terminal shares a thread with. Resolve them together, off the loop.
    //
    //   * agentglass's own repo, and only it — not its neighbours, which was
    //     another speculative reposUnder(dirname(selfRoot)) sweep;
    //   * env-configured repos that live elsewhere (AGENTGLASS_REPOS);
    //   * telemetry directories, deduped by parent dir first so this is one
    //     rev-parse per directory rather than one per file path.
    const dirs = new Set<string>();
    for (const p of paths) { const a = safeAbs(p); if (a) dirs.add(dirname(a)); }
    const resolved = await Promise.all([
      repoRootOfAsync(process.cwd()),
      ...(process.env.AGENTGLASS_REPOS || "").split(delimiter).filter(Boolean).map((p) => repoRootOfAsync(p)),
      ...[...dirs].map((d) => repoRootOfAsync(d)),
    ]);
    for (const r of resolved) if (r) roots.add(r);
    // Transcript-scanned roots are already resolved project tops; add them straight
    // in and let repoRef below drop any that is no longer a repo. The old per-root
    // repoRoot() re-validation here was one more synchronous spawn apiece.
    for (const r of knownRoots) { const a = safeAbs(r); if (a) roots.add(a); }
  }
  // Fold linked worktrees into the project they belong to — for the PICKER only.
  //
  // A user working the way worktrees are meant to be used has a dozen sibling
  // checkouts of one repo (~/code/orbit, ~/code/orbit-WEB-1042, …); each has a
  // `.git`, so the sweep called every one of them a project and "Open a project"
  // showed thirteen entries for what the user has one name for, burying every
  // other project on the machine. Choosing a *project* should offer projects.
  //
  // The panel lists (`/git/repos` without `all=1`) must NOT be folded, even
  // though they run through this same branch when nothing is scoped. There the
  // question is "which checkout do I want a shell / a diff / a chat in", and a
  // worktree is a real answer — an unscoped cockpit has no other way to reach
  // one, since those dropdowns have no free-text path box. They come back tagged
  // with `worktreeOf` instead, and the UI indents them under their project.
  const folded = new Map<string, number>();
  if (opts.ignoreScope) {
    // Only folded when the parent is in the list too. A worktree whose main repo
    // lives outside the swept directories has nothing to fold into, and dropping
    // it would make it unreachable rather than tidy.
    for (const r of [...roots]) {
      const parent = worktreeParent(r);
      if (!parent || !roots.has(parent)) continue;
      roots.delete(r);
      folded.set(parent, (folded.get(parent) ?? 0) + 1);
    }
  }
  // One git call per repo, all of them at once. `--branch` prepends a `##`
  // header naming the branch, which is the other thing the dropdown shows —
  // asking separately doubled the process count for data already in hand.
  // ahead/behind stays 0 here; the header computes the real values for the
  // selected repo via workingTree().
  const out = (await Promise.all([...roots].map((r) => repoRef(r)))).filter((r): r is GitRepoRef => !!r);
  for (const r of out) { const n = folded.get(r.root); if (n) r.worktrees = n; }
  // The panels are held to the added folders when there are any — the ones a
  // person named, not a list an upgrade seeded (see panelRepoDirs). The picker
  // is not: its default list is already only those folders, and its explicit
  // "look for projects" is asking precisely for what lies outside them.
  const held = opts.ignoreScope ? [] : panelRepoDirs();
  const scoped = notHidden(held.length ? within(out, held) : out, hide);
  // Families stay together, most recently worked-in family first, the project
  // ahead of its own worktrees. Sorting the flat list alone scatters a repo's
  // checkouts through the dropdown, so `orbit` and `orbit-WEB-1042` end up
  // pages apart — the one arrangement that makes a worktree look like an
  // unrelated project, which is the confusion this whole change is about.
  //
  // A family is as recent as its most recent checkout: work happens in the
  // worktrees, so ranking a project by its own main checkout would sink an
  // actively-worked repo below one nobody has opened in a month.
  const family = (r: GitRepoRef) => r.worktreeOf ?? r.root;
  const rank = new Map<string, { touchedAt: number; name: string }>();
  for (const r of scoped) {
    const f = family(r);
    const cur = rank.get(f);
    // The family's name comes from the project itself, not from whichever
    // worktree happens to sort first.
    if (!cur || (!r.worktreeOf && cur.name !== r.name) || r.touchedAt > cur.touchedAt) {
      rank.set(f, { touchedAt: Math.max(cur?.touchedAt ?? 0, r.touchedAt), name: r.worktreeOf ? cur?.name ?? r.name : r.name });
    }
  }
  scoped.sort((a, b) => {
    const fa = family(a), fb = family(b);
    if (fa !== fb) {
      const ra = rank.get(fa)!, rb = rank.get(fb)!;
      return rb.touchedAt - ra.touchedAt || ra.name.localeCompare(rb.name);
    }
    return Number(!!a.worktreeOf) - Number(!!b.worktreeOf) || b.touchedAt - a.touchedAt || a.name.localeCompare(b.name);
  });
  repoCache.set(key, { at: Date.now(), repos: scoped });
  return scoped;
}

/** Drop the projects the picker was told to forget, and their worktrees with
 *  them — a checkout of a removed project is the removed project. `keep` is the
 *  open projects, which are never dropped however they are listed. */
function notHidden(repos: GitRepoRef[], hide: string[], keep: readonly string[] = []): GitRepoRef[] {
  if (!hide.length) return repos;
  const gone = new Set(hide);
  return repos.filter((r) => keep.includes(r.root) || (!gone.has(r.root) && !(r.worktreeOf && gone.has(r.worktreeOf))));
}

/** Keep only repos inside one of `dirs`. */
function within(repos: GitRepoRef[], dirs: string[]): GitRepoRef[] {
  const bases = dirs.map((d) => safeAbs(d)).filter((d): d is string => !!d);
  return repos.filter((r) => bases.some((b) => r.root === b || r.root.startsWith(b + sep)));
}

// --- mutating ops (all gated + path-validated) -------------------------------

async function guard(root: string): Promise<GitActionResult | null> {
  if (!GIT_WRITE_ENABLED) return { ok: false, error: "git write is disabled (AGENTGLASS_GIT_WRITE_DISABLED=1)" };
  if (!await repoRootAsync(root)) return { ok: false, error: "not a git repository root" };
  // A cockpit opened for one project should not be able to commit, stage or
  // discard in a different one. The message names the way out rather than just
  // refusing: scoping to a parent folder is the supported multi-repo setup.
  if (!inScopeReal(root)) return { ok: false, error: "outside the open project — open the parent folder to work across repos" };
  return null;
}

function validRels(root: string, rels: unknown): string[] | null {
  if (!Array.isArray(rels)) return null;
  const out: string[] = [];
  for (const r of rels) {
    if (typeof r !== "string" || !inRepo(root, r)) return null;
    out.push(r);
  }
  return out;
}

/**
 * Told when a repository mutates, so the server can push a nudge to every
 * client. A hook rather than an import: gitwork must not depend on the HTTP
 * layer, and this keeps the direction of that dependency honest.
 */
let onGitChange: (() => void) | null = null;
export function setGitChangeHook(fn: (() => void) | null): void { onGitChange = fn; }

/**
 * One git write at a time per checkout. The git calls here used to block the
 * thread, and that alone kept two writes from interleaving: a stage could not
 * start while a commit was halfway through its steps. Awaited, they can, and
 * the second one trips on index.lock or reads the first one's half-done state.
 * The write route takes a turn here; reads do not wait.
 */
const writeTurns = new Map<string, Promise<void>>();
// Keyed per checkout, not per shared .git, so one slow push never holds other worktrees.
// Accepted race: a branch-delete on the main checkout vs a worktree-remove in a worktree.
export async function gitWriteTurn(root: string): Promise<() => void> {
  // The resolved checkout, so `/repo`, `/repo/sub` and a symlink spelling share one turn.
  const key = resolve((await repoRootAsync(root)) ?? (root || "."));
  const prev = writeTurns.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  const tail = prev.then(() => mine);
  writeTurns.set(key, tail);
  await prev;
  return () => { release(); if (writeTurns.get(key) === tail) writeTurns.delete(key); };
}

function afterMutation(root: string): void {
  // Every mutating path goes through here, so this is the one place that has to
  // know the merged-set may have moved — rather than each of the twenty callers
  // remembering to say so.
  invalidateMerged(root);
  // And the repo list, for the same reason. It is cached for 5s, and the panel
  // re-fetches the instant an action returns — so a pull answered from the
  // cache written moments earlier, and the picker went on showing "behind 351"
  // against a header that already said the branch was up to date. Nothing
  // re-fetched afterwards, so it stayed wrong until the next action.
  invalidateRepos(root);
  // And the behind-the-base counts. They have their own 15s TTL, so after a
  // sync the header went on advertising "↓370" against a branch that had just
  // taken those very commits — while the push count beside it had already
  // updated, which is worse than both being stale.
  behindCache.clear();
  // One signal out to every panel. Without it each of them discovered the
  // change on its own clock — 5s, 90s, or not until it was remounted.
  try { onGitChange?.(); } catch { /* a broken listener must not fail the op */ }
}

/*
 * Run a git action, waiting for git beside the server loop. Measured on the
 * installed app, a `git pull` from the Git panel held the loop 3,220 ms
 * ("server stall ms=3220 last=git pull"), and every terminal waited with it.
 * The short local reads went the same way after: ~108 blocking calls in this
 * file added up to the same stall, one panel poll at a time.
 */
async function runAsync(root: string, args: string[]): Promise<GitActionResult> {
  return answer(args, await gitAsync(root, args), root);
}

function answer(args: string[], r: { code: number; stdout: string; stderr: string }, root: string): GitActionResult {
  afterMutation(root);
  if (r.code !== 0) return { ok: false, error: r.stderr.trim() || r.stdout.trim() || `git ${args[0]} failed`, output: (r.stdout + r.stderr).trim() };
  return { ok: true, output: (r.stdout + r.stderr).trim() };
}

export async function stage(rootIn: string, rels: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const v = validRels(root, rels); if (!v || !v.length) return { ok: false, error: "no valid paths" };
  return await runAsync(root, ["add", "-A", "--", ...v]);
}

export async function unstage(rootIn: string, rels: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const v = validRels(root, rels); if (!v || !v.length) return { ok: false, error: "no valid paths" };
  // `restore --staged` handles the no-HEAD (empty repo) case gracefully.
  return await runAsync(root, ["reset", "-q", "--", ...v]);
}

export async function stageAll(rootIn: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  return await runAsync(root, ["add", "-A"]);
}

export async function unstageAll(rootIn: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  return await runAsync(root, ["reset", "-q", "HEAD", "--"]);
}

/** Discard working-tree changes for tracked paths, and delete untracked ones. */
export async function discard(rootIn: string, rels: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const v = validRels(root, rels); if (!v || !v.length) return { ok: false, error: "no valid paths" };
  // Split tracked vs untracked; restore the former, clean the latter.
  const tracked: string[] = [], others: string[] = [];
  for (const rel of v) {
    const known = (await gitAsync(root, ["ls-files", "--error-unmatch", "--", rel])).code === 0;
    (known ? tracked : others).push(rel);
  }
  if (tracked.length) {
    const r = await runAsync(root, ["restore", "--staged", "--worktree", "--", ...tracked]);
    if (!r.ok) return r;
  }
  if (others.length) {
    const r = await runAsync(root, ["clean", "-fd", "--", ...others]);
    if (!r.ok) return r;
  }
  return { ok: true, output: `discarded ${v.length} path(s)` };
}

/** Commit whatever is currently staged (the index). */
export async function commitStaged(rootIn: string, title: string, body: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!title.trim()) return { ok: false, error: "commit title required" };
  const staged = (await gitAsync(root, ["diff", "--cached", "--name-only"])).stdout.trim();
  if (!staged) return { ok: false, error: "nothing staged to commit" };
  const args = ["commit", "-m", title.trim()];
  if (body && body.trim()) args.push("-m", body.trim());
  const r = await runAsync(root, args);
  if (!r.ok) return r;
  const sha = (await gitAsync(root, ["rev-parse", "--short", "HEAD"])).stdout.trim();
  return { ok: true, output: `committed ${sha}` };
}

// Network ops — bounded and gated. pull is --ff-only to avoid surprise merges.

/** Branches the guardrails treat as shared — the default list, plus whatever
 *  the repo's own config says on top of it. Stored as a comma-joined config
 *  value (`git config agx.protectedbranches`), so a terminal user can see and
 *  edit it with plain git, and it travels with the repo, not the panel. */
export async function protectedBranches(rootIn: unknown): Promise<{ ok: boolean; branches?: string[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, error: "not a git repository root" };
  return { ok: true, branches: protectedList((await gitAsync(root, ["config", "--get", "agx.protectedbranches"])).stdout) };
}

/** Replace the protected list with exactly these names (main/master always
 *  survive — unprotecting the default trunk is the user shooting their own
 *  foot, and they can do it in a terminal if they really mean it). */
export async function setProtectedBranches(rootIn: unknown, namesIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const names = Array.isArray(namesIn)
    ? namesIn.filter((n): n is string => typeof n === "string" && validRef(n.trim()))
    : [];
  const joined = [...new Set(["main", "master", ...names.map((n) => n.trim())])].join(",");
  return await runAsync(root, ["config", "agx.protectedbranches", joined]);
}

/** Is this branch on the protected list? (List read fresh each call — the
 *  guard is a config read, not a cache that can go stale.) */
async function isProtected(root: string, branch: string): Promise<boolean> {
  return isProtectedBranch((await protectedBranches(root)).branches ?? [], branch);
}

export async function push(rootIn: string, optsIn?: { force?: boolean }): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const force = optsIn?.force === true;
  // The refspec is explicit: a bare `git push` reads push.default and can
  // resolve to nothing ("src refspec main does not match any") or to more
  // than one branch. "Push the current branch to its own upstream" is the
  // only reading this panel ever means.
  const branch = (await gitAsync(root, ["symbolic-ref", "--short", "HEAD"])).stdout.trim();
  const remote = (await gitAsync(root, ["config", "--get", `branch.${branch}.remote`])).stdout.trim() || "origin";
  if (!branch) return { ok: false, error: "not on a branch (detached HEAD) — nothing to push" };
  // A force-push from the panel is ALWAYS --force-with-lease: it refuses to
  // overwrite a remote that has moved since the last fetch, which is the
  // only thing that protects the work of whoever else shares the branch.
  // Plain `--force` is what "a colleague's push got clobbered" is made of,
  // and no panel button is worth that.
  return runAsync(root, force ? ["push", "--force-with-lease", remote, branch] : ["push", remote, branch]);
}
export async function pull(rootIn: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  // Dirty tree + --ff-only fails; auto-stash makes the pull go through and
  // restores the changes after, or leaves them safely stashed on conflict.
  return withAutoStashAsync(root, () => runAsync(root, ["pull", "--ff-only"]));
}
/**
 * Keep ahead/behind honest, in the background.
 *
 * `git status` and `for-each-ref` compare HEAD against the *local* `origin/*`
 * refs, which only move when something fetches. Without this the counts are as
 * old as the last manual fetch — which is why a branch could sit 500 commits
 * behind its upstream and the panel would cheerfully show nothing at all.
 * lazygit solves it the same way (`git.autoFetch`, 60s).
 *
 * Three things this must never do, all of which rule out reusing fetch():
 *   * Block. fetch() is spawnSync, and this server is single-threaded — one
 *     stalled network call would freeze every other request for its timeout.
 *   * Prompt. A repo whose credentials expired would otherwise hang on a
 *     terminal password prompt no one can answer, once a minute, forever.
 *     GIT_TERMINAL_PROMPT=0 and an empty GIT_ASKPASS turn that into a fast
 *     failure; SSH_ASKPASS_REQUIRE covers the ssh path.
 *   * Complain. Being offline is the normal state of a laptop, not an error
 *     worth logging every minute.
 *
 * Only the open project is fetched — never a sweep of the machine. Its linked
 * worktrees come along for free: they share one object store and one set of
 * remote refs, so a single fetch updates the counts for all of them.
 */
const AUTO_FETCH_MS = Number(process.env.AGENTGLASS_AUTOFETCH_SECONDS ?? 60) * 1000;
/** How long a background fetch may run before we take it to be hung. Generous
 *  on purpose — see the note where it is used. */
const AUTO_FETCH_CEILING_MS = 10 * 60_000;
/**
 * Every fetch this app runs, and the flags it may never lose.
 *
 * Exported so a test can hold `--atomic` in place. It is one word standing
 * between an interrupted fetch and a repository that has to be repaired by
 * hand — the kind of thing that gets dropped in a refactor by someone tidying
 * "redundant" flags, on the reasonable-sounding grounds that fetches normally
 * finish.
 */
export const FETCH_ARGV = ["fetch", "--prune", "--atomic"] as const;
/**
 * One fetch per remote. `--atomic` refuses `--all` the moment a repository has
 * two remotes ("can only be used when fetching from one remote"), and the
 * auto-fetch swallows stderr, so such a repository silently never refreshed.
 * Atomic per remote keeps the all-or-nothing guarantee on each one.
 */
const argvsOf = (remotes: string): string[][] =>
  remotes.split("\n").map((r) => r.trim()).filter(Boolean).map((r) => [...FETCH_ARGV, r]);
export async function fetchArgvs(root: string): Promise<string[][]> {
  return argvsOf((await gitAsync(root, ["remote"])).stdout);
}
/** The auto-fetch's own read of the remotes: it runs on a timer over the open
 *  projects, and a synchronous spawn there freezes the terminal for as long as
 *  git takes. Same argv, awaited. */
async function fetchArgvsAsync(root: string): Promise<string[][]> {
  // The remote list lives in the config file, and in this worktree's own
  // config.worktree when extensions.worktreeConfig is on; while both are the
  // same, so is the list. Not watched: a file pulled in by include.path and
  // ~/.gitconfig. A remote added there is seen on the next .git/config change
  // or a server restart.
  const common = commonDirOf(root);
  const own = gitDir(root);
  const stamp = common && own
    ? `${await stampOf(join(common, "config"))}|${await stampOf(join(own, "config.worktree"))}`
    : null;
  const kept = remotesSeen.get(root);
  if (stamp && kept?.stamp === stamp) return argvsOf(kept.out);
  const r = await gitAsync(root, ["remote"]);
  if (stamp && r.code === 0) remotesSeen.set(root, { stamp, out: r.stdout });
  return argvsOf(r.stdout);
}

/*
 * The auto-fetch ran four git spawns per open project a minute: `git remote`,
 * a for-each-ref before the fetch, the fetch, a for-each-ref after. Each spawn
 * forks the ~1 GB server, and under memory pressure the fork alone held the
 * main thread in kernel_clone for 2.4 s (audit 17). Only the fetch can learn
 * something new; the other three are answered from disk when nothing moved.
 * Measured with a logging git, 5 projects, one window, idle: 22.5 spawns/min.
 */
const remotesSeen = new Map<string, { stamp: string; out: string }>();
const refsSeen = new Map<string, { stamp: string; refs: string }>();
/** The repository's common `.git`, where a linked worktree's refs and config live. Read from disk, no git. */
function commonDirOf(root: string): string | null {
  const g = gitDir(root);
  if (!g) return null;
  try { return resolve(g, readFileSync(join(g, "commondir"), "utf8").trim()); } catch { return g; }
}
const stampOf = async (p: string): Promise<string> => {
  try { const st = await stat(p); return `${st.mtimeMs}:${st.size}`; } catch { return "-"; }
};
/**
 * What moves when a remote-tracking ref moves: git writes a loose ref as a lock
 * file renamed over the old one (a new inode and mtime), deletes the file when
 * the ref goes, rewrites packed-refs whole, and appends to reftable's list.
 * Files, not directories: a fetch that changes nothing still makes and drops
 * lock files, so the directory's mtime moves every minute (measured), while
 * every ref file keeps its inode and mtime.
 */
const fileStamp = async (p: string): Promise<string> => {
  try { const st = await stat(p); return `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { return "-"; }
};
async function remoteRefsStamp(common: string): Promise<string> {
  const parts = [await fileStamp(join(common, "packed-refs")), await fileStamp(join(common, "reftable", "tables.list"))];
  const walk = async (d: string): Promise<void> => {
    let ents;
    try { ents = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else parts.push(`${p} ${await fileStamp(p)}`);
    }
  };
  await walk(join(common, "refs", "remotes"));
  return parts.join("\n");
}
/** `remoteRefsAsync`, but a stamp that has not moved since the last read answers from memory. */
async function remoteRefsKept(root: string): Promise<string> {
  const common = commonDirOf(root);
  if (!common) return remoteRefsAsync(root);
  // Stamp first, read second: a ref that moves in between makes the next stamp differ, never a stale hit.
  const stamp = await remoteRefsStamp(common);
  const kept = refsSeen.get(root);
  if (kept?.stamp === stamp) return kept.refs;
  const refs = await remoteRefsAsync(root);
  refsSeen.set(root, { stamp, refs });
  return refs;
}
let fetching = false;
/**
 * Whether anybody is there to see the counts. Set by the server, which knows
 * its window sockets; unset (a test, a bare import) means "yes".
 *
 * A server with no window open fetched every project once a minute for nobody
 * (1 fetch and 2 for-each-ref spawns a minute measured with no client), and the
 * counts it refreshed were re-read by nobody. The tick is skipped, and the
 * first window to connect after a skipped tick fetches at once
 * (`autoFetchWhenSomeoneComes`), so the first look is not a minute stale.
 * The ceiling: the server cannot tell a focused window from one on a second
 * monitor, so an open window keeps the minute clock.
 */
let anyoneWatching: () => boolean = () => true;
let skippedForNobody = false;
export function setAutoFetchAudience(fn: () => boolean): void { anyoneWatching = fn; }
export function autoFetchWhenSomeoneComes(): void {
  if (!skippedForNobody) return;
  skippedForNobody = false;
  void autoFetchOnce();
}

async function autoFetchOnce(): Promise<void> {
  // Overlapping fetches would pile up on a slow remote; one in flight is enough.
  if (fetching) return;
  if (!anyoneWatching()) { skippedForNobody = true; return; }
  // Unscoped means "the whole machine", and fetching every repo on the machine
  // once a minute is exactly the cost this feature must not have. Several open
  // projects are fetched one after another, never at once: the ceiling below
  // is per fetch, and a slow remote should not have company.
  const open = workspaceRoots();
  const tops = await Promise.all(open.map((r) => repoRootAsync(r)));
  // One fetch per repository, not per open checkout: every worktree of a repo
  // shares its remotes and remote refs, so a second fetch learns nothing. Two
  // open paths in one repo, or ten worktrees, were each fetched every minute
  // (36 fetches in 2 min measured on the live app).
  const byRepo = new Map<string, string[]>();
  for (let i = 0; i < open.length; i++) {
    if (!tops[i]) continue;
    const top = String(tops[i]);
    const key = commonDirOf(top) ?? top;
    const at = byRepo.get(key);
    if (at) at.push(open[i]!); else byRepo.set(key, [open[i]!]);
  }
  if (!byRepo.size) return;
  fetching = true;
  try {
    for (const roots of byRepo.values()) await fetchOne(roots[0]!, roots.slice(1));
  } finally {
    fetching = false;
  }
}

/** `also`: other open checkouts of the same repository; what the fetch moved is theirs too. */
async function fetchOne(root: string, also: string[] = []): Promise<void> {
  try {
    // What the remote refs point at, before and after. Invalidating on every
    // tick regardless is what broke squash detection outright: the sweep that
    // recognises squash- and rebase-merged branches takes tens of seconds on a
    // large repo, and this ran every 60s and cleared its "already swept" mark
    // each time — so on a 38-branch repo the sweep NEVER finished, the panel
    // sat on "still checking for squash merges…" permanently, and not one
    // squash-merged branch was ever recognised. Most fetches change nothing.
    const refsOf = () => remoteRefsKept(root);
    const before = await refsOf();
    // --atomic, and this is the important word in the line.
    //
    // Without it, `git fetch` updates remote-tracking refs one at a time, and a
    // fetch killed part-way leaves the ones it was mid-write on as ZERO-BYTE
    // files. Git then cannot even resolve them to delete them ("reference
    // broken"), and — worse — the repository starts claiming to have objects it
    // does not, so the next fetch negotiates from a lie and the server answers
    // "did not send all necessary objects". Every fetch, pull and sync fails
    // until someone finds and removes the empty files by hand.
    //
    // That is not hypothetical. On a repo with 852 remote branches this timer
    // killed the fetch EVERY time — it cannot finish in twenty seconds — and it
    // left seven broken refs written inside the same millisecond, on a
    // repository shared with a team. With --atomic the refs move in one
    // transaction: all of them or none, whatever happens to the process.
    // One process per remote: --atomic does not combine with --all (see fetchArgvs).
    const reached: string[] = []; // a remote that failed was not fetched, whatever the tooltip says
    for (const argv of await fetchArgvsAsync(root)) {
      // Started by the spawn broker (broker/brokerRun.ts): a fork of the big server was the freeze.
      const run = runChild(["git", "-C", root, ...argv, "--quiet"], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" },
        timeoutMs: AUTO_FETCH_CEILING_MS,
        maxBytes: 64 * 1024,
      });
      // A backstop for a wedged process, not a routine deadline.
      //
      // Twenty seconds was chosen as "a fetch should be quick", which is true of
      // small repos and false of the ones this feature matters most on. Nothing
      // needed that deadline: `fetching` above already stops fetches piling up, so
      // a slow one costs a skipped tick and nothing else. The ceiling now only
      // exists to release a process that has genuinely hung, and it is far beyond
      // any honest fetch.
      //
      // SIGTERM rather than a kill: it gives git the chance to unwind its ref
      // transaction rather than being shot between two writes.
      // The limit above ends it with SIGTERM, in the broker or here.
      if ((await run).code === 0) reached.push(argv[argv.length - 1]!);
    }
    // A fetch that MOVED origin/* changes what "merged into the trunk" means.
    // One that moved nothing changes nothing, and must not throw away work.
    const after = await refsOf();
    for (const r of [root, ...also]) {
      if (after !== before) invalidateMerged(r);
      if (reached.length) recordFetch(r, reached, newRefs(before, after));
    }
  } catch {
    // Offline, no remote, no credentials — all ordinary. The counts simply stay
    // where they were, which is the same as the old behaviour.
  }
}

export function startAutoFetch(): void {
  if (AUTO_FETCH_MS <= 0) return; // AGENTGLASS_AUTOFETCH_SECONDS=0 turns it off
  setIntervalAs("git auto-fetch sweep", () => {
    // Finished at once: the label covers only the synchronous start of the pass. Left open, any stall in the
    // next seconds was filed under "auto-fetch" whoever caused it.
    const mark = entered("auto-fetch");
    try { void autoFetchOnce(); } finally { finished(mark); }
  }, AUTO_FETCH_MS).unref?.();
  autoFetchOnce(); // don't make the first minute a lie
}

/**
 * The last fetch per repository root, in memory: when, which remotes, how many
 * remote refs moved. Capped at 50 roots; a Map iterates in insertion order, so
 * the first key is the oldest write. A restart forgets it, and the tooltip that
 * reads it omits the line when unknown.
 */
const LAST_FETCH_CAP = 50;
const LAST_FETCH_MERGE_MS = 120_000;
const lastFetches = new Map<string, GitLastFetch>();
function recordFetch(root: string, remotes: string[], news: number): void {
  // The header fetches remote by remote, so each call is one leg of a single
  // "fetch all": a record under two minutes old is merged, otherwise the last
  // remote would overwrite the earlier ones in the tooltip and in the news count.
  const prev = lastFetches.get(root);
  const now = Date.now();
  lastFetches.delete(root); // a re-write is the newest again
  lastFetches.set(root, prev && now - prev.at < LAST_FETCH_MERGE_MS
    ? { at: now, remotes: [...new Set([...prev.remotes, ...remotes])], news: prev.news + news }
    : { at: now, remotes, news });
  while (lastFetches.size > LAST_FETCH_CAP) lastFetches.delete(lastFetches.keys().next().value as string);
}
export async function lastFetch(rootIn: unknown): Promise<GitLastFetch | null> {
  const root = await repoRootAsync(rootIn);
  return (root && lastFetches.get(root)) || null;
}
/** Remote refs that exist after but not before: new branches and moved tips. origin/HEAD is a symref that moves with its branch, so it is not a second one. */
const newRefs = (before: string, after: string): number => {
  const seen = new Set(before.split("\n"));
  return after.split("\n").filter((l) => l && !seen.has(l) && !l.endsWith("/HEAD")).length;
};
const remoteRefs = async (root: string) => (await gitAsync(root, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes"])).stdout;
/** Awaited twin for the auto-fetch, which runs this twice a tick on the timer. */
const remoteRefsAsync = async (root: string) =>
  (await gitAsync(root, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes"])).stdout;

export async function fetch(rootIn: string, remote?: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  // With no remote, --atomic answers "can only be used when fetching from one remote".
  if (!(await gitAsync(root, ["remote"])).stdout.trim()) return { ok: false, error: "no remote is configured for this repository" };
  let argvs = await fetchArgvs(root);
  if (remote) {
    // A name is taken only if `git remote` lists it, which also keeps a name
    // that starts with `-` from ever reaching git as an option.
    argvs = argvs.filter((a) => a[a.length - 1] === remote);
    if (!argvs.length) return { ok: false, error: `no such remote: ${remote}` };
  }
  let last: GitActionResult = { ok: true } as GitActionResult;
  const before = await remoteRefs(root);
  for (const argv of argvs) { last = await runAsync(root, argv); if (!last.ok) return last; }
  recordFetch(root, argvs.map((a) => a[a.length - 1]), newRefs(before, await remoteRefs(root)));
  return last;
}

/**
 * Commits between each of the newest 20 tags and HEAD, for the range picker,
 * plus the whole history for "the first commit". One rev-list per tag, run
 * together: 21 spawns once per opening of the picker, not on a poll.
 */
export async function rangeCounts(rootIn: unknown): Promise<GitRangeCounts> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { tags: [], root: 0 };
  const count = async (range: string) => {
    const r = await gitAsync(root, ["rev-list", "--count", "--end-of-options", range]);
    return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  };
  const r = await gitAsync(root, ["for-each-ref", "--sort=-creatordate", "--count=20", "refs/tags", `--format=%(refname:short)${US}%(creatordate:unix)`]);
  const named = r.stdout.split("\n").filter(Boolean).map((l) => { const [name, t] = l.split(US); return { name, at: t ? Number(t) * 1000 : null }; });
  const [tagCounts, total] = await Promise.all([Promise.all(named.map((t) => count(`${t.name}..HEAD`))), count("HEAD")]);
  return { tags: named.map((t, i) => ({ name: t.name, count: tagCounts[i], at: t.at })), root: total };
}

// --- branches / log / stash --------------------------------------------------
const US = "\x1f"; // field separator
const RS = "\x1e"; // record separator (same convention as gitinsights)
const validRef = (n: string) => typeof n === "string" && /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]+$/.test(n) && !n.endsWith("/") && !n.endsWith(".lock");
const validHash = (h: string) => typeof h === "string" && /^[0-9a-fA-F]{4,40}$/.test(h);

/**
 * The repository's trunk — what "was this merged?" has to be asked against.
 *
 * `git branch -d` asks whether a branch is merged into **HEAD**, which is the
 * wrong question the moment you work in worktrees: opened on a ticket branch,
 * every merged PR looks unmerged, because it was merged into master and master
 * isn't what you have checked out. The honest question is always "is it in the
 * trunk", so we have to name the trunk ourselves.
 *
 * `origin/HEAD` is the remote's own answer and survives a repo whose default is
 * neither `main` nor `master`. It's only a local symref though, so it can be
 * missing on a clone made with `--single-branch`; the fallbacks cover that.
 */
/**
 * The repo's trunk, cached hard AND single-flighted.
 *
 * The lookup is up to five sequential spawns (first match wins), and it moves
 * only when `origin/HEAD` is repointed or `main`/`master` is created — never on
 * a poll. Yet baseOf asks it once per checkout, so `worktreesWithState` on a
 * seventeen-worktree repo re-resolved the SAME trunk seventeen times a poll: the
 * fan-out that pinned the spawn pool with dozens queued behind the PTY.
 *
 * A plain TTL cache alone would not have helped the first poll, because those
 * seventeen calls are launched together (one `Promise.all`) and every one of
 * them misses an empty cache before any has filled it. So this is single-flighted
 * too: the first caller for a root does the lookup and the other sixteen share
 * its promise — one resolution, seventeen readers — and every caller for the next
 * minute reads the cache. Cleared by invalidateMerged (every write) and by a
 * fetch that actually moved refs, so a genuine trunk change still surfaces.
 */
const DEFAULT_BRANCH_TTL_MS = 60_000;
const defaultBranchCache = new Map<string, { at: number; branch: string | null }>();
const defaultBranchInflight = new Map<string, Promise<string | null>>();

async function computeDefaultBranch(root: string): Promise<string | null> {
  const sym = (await gitAsync(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).stdout.trim();
  if (sym) return sym;
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", ref])).code === 0) return ref;
  }
  return null;
}

// Awaited: reached from branchInfo (/git/tree) and from baseOf, and baseOf is
// asked once per checkout by the worktrees sweep — so left uncached this was up
// to five spawns × seventeen worktrees on a single poll.
export async function defaultBranch(root: string): Promise<string | null> {
  const hit = defaultBranchCache.get(root);
  if (hit && Date.now() - hit.at < DEFAULT_BRANCH_TTL_MS) return hit.branch;
  const flying = defaultBranchInflight.get(root);
  if (flying) return flying;
  const p = (async () => {
    try {
      const branch = await computeDefaultBranch(root);
      if (defaultBranchCache.size > 200) defaultBranchCache.clear();
      defaultBranchCache.set(root, { at: Date.now(), branch });
      return branch;
    } finally {
      defaultBranchInflight.delete(root);
    }
  })();
  defaultBranchInflight.set(root, p);
  return p;
}

/**
 * Branch names already contained in `ref` — one call, not one per branch.
 *
 * Cached, and it has to be: `--merged` walks history for every branch in the
 * repo, which on a real one (57 branches, a few hundred thousand commits)
 * measures 819ms. The branches view polls every 2.5s, so computing it live
 * spent a third of every cycle answering a question whose answer only changes
 * when something merges, rebases or fetches — none of which happen twice a
 * second. Uncached, this alone took /git/branches from 90ms to 908ms.
 *
 * The TTL is the staleness anyone can perceive: merge a branch and it stops
 * being marked deletable up to half a minute later, which is invisible next to
 * the panel being usable.
 */
const MERGED_TTL_MS = 30_000;
const mergedCache = new Map<string, { at: number; set: Set<string> }>();

/**
 * Was this branch squash-merged into `ref`?
 *
 * `--merged` only knows ancestry, and a squash merge destroys it: the PR lands
 * as one new commit with a new hash, so the branch tip never becomes an
 * ancestor of the trunk. Every branch merged through the GitHub button is
 * therefore "unmerged" by that test — which is most of them here, and which is
 * why the panel dead-ended on "not fully merged" for work already in main.
 *
 * The test that survives the rewrite is by content, not ancestry: replay the
 * branch's whole diff as a single commit on top of the merge base, then ask
 * `git cherry` whether the trunk already holds an equivalent patch. That is
 * exactly the shape a squash merge produces, so the patch-ids match; a leading
 * `-` means "already upstream".
 *
 * `commit-tree` leaves one dangling commit behind. It's unreferenced and the
 * next gc collects it — the standard price for this probe.
 *
 * False, never a throw, when the two share no history: this repo has unrelated
 * histories in it, and "no merge base" means there is nothing to compare, not
 * that the work is safe to delete.
 */
async function isSquashMerged(root: string, ref: string, name: string): Promise<boolean> {
  const base = await gitAsync(root, ["merge-base", ref, name]);
  const mergeBase = base.stdout.trim();
  if (base.code !== 0 || !mergeBase) return false;
  const tree = (await gitAsync(root, ["rev-parse", `${name}^{tree}`])).stdout.trim();
  if (!tree) return false;
  // A branch holding nothing the base didn't already have has no patch to find,
  // and would otherwise look "merged" on the strength of an empty diff.
  if (tree === (await gitAsync(root, ["rev-parse", `${mergeBase}^{tree}`])).stdout.trim()) return false;
  const dangling = await gitAsync(root, ["commit-tree", tree, "-p", mergeBase, "-m", "_"]);
  if (dangling.code !== 0) return false;
  const cherry = await gitAsync(root, ["cherry", ref, dangling.stdout.trim()]);
  return cherry.code === 0 && cherry.stdout.trim().startsWith("-");
}

/**
 * Was this branch rebase-merged into `ref` — replayed commit by commit?
 *
 * Neither check above can see that shape. Ancestry can't, because the replay
 * gives every commit a new hash. And the squash probe can't either: it asks
 * about ONE commit carrying the branch's whole diff, and that combined patch-id
 * matches nothing when the rebase left several separate commits upstream. A
 * branch merged this way reads as unmerged forever, on both tests at once.
 *
 * `git cherry` is the check shaped for it — patch-ids compared per commit, with
 * a leading `-` on the ones already upstream. Every line a `-` means every
 * commit this branch adds is in the trunk already under a different hash.
 *
 * One spawn, against the squash probe's five, so it goes first.
 *
 * Empty output is not an answer, and must not be read as one. It means there
 * are no non-merge commits ahead: either an ancestor, which `--merged` has
 * already said, or a branch whose only commits ahead are merges — and a merge
 * can carry conflict resolutions that exist nowhere else. This can't vouch for
 * those, so it declines and leaves the branch its confirmation.
 *
 * Where it stops, precisely: `git cherry` skips merge commits, so a branch that
 * pulled the trunk in and hand-resolved a conflict into content living nowhere
 * else is the one thing a clean run of dashes can still miss. Reaching this
 * code at all means the remote branch is gone — the PR closed, taking that
 * resolution upstream with it — so the gap is narrow enough to be worth the
 * branches it frees. It is the only gap.
 */
async function isRebaseMerged(root: string, ref: string, name: string): Promise<boolean> {
  const r = await gitAsync(root, ["cherry", ref, name]);
  if (r.code !== 0) return false;
  const lines = r.stdout.split("\n").filter(Boolean);
  return lines.length > 0 && lines.every((l) => l.startsWith("-"));
}

/**
 * Up to five spawns per branch, so this can't run over every branch of a big
 * repo on a 2.5s poll. The branches anyone is actually trying to delete are the
 * recent ones, so probe those and leave the tail to the ancestry answer. A
 * branch past the cap reads as unmerged, which is the safe direction to be
 * wrong in: it keeps its confirmation prompt instead of losing it.
 */
const PROBE_MAX = 20;

/** How long a completed sweep is trusted. Far longer than the ancestry TTL
 *  because it costs several spawns per branch: re-running it every 30s burns a
 *  second of CPU to learn nothing, and anything that could change the answer
 *  calls invalidateMerged() anyway. */
const PROBE_TTL_MS = 5 * 60_000;
/** Keys whose sweep has finished, and when. Separate from mergedCache so the
 *  cheap ancestry answer can keep refreshing on its own clock. */
const probedAt = new Map<string, number>();
/** Keys with a sweep in flight, so a burst of polls starts one, not ten. */
const probeRunning = new Set<string>();

/**
 * What the sweep proved, and the tip it proved it at: key → branch → sha.
 *
 * The sweep fills the Set the cache entry holds, in place. That works right up
 * until MERGED_TTL_MS expires and mergedInto() builds a *new* Set from ancestry
 * alone — and the sweep will not refill it, because PROBE_TTL_MS is ten times
 * longer and its "swept recently" stamp turns the next call into a no-op. So
 * every squash- and rebase-merged branch was recognised for thirty seconds out
 * of every five minutes, and read "not merged — kept" for the other four and a
 * half. This is what makes a verdict outlive the Set it was written into.
 *
 * Keyed by tip sha, because a branch that has moved since is a branch carrying
 * commits nobody has checked — and the button behind this answer is `branch -D`.
 */
const probeMemo = new Map<string, Map<string, string>>();

/** Every local branch and the commit it points at, newest first — one spawn. */
async function branchTips(root: string): Promise<Map<string, string>> {
  const r = await gitAsync(root, ["for-each-ref", "--sort=-committerdate", "refs/heads", `--format=%(refname:short)${US}%(objectname)`]);
  const out = new Map<string, string>();
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [name, sha] = line.split(US);
    if (name && sha) out.set(name, sha);
  }
  return out;
}

/** Re-apply the sweep's verdicts to a freshly built ancestry set, forgetting
 *  any whose branch has since moved or gone. Costs a spawn, and only when there
 *  is something to re-apply. */
async function applyMemo(root: string, key: string, set: Set<string>): Promise<void> {
  const memo = probeMemo.get(key);
  if (!memo?.size) return;
  const tips = await branchTips(root);
  for (const [name, sha] of memo) {
    if (tips.get(name) === sha) set.add(name);
    else memo.delete(name);
  }
}

/** The key every merged-set cache is filed under: one repo, one trunk.
 *
 *  `\u0000` rather than a raw NUL byte: written literally it makes the whole
 *  file `data` to grep, which then skips it silently — you get no matches and
 *  no warning. Same separator, same keys, still greppable. Written once here
 *  rather than at each use, so `sweepInFlight` cannot drift from the key the
 *  sweep is actually filed under and answer "no sweep is running" forever. */
const mergedKey = (root: string, ref: string) => `${root}\u0000${ref}`;

async function mergedInto(root: string, ref: string): Promise<Set<string>> {
  const key = mergedKey(root, ref);
  const hit = mergedCache.get(key);
  if (hit && Date.now() - hit.at < MERGED_TTL_MS) return hit.set;
  // 644ms on a repo with a long history — the single most expensive call in
  // this endpoint, and cached, so it is paid on a miss and then not again until
  // a ref moves. Awaited so that miss costs wall clock rather than a terminal.
  const r = await gitAsync(root, ["for-each-ref", "--merged", ref, "refs/heads", "--format=%(refname:short)"]);
  const set = new Set(r.stdout.split("\n").filter(Boolean));
  /*
   * The cheap half of the same question, and it removes most of the expensive
   * one. Measured on a 52-branch repository, both read-only:
   *
   *   20 `git cherry` probes (one sweep)          10327ms
   *   1 `rev-list --branches --not --remotes`       194ms
   *
   * 53× apart, and the single command answers for EVERY branch rather than the
   * twenty the sweep budget reaches. A branch is clean exactly when its tip is
   * absent from that walk — an ancestor cannot be missing from a remote that
   * has the tip. What is left for the probes is the narrow case this cannot
   * see: a branch whose commits were squashed and whose local copy was never
   * pushed anywhere.
   *
   * It also fixes the answer, not only the cost: work integrated through an
   * epic branch was reported "not merged" because only the trunk was asked.
   */
  for (const name of await mergedAnywhere(root, ref)) set.add(name);
  await applyMemo(root, key, set);
  mergedCache.set(key, { at: Date.now(), set });
  sweepProbes(root, ref, key, set);
  return set;
}


/**
 * Every branch whose commits already exist on the trunk, local or remote.
 *
 * "Somewhere on the remote" was the first version and it was wrong: a branch
 * pushed to its own `origin/<name>` and never merged has its tip on a remote,
 * so it read "merged" and the dialog said its commits were already in
 * origin/main. The walk now subtracts only the trunk and its remote copies, so
 * a branch is clean exactly when the trunk holds its tip.
 *
 * One walk for all of them — see the numbers where this is called. `gitAsync`
 * rather than `git`, because `git` is spawnSync and this server has one thread:
 * a blocking spawn here is the terminal sockets and the docked console stopping
 * with it, which is exactly what a per-branch version of this did before it was
 * reverted.
 *
 * Cached on the same clock as the ancestry answer it extends.
 */
async function mergedAnywhere(root: string, trunk: string): Promise<Set<string>> {
  const key = `${root}\u0000anywhere\u0000${trunk}`;
  const hit = anywhereCache.get(key);
  if (hit && Date.now() - hit.at < MERGED_TTL_MS) return hit.set;
  // `trunk` is a ref name as defaultBranch() spells it: `origin/main` or `main`.
  // Either way the trunk is the local branch AND its remote copies.
  const onRemote = (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${trunk}`])).code === 0;
  const short = onRemote ? trunk.slice(trunk.indexOf("/") + 1) : trunk;
  const trunkRefs = await gitAsync(root, ["for-each-ref", "--format=%(refname)", `refs/heads/${short}`, `refs/remotes/*/${short}`]);
  const stop = trunkRefs.stdout.split("\n").filter(Boolean);
  const set = new Set<string>();
  // No trunk ref at all: nothing to subtract, so nothing may be called merged.
  if (!stop.length) return set;
  const [tips, loose] = await Promise.all([
    gitAsync(root, ["for-each-ref", "refs/heads", `--format=%(refname:short)${US}%(objectname)`]),
    gitAsync(root, ["rev-list", "--branches", "--not", ...stop]),
  ]);
  const off = new Set(loose.stdout.split("\n").filter(Boolean));
  for (const line of tips.stdout.split("\n")) {
    if (!line) continue;
    const [name, sha] = line.split(US);
    if (name && sha && !off.has(sha)) set.add(name);
  }
  anywhereCache.set(key, { at: Date.now(), set });
  return set;
}

/** Same clock as the ancestry answer it extends. */
const anywhereCache = new Map<string, { at: number; set: Set<string> }>();

/**
 * Recover the merges ancestry can't see — squashed and rebased — off the
 * request path.
 *
 * This used to run inline, and it is what made the Branches tab take five
 * seconds on a 44-branch repo (measured: 4.95s cold against a 30s TTL, which
 * guaranteed you met the cold path constantly; 130ms warm). Each probe is ~5
 * git spawns, up to twenty of them, all before the response could be written.
 *
 * None of that has to happen before the list is shown. Ancestry — one spawn —
 * already answers for most branches, and `mergedIntoTrunk` is allowed to be
 * absent: the UI reads that as "we don't know" and keeps the delete
 * confirmation, which is the safe direction to be wrong in. So the list goes
 * out immediately and the sweep fills the very Set the cache entry holds, in
 * place, and records each verdict in probeMemo, which is what carries it past
 * the moment that Set is thrown away and rebuilt.
 *
 * Filling the Set is not enough on its own, and that was the bug: the answer
 * this endpoint serves is a JSON string cached against a fingerprint of every
 * ref, so it is only rebuilt when a ref MOVES. A sweep moves no refs. On a
 * repository nobody is committing to, which is exactly the repository you sit
 * down to tidy, the pre-sweep answer was served forever, and a branch whose PR
 * was squash-merged read "not merged, kept" until something unrelated happened
 * to move a ref. Measured on this repo: a branch merged 17 hours earlier, still
 * reported unmerged, two forced fingerprint changes needed to see the truth.
 *
 * So a sweep that changes a verdict says so. The hook clears that cached body
 * and nudges the clients, which is the one thing the sweep could not do for
 * itself. Fired once, when the sweep finishes, and only when it actually proved
 * something: a sweep that learns nothing must not cost a rebuild.
 *
 * Newest first: that's the order for-each-ref gives with this sort, and the
 * order that spends the probe budget where deletes actually happen.
 */
function sweepProbes(root: string, ref: string, key: string, set: Set<string>): void {
  if (probeRunning.has(key)) return;
  const done = probedAt.get(key);
  if (done && Date.now() - done < PROBE_TTL_MS) return;
  probeRunning.add(key);

  // One branch per tick, not the whole sweep in one.
  //
  // `git()` is spawnSync, so moving the loop into a timeout does not stop it
  // blocking — it only chooses a different victim. Measured: the first request
  // dropped from 4.9s to 0.8s, and the *next* one paid 3.3s instead, because it
  // arrived while the twenty probes were still running on the one thread.
  //
  // Yielding between probes bounds that to a single probe (~150ms) instead of
  // the whole sweep, so the panel stays responsive while it fills in behind.
  let idx = 0;
  let probes = 0;
  let started = false;
  let proved = 0;
  let all: [string, string][] = [];
  const finish = () => {
    probeRunning.delete(key);
    // Only when the sweep changed the answer. Announcing an empty sweep would
    // invalidate a cached response and wake every open panel to redraw the
    // identical list, on a five-minute clock, forever.
    if (proved) { try { onMergedVerdicts?.(root); } catch { /* a listener must not break the sweep */ } }
  };
  const step = async () => {
    try {
      if (!started) { all = [...await branchTips(root)]; started = true; }
      while (idx < all.length) {
        const [name, sha] = all[idx++]!;
        if (set.has(name)) continue;
        if (probes++ >= PROBE_MAX) { idx = all.length; break; }
        // Cheapest test first: one spawn, and it answers for every branch the
        // trunk took by rebase. The squash probe's five only run when it can't.
        if (await isRebaseMerged(root, ref, name) || await isSquashMerged(root, ref, name)) {
          // Mutates the Set the cache entry already holds, so the next read
          // sees the fuller answer without another sweep — and the memo keeps
          // it once that Set expires.
          set.add(name);
          proved++;
          let memo = probeMemo.get(key);
          if (!memo) probeMemo.set(key, (memo = new Map()));
          memo.set(name, sha);
        }
        setTimeoutAs("git probe step", () => { void step(); }, 0); // one probe per turn of the loop
        return;
      }
      probedAt.set(key, Date.now());
      finish();
    } catch {
      // A failed sweep just leaves the ancestry answer standing.
      finish();
    }
  };
  setTimeoutAs("git probe step", () => { void step(); }, 0);
}

/**
 * Told when a sweep proved something ancestry could not see.
 *
 * A hook for the same reason `setGitChangeHook` is one: this module must not
 * import the HTTP layer. What the listener does with it (drop the cached
 * `/git/branches` body, nudge the clients) is the server's business, and both
 * of those are things only the server can do.
 */
let onMergedVerdicts: ((root: string) => void) | null = null;
export function setMergedVerdictHook(fn: ((root: string) => void) | null): void { onMergedVerdicts = fn; }

/**
 * Is a sweep still running for this root's trunk?
 *
 * A flag like this was tried once and removed, because it was asked from inside
 * `branches()`, which is the very call that schedules the sweep, so it always
 * answered yes and the label it drove never went away. Two things make it
 * honest now: a completed sweep is remembered for PROBE_TTL_MS, so this reads
 * false for minutes at a time; and the sweep now announces itself when it ends,
 * so whatever the flag explains stops being true on screen without a poll.
 *
 * The panel uses it for one thing only: not calling a branch "not merged"
 * while the check that could clear it is still running.
 */
export function sweepInFlight(root: string, ref: string): boolean {
  return probeRunning.has(mergedKey(root, ref));
}


/** Drop the cache after anything that can change what's merged, so the panel
 *  reflects your own action immediately rather than up to a TTL later. */
export function invalidateMerged(root?: string): void {
  /*
   * All four, always — the sweep stamp included, and that is deliberate even
   * though restarting the sweep is what used to make the fan run.
   *
   * The stamp has a far longer TTL than the ancestry entry, so clearing only
   * the latter would hand the rebuilt entry a "swept recently" mark and skip
   * the probe pass for minutes — exactly the window after a merge, when the
   * answer has just changed. There is a test for that, and it is describing a
   * bug somebody had.
   *
   * What made restarting expensive was that the sweep probed every branch:
   * 10.3s of `git cherry` on a 52-branch repository. It does not any more —
   * the walk (194ms, one command, every branch) fills the set first, and the
   * sweep skips everything already in it. What is left to probe is the narrow
   * case the walk cannot see: a squashed branch whose local copy never reached
   * a remote. On this machine that is a handful, not fifty.
   */
  // The trunk and per-branch base go with them: both are keyed off refs, which
  // is exactly what a write or a ref-moving fetch changed, and this is the one
  // path both of those reach.
  if (!root) {
    mergedCache.clear(); probedAt.clear(); probeMemo.clear(); anywhereCache.clear();
    defaultBranchCache.clear(); baseCache.clear(); publishedCache.clear();
    return;
  }
  const mine = `${root}\u0000`;
  for (const m of [mergedCache, probedAt, probeMemo, anywhereCache] as Map<string, unknown>[]) {
    for (const k of m.keys()) if (k.startsWith(mine)) m.delete(k);
  }
  // `mine` (root + separator) is the prefix of the per-branch base keys too.
  defaultBranchCache.delete(root);
  publishedCache.delete(root);
  for (const k of baseCache.keys()) if (k.startsWith(mine)) baseCache.delete(k);
}


export async function branches(rootIn: unknown): Promise<{ current: string; branches: GitBranch[]; trunk: string | null; checking: boolean }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { current: "", branches: [], trunk: null, checking: false };
  const base = `%(refname:short)${US}%(HEAD)${US}%(upstream:short)${US}%(upstream:track)${US}%(committerdate:relative)${US}%(contents:subject)${US}%(authorname)`;
  // The ref list and the trunk lookup are independent; run them together and
  // off the loop (this recomputes on /git/branches whenever a ref moves).
  const listWith = (fmt: string) => gitAsync(root, ["for-each-ref", "--sort=-committerdate", "refs/heads", `--format=${fmt}`]);
  const [first, trunk] = await Promise.all([listWith(base), defaultBranch(root)]);
  // Commits only here / only on the trunk, per branch. `%(ahead-behind:)` is
  // git 2.41+; an older git refuses the format, and the list then goes out
  // without the numbers rather than not at all.
  let r = first;
  let drift = false;
  if (trunk) {
    const withDrift = await listWith(`${base}${US}%(ahead-behind:${trunk})`);
    if (withDrift.code === 0) { r = withDrift; drift = true; }
  }
  const merged = trunk ? await mergedInto(root, trunk) : null;
  const list: GitBranch[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [name, head, upstream, track, date, subject, author, ab] = line.split(US);
    const [aheadTrunk, behindTrunk] = drift && ab ? ab.split(" ").map(Number) : [];
    list.push({
      name, current: head === "*", upstream: upstream || null, track: track || "",
      date: date || "", subject: subject || "",
      ...(author ? { author } : {}),
      ...(Number.isFinite(aheadTrunk) && Number.isFinite(behindTrunk) ? { aheadTrunk, behindTrunk } : {}),
      // Undefined rather than false when there's no trunk to compare against —
      // "we don't know" and "not merged" must not look the same to the UI.
      ...(merged ? { mergedIntoTrunk: merged.has(name) } : {}),
    });
  }
  // A "still sweeping" flag lived here once and was taken out, because
  // mergedInto() above is what schedules the sweep: asked immediately after
  // switching it on, it always answered yes, and the label it drove never went
  // away. What was missing then was the other half: nothing ever told the
  // panel the sweep had finished, so the flag had no end and the count it
  // qualified never settled on screen either.
  //
  // Both halves exist now. The sweep announces itself when it proves something
  // (setMergedVerdictHook), and a finished sweep is remembered for
  // PROBE_TTL_MS, so this reads false for minutes at a time rather than always.
  // It says one thing: "not merged" is not the final answer yet. The panel uses
  // it for exactly that and nothing else.
  return { current: await currentBranch(root), branches: list, trunk, checking: trunk ? sweepInFlight(root, trunk) : false };
}

// lazygit-style branch ops
export async function mergeBranch(rootIn: string, name: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name)) return { ok: false, error: "invalid branch name" };
  return await runAsync(root, ["merge", "--no-edit", name]);
}
export async function rebaseBranch(rootIn: string, name: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name)) return { ok: false, error: "invalid branch name" };
  return await runAsync(root, ["rebase", name]);
}
export async function renameBranch(rootIn: string, name: string, to: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name) || !validRef(to)) return { ok: false, error: "invalid branch name" };
  if (await isProtected(root, name)) return { ok: false, error: `${name} is protected — unprotect it in the Branches tab to rename it` };
  return await runAsync(root, ["branch", "-m", name, to]);
}
/** Hard-reset a protected branch: refused unless `force` — the escape hatch
 *  the reflog's own "reset here" uses (that path already double-confirms). */
export async function resetTo(rootIn: string, ref: string, mode: "soft" | "mixed" | "hard", force = false): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validHash(ref) && !validRef(ref)) return { ok: false, error: "invalid ref" };
  if (!["soft", "mixed", "hard"].includes(mode)) return { ok: false, error: "invalid reset mode" };
  // Hard resetting a protected branch rewrites its history — the same act a
  // force-push then ships. The guardrails refuse the act outright; an
  // unprotect in the Branches tab is the way around it, not a louder confirm.
  if (mode === "hard" && !force) {
    const branch = (await gitAsync(root, ["symbolic-ref", "--short", "HEAD"])).stdout.trim();
    if (await isProtected(root, branch)) return { ok: false, error: `${branch} is protected — unprotect it in the Branches tab to hard-reset it` };
  }
  return await runAsync(root, ["reset", `--${mode}`, ref]);
}

/**
 * Replay commits onto the current branch.
 *
 * One call for the whole set: `git cherry-pick h1 h2 h3` is a single sequencer
 * run, so a conflict pauses the whole thing mid-series instead of each commit
 * being an independent attempt that has to be undone before the next. The
 * existing conflict machinery already knows how to finish it — `treeState()`
 * reports `cherry-picking`, `mergeInfo()` names the two sides, and
 * `mergeContinue`/`mergeAbort` already branch on that state.
 *
 * Refuses to start while anything else is in progress: a repo mid-merge must
 * not begin a second sequencer run, and the message names the state so the
 * panel can point at the banner instead of making the user guess.
 */
export async function cherryPick(rootIn: string, hashesIn: unknown, noCommitIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const state = treeState(root);
  if (state !== "clean") return { ok: false, error: `this checkout is mid-${state.replace(/ing$/, "")} — finish or abandon it before cherry-picking` };
  // Hashes only, never refs: the sequencer resolves each argument itself, and
  // letting "HEAD" or a branch name through would replay something that moves
  // with the run it is part of.
  const hashes = Array.isArray(hashesIn) ? hashesIn.filter((h): h is string => validHash(h)) : [];
  if (!hashes.length) return { ok: false, error: "no valid commit hashes to cherry-pick" };
  const args = ["cherry-pick"];
  if (noCommitIn === true) args.push("-n");
  // Preserve the caller's order: the sequencer picks oldest-first, and the
  // panel sends them that way already. Sorting here would only create a
  // second place to get the direction wrong.
  args.push(...hashes);
  return await withAutoStash(root, async () => {
    const r = await runAsync(root, args);
    // An empty pick (already on the branch) leaves the sequencer open with
    // nothing to resolve; skipping it is the only way out, so do it here.
    if (!r.ok && /empty|allow-empty/.test(r.output ?? "") && treeState(root) === "cherry-picking" && !(await gitAsync(root, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim())
      await gitAsync(root, ["cherry-pick", "--skip"]);
    return r;
  });
}

/** Finish a paused cherry-pick once every conflict is resolved. */
export async function cherryPickContinue(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (treeState(root) !== "cherry-picking") return { ok: false, error: "nothing to continue" };
  // The shared path already knows the editor trap: plain `--continue` can open
  // an editor when a conflict was resolved, so it passes `-c core.editor=true`.
  return await mergeContinue(root);
}

/** Abandon the paused cherry-pick and put the tree back. */
export async function cherryPickAbort(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (treeState(root) !== "cherry-picking") return { ok: false, error: "nothing to abort" };
  return await mergeAbort(root);
}

/**
 * Undo a commit with a new commit, keeping history.
 *
 * The conflict path rides the existing machinery exactly as cherry-picks do:
 * `treeState()` reports `reverting`, `mergeAbort()` runs `git revert --abort`,
 * and `mergeContinue()` commits the staged resolution with `--no-edit`.
 * `--no-edit` on the way in too: the panel has no message editor for a revert,
 * and an interactive editor opening out of a web request is a hang.
 */
export async function revertCommit(rootIn: unknown, hashIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const hash = typeof hashIn === "string" && validHash(hashIn) ? hashIn : "";
  if (!hash) return { ok: false, error: "no valid commit hash to revert" };
  const state = treeState(root);
  if (state !== "clean") return { ok: false, error: `this checkout is mid-${state.replace(/ing$/, "")} — finish or abandon it before reverting` };
  if ((await gitAsync(root, ["rev-list", "--parents", "-n1", hash])).stdout.trim().split(" ").length > 2)
    return { ok: false, error: `${hash.slice(0, 7)} is a merge commit — reverting one needs a choice of parent, which this panel does not offer yet` };
  return await runAsync(root, ["-c", "core.editor=true", "revert", "--no-edit", hash]);
}

async function amendFacts(root: string) {
  const empty = (await gitAsync(root, ["rev-parse", "--verify", "-q", "HEAD"])).code !== 0;
  return {
    empty,
    state: treeState(root),
    detached: (await gitAsync(root, ["symbolic-ref", "-q", "HEAD"])).code !== 0,
    // `-r --contains` also lists origin/HEAD, so a commit the remote has is never missed.
    onRemote: !empty && (await gitAsync(root, ["branch", "-r", "--contains", "HEAD"])).stdout.trim() !== "",
  };
}

/** What the amend box needs: the tip's message to prefill, and the refusal if any. */
export async function amendInfo(rootIn: unknown): Promise<GitActionResult & { hash?: string; title?: string; body?: string; refusal?: string }> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const refusal = amendRefusal(await amendFacts(root));
  if (refusal) return { ok: true, refusal };
  const hash = (await gitAsync(root, ["rev-parse", "--short", "HEAD"])).stdout.trim();
  const title = (await gitAsync(root, ["log", "-1", "--format=%s"])).stdout.trim();
  const body = (await gitAsync(root, ["log", "-1", "--format=%b"])).stdout.trim();
  return { ok: true, hash, title, body };
}

/**
 * Fold the staged changes into the previous commit.
 *
 * Refuses while anything else is in progress, and requires the working tree to
 * be clean besides what is staged — `--amend` with stray unstaged changes would
 * silently leave them out of the commit they look like they belong to.
 */
export async function amendCommit(rootIn: unknown, titleIn: unknown, bodyIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const title = typeof titleIn === "string" ? titleIn.trim() : "";
  if (!title) return { ok: false, error: "commit title required" };
  const no = amendRefusal(await amendFacts(root)); if (no) return { ok: false, error: no };
  const staged = (await gitAsync(root, ["diff", "--cached", "--name-only"])).stdout.trim();
  const stray = (await gitAsync(root, ["diff", "--name-only"])).stdout.trim();
  if (!staged && !stray) return { ok: false, error: "nothing staged to amend" };
  // Checked before the "nothing staged" branch above can hide it: a tree with
  // only unstaged changes must not be told to stage before being told it is
  // about to lose them.
  if (stray) return { ok: false, error: `unstaged changes in ${stray.split("\n")[0]} — stage or discard them first, or the amend will silently drop them` };
  const args = ["commit", "--amend", "-m", title];
  const body = typeof bodyIn === "string" ? bodyIn.trim() : "";
  if (body) args.push("-m", body);
  return await runAsync(root, args);
}

/**
 * Fold a contiguous run of commits into one, tree preserved.
 *
 * Soft-reset to just before the oldest picked commit, then a single commit.
 * The old tip is left in ORIG_HEAD, which is the undo point the panel can offer
 * ("I meant to keep three commits"). `oldest`/`newest` are the span's ends; the
 * whole range is verified contiguous BEFORE anything moves, so a gap cannot
 * silently swallow commits that were never picked.
 */
export async function squashCommits(rootIn: unknown, oldestIn: unknown, newestIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const oldest = typeof oldestIn === "string" && validHash(oldestIn) ? oldestIn : "";
  const newest = typeof newestIn === "string" && validHash(newestIn) ? newestIn : "";
  if (!oldest || !newest) return { ok: false, error: "no valid commit hashes to squash" };
  const state = treeState(root);
  if (state !== "clean") return { ok: false, error: `this checkout is mid-${state.replace(/ing$/, "")} — finish or abandon it before squashing` };
  // The picked range must sit at the tip of this branch and be contiguous.
  if ((await gitAsync(root, ["merge-base", "--is-ancestor", newest, "HEAD"])).code !== 0)
    return { ok: false, error: `${newest} is not in this branch's history — squash only commits on the current branch` };
  const count = (await gitAsync(root, ["rev-list", "--count", `${oldest}^..${newest}`])).stdout.trim();
  const span = (await gitAsync(root, ["rev-list", "--count", `${oldest}^..HEAD`])).stdout.trim();
  if (count !== span) return { ok: false, error: `${oldest}..${newest} is not a contiguous run to HEAD — pick a consecutive span ending at the tip` };
  const msg = (await gitAsync(root, ["log", "-1", "--format=%s", newest])).stdout.trim();
  // The title is the newest subject, not git's `squash!` autosquash marker (that
  // prefix is for `rebase --autosquash` to consume, and nothing here does); the
  // folded subjects ride in the body so no message is dropped.
  const folded = (await gitAsync(root, ["log", "--reverse", "--format=- %s", `${oldest}^..${newest}`])).stdout.trim();
  const headBefore = (await gitAsync(root, ["rev-parse", "HEAD"])).stdout.trim();
  // Two steps, each observable: the soft reset stops with the tree intact and
  // everything the run touched staged, so a failure cannot lose work — the
  // index is the squash's contents either way.
  const reset = await runAsync(root, ["reset", "--soft", `${oldest}^`]);
  if (!reset.ok) return reset;
  const commit = await runAsync(root, ["commit", "-m", msg, "-m", folded]);
  if (!commit.ok) return { ...commit, error: `${commit.error} — the changes are staged at ${oldest}^; commit them to finish the squash` };
  const undone = (await gitAsync(root, ["rev-parse", "ORIG_HEAD"])).stdout.trim();
  if (undone !== headBefore) {
    // Should not happen: reset --soft writes ORIG_HEAD. Refuse silently losing
    // the tip rather than claim a clean squash.
    return { ok: false, error: `squash completed but the undo point is missing — the old tip was ${headBefore}` };
  }
  return { ...commit, output: `${commit.output} — old tip saved at ORIG_HEAD (${headBefore.slice(0, 7)})` };
}

// --- interactive rebase ------------------------------------------------------
/** One line of an interactive-rebase todo list. `newMessage` is set only for
 *  reword steps; the engine turns those into `exec git commit --amend` lines,
 *  because git's own `reword` opens an editor we have no way to drive. */
export interface RebaseStep {
  action: "pick" | "squash" | "fixup" | "drop" | "reword" | "edit";
  hash: string;
  subject: string;
  newMessage?: string;
}

/** The commits `base..HEAD`, oldest first — the list an interactive rebase
 *  starts from. Read-only; the caller edits it and passes it back to
 *  `runRebase`. */
export async function rebaseSteps(rootIn: unknown, baseIn: unknown): Promise<{ ok: boolean; steps?: RebaseStep[]; unpushed?: number; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, error: "not a git repository root" };
  const base = typeof baseIn === "string" && validRef(baseIn) ? baseIn : "";
  if (!base) return { ok: false, error: "invalid base ref" };
  if ((await gitAsync(root, ["merge-base", "--is-ancestor", base, "HEAD"])).code !== 0)
    return { ok: false, error: `${base} is not an ancestor of HEAD — pick the point this branch forked` };
  const out = (await gitAsync(root, ["log", "--reverse", "--format=%H%x1f%s", `${base}..HEAD`])).stdout;
  const steps: RebaseStep[] = [];
  for (const line of out.split("\n")) {
    const [hash, subject] = line.split(US);
    if (hash && subject) steps.push({ action: "pick", hash, subject });
  }
  if (!steps.length) return { ok: false, error: `nothing to rebase — ${base} is already an ancestor with no commits in between` };
  return { ok: true, steps, unpushed: await unpushedCount(root) };
}

/** Commits on HEAD that no remote has: against the upstream when there is one,
 *  else against every remote-tracking ref. The step list counts commits above
 *  the BASE, which says nothing about what was ever pushed. */
async function unpushedCount(root: string): Promise<number> {
  const up = await gitAsync(root, ["rev-list", "--count", "@{upstream}..HEAD"]);
  const r = up.code === 0 ? up : await gitAsync(root, ["rev-list", "--count", "HEAD", "--not", "--remotes"]);
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isInteger(n) ? n : 0;
}

const REBASE_ACTIONS = new Set(["pick", "squash", "fixup", "drop", "reword", "edit"]);
/** One `sh`-safe single-quoted argument, for the exec lines. */
const shq = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "'\\''")}'`;

/**
 * Run the todo list `steps` as ONE `git rebase -i` — the whole edit in one
 * sequencer run, so a conflict stops the series and `mergeContinue`/abort
 * (which already branch on `rebasing`) finish or abandon it.
 *
 * The todo file is handed to git through `sequence.editor`, which is the whole
 * trick: git invokes that command with the path of the todo it just wrote, so
 * `cp` of our prepared file over it is all an "editor" has to do. No pty, no
 * keystrokes, nothing interactive. Every commit in `base..HEAD` must appear in
 * the list exactly once, and every hash must be one of them — otherwise a
 * stale or tampered list could drop or invent commits silently.
 */
export async function runRebase(rootIn: unknown, baseIn: unknown, stepsIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const base = typeof baseIn === "string" && validRef(baseIn) ? baseIn : "";
  if (!base) return { ok: false, error: "invalid base ref" };
  const state = treeState(root);
  if (state !== "clean") return { ok: false, error: `this checkout is mid-${state.replace(/ing$/, "")} — finish or abandon it before rebasing` };
  if (!Array.isArray(stepsIn) || !stepsIn.length) return { ok: false, error: "empty rebase plan" };

  const todo: string[] = [];
  const seen = new Set<string>();
  for (const raw of stepsIn) {
    const s = raw as RebaseStep;
    if (!REBASE_ACTIONS.has(s.action) || !validHash(s.hash)) return { ok: false, error: "invalid rebase step" };
    if (seen.has(s.hash)) return { ok: false, error: `commit ${s.hash.slice(0, 7)} appears more than once in the plan` };
    seen.add(s.hash);
    if (s.action === "reword") {
      const msg = typeof s.newMessage === "string" && s.newMessage.trim() ? s.newMessage.trim() : s.subject;
      todo.push(`pick ${s.hash} ${s.subject}`);
      todo.push(`exec git commit --amend -m ${shq(msg)}`);
    } else if (s.action === "drop") {
      todo.push(`drop ${s.hash} ${s.subject}`);
    } else {
      todo.push(`${s.action} ${s.hash} ${s.subject}`);
    }
  }
  // Every commit between base and HEAD is accounted for, exactly once.
  const span = (await gitAsync(root, ["rev-list", "--format=%H", base + "..HEAD"])).stdout.split("\n").filter((l) => /^[0-9a-f]{40}$/.test(l));
  const spanSet = new Set(span);
  for (const h of seen) if (!spanSet.has(h)) return { ok: false, error: `commit ${h.slice(0, 7)} is not in ${base}..HEAD — the plan no longer matches the branch` };
  if (span.some((h) => !seen.has(h))) return { ok: false, error: "the plan is missing commits from the branch — every commit must appear exactly once" };

  // `pick` cannot replay a merge commit; git only finds out after it has begun,
  // and leaves a rebase with nothing done. Refuse before starting.
  if ((await gitAsync(root, ["rev-list", "--merges", "--count", base + "..HEAD"])).stdout.trim() !== "0")
    return { ok: false, error: `${base.slice(0, 7)}..HEAD holds a merge commit, which an interactive rebase cannot replay — pick a base above the merge` };

  // A temp dir owned by this call: the todo file is consumed by the sequence
  // editor, and must not collide with a rebase running at the same time.
  const td = mkdtempSync(join(tmpdir(), "agx-rebase-"));
  const todoFile = join(td, "todo");
  writeFileSync(todoFile, todo.join("\n") + "\n");
  try {
    return await withAutoStash(root, async () => await runAsync(root, ["-c", "core.editor=true", "-c", `sequence.editor=cp ${todoFile}`, "rebase", "-i", base]));
  } finally {
    try { rmSync(td, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/**
 * `git log --graph` rendered to rows: the graph glyphs plus commit fields
 * (graph-only connector rows carry just `graph`).
 *
 * `scope` decides whose history this is, and the default matters. It used to be
 * `--all` unconditionally, so a worktree on a ticket branch showed 500 commits
 * belonging to every branch in the repo — on a busy repo the top of the log was
 * other people's work, and the branch you were standing on was nowhere near the
 * top. That reads as a bug even though git was doing exactly what it was asked.
 *
 * So: HEAD by default — the log of the checkout you are in — with `--all` still
 * a click away for the times you genuinely want the whole graph.
 */
export async function logGraph(rootIn: unknown, limit = 400, scope: "head" | "all" = "head"): Promise<{ lines: GitGraphLine[]; scope: "head" | "all"; branch: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { lines: [], scope, branch: "" };
  const n = Math.max(1, Math.min(2000, limit | 0));
  // NUL can't go in an argv string (execve truncates at it), so use the same
  // \x1f unit-separator the branch code uses — safe in args, absent from commits.
  // `%p` — the parents — is the whole graph, and it is what the client draws
  // lanes from. `--graph` itself is gone: its ASCII art was rendered as text in
  // a monospace column, so a repository with twenty-seven live branches drew
  // forty characters of `| | * | \ \` before the subject and truncated the
  // message to "fix(pr-revi…". Dropping it also drops its cost — the 761ms this
  // used to measure was `--graph`'s topological walk, not the row count.
  const fmt = `${US}%h${US}%p${US}%an${US}%ar${US}%s${US}%D`;
  const r = await gitAsync(root, ["-c", "core.quotePath=false", "log", ...(scope === "all" ? ["--all"] : []), "--date=relative", `-n${n}`, `--format=${fmt}`]);
  const lines: GitGraphLine[] = [];
  for (const raw of r.stdout.split("\n")) {
    if (!raw) continue;
    const i = raw.indexOf(US);
    if (i === -1) { lines.push({ graph: raw }); continue; }
    const [hash, parents, author, date, subject, refs] = raw.slice(i + 1).split(US);
    lines.push({
      graph: raw.slice(0, i), hash,
      parents: (parents ?? "").split(" ").filter(Boolean),
      author, date, subject, refs,
    });
  }
  // Named so the pane can say whose history it is showing rather than leaving
  // the user to infer it from the commits.
  return { lines, scope, branch: await currentBranch(root) };
}

// --- worktrees (the user's per-card unit of work) ----------------------------
/**
 * The branch this one was cut from — what a PR would call its base.
 *
 * Git does not record it. `@{upstream}` is the *remote* tracking branch, not
 * the branch the work forked off, and nothing else in the repository stores
 * the answer: it lives in the pull request, on a server we are not talking to.
 *
 * So: an explicit answer if there is one, the trunk otherwise. The override is
 * written to the repository's own config (`branch.<name>.agentglassbase`), so
 * it survives restarts, travels with the checkout, and can be read or changed
 * with plain `git config` by someone who has never heard of this app.
 *
 * Deliberately not inferred by walking merge-bases against every other branch:
 * that is one subprocess per branch for a guess that is wrong exactly when
 * branches are stacked — the case where being wrong costs you a bad merge.
 */
/** The base branch per checkout, cached. `worktrees()` asks it once per checkout
 *  — seventeen on a worktree-heavy repo, twice over (worktrees + branchInfo) —
 *  and the answer is a config lookup plus the (now-cached) trunk, none of which
 *  moves on a poll. Cleared by invalidateMerged/invalidateRepos, which every
 *  write (including setBase, the only thing that changes an override) passes
 *  through. Same TTL as the trunk it mostly returns. */
const baseCache = new Map<string, { at: number; base: string | null }>();

/**
 * Every branch name `origin` publishes, as short names.
 *
 * Cached and single-flighted for the same reason `defaultBranch` is: `baseOf`
 * asks for it once per checkout and `worktrees()` launches all of those in one
 * `Promise.all`, so a plain TTL cache would be missed by all twenty-two of them
 * before any had filled it. One `for-each-ref` per minute per repo, shared.
 *
 * Cleared by `invalidateMerged`, which every write passes through, and by a
 * fetch that actually moved refs — so a branch pushed for the first time is a
 * candidate base within the same poll that notices it.
 */
const PUBLISHED_TTL_MS = 60_000;
const publishedCache = new Map<string, { at: number; refs: Set<string> }>();
const publishedInflight = new Map<string, Promise<Set<string>>>();

async function publishedRefs(root: string): Promise<Set<string>> {
  const hit = publishedCache.get(root);
  if (hit && Date.now() - hit.at < PUBLISHED_TTL_MS) return hit.refs;
  const flying = publishedInflight.get(root);
  if (flying) return flying;
  const p = (async () => {
    try {
      const out = await gitAsync(root, ["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/"]);
      const refs = new Set(
        out.stdout.split("\n").map((s) => s.trim().replace(/^origin\//, "")).filter((s) => s && s !== "HEAD"),
      );
      if (publishedCache.size > 200) publishedCache.clear();
      publishedCache.set(root, { at: Date.now(), refs });
      return refs;
    } finally {
      publishedInflight.delete(root);
    }
  })();
  publishedInflight.set(root, p);
  return p;
}

/**
 * The published copy of a base, when that is the one worth comparing against.
 *
 * A base branch is usually checked out *somewhere* — the trunk of a stack often
 * sits in the family's main checkout — and a checkout nobody has pulled goes
 * stale while the branch it names keeps moving on the server. Comparing against
 * the stale local copy is how "126 commits behind" renders as nothing at all:
 * the local `orbit-WEB-1042` was itself 126 behind `origin/orbit-WEB-1042`, so
 * `branch..base` came out zero and the panel had nothing to show.
 *
 * So once a base has a *name*, the ref we actually measure and merge is the
 * freshest copy of that name: `origin/<short>` when it exists and carries
 * commits the local copy does not. Not "whenever the remote exists" — a base
 * whose local copy is ahead is one somebody is actively building, and pointing
 * at the remote would under-report it.
 *
 * `syncFromBase` merges whatever this returns, which is the intended behaviour:
 * "Update branch" on a pull request page brings in the *remote* base, not
 * whatever happens to be on this disk.
 */
async function freshest(root: string, ref: string): Promise<string> {
  const short = ref.replace(/^origin\//, "");
  if (ref.startsWith("origin/") || !validRef(short)) return ref;
  if (!(await publishedRefs(root)).has(short)) return ref; // no remote copy to prefer
  // One spawn covers both questions. A range whose left side does not exist
  // fails rather than counting, and that failure is itself the answer: there is
  // no local copy, so the remote is the only copy there is.
  const r = await gitAsync(root, ["rev-list", "--count", `refs/heads/${short}..refs/remotes/origin/${short}`]);
  if (r.code !== 0) return `origin/${short}`;
  const n = Number(r.stdout.trim());
  return Number.isFinite(n) && n > 0 ? `origin/${short}` : ref;
}

/**
 * The branch this one was cut from, when nobody recorded it — read off the shape
 * of history rather than guessed.
 *
 * A base is a branch whose TIP is an ancestor of this branch (it was built on
 * top of it) but which is NOT already in the trunk — a feature branch this one
 * is stacked on. `git` does that filter in a single pass (`--merged <branch>
 * --no-merged <trunk>`), so a repo with hundreds of refs still returns only the
 * handful in the stacking chain. The closest of them — fewest commits between
 * its tip and the branch — is the direct base.
 *
 * **Only published branches are candidates**, when the repo has an `origin` at
 * all. `--merged <branch>` matches *any* ref that happens to be an ancestor,
 * and a working repository is full of refs that are ancestors by accident: the
 * `pr1042-review`, `pr1039`, `pr998-review` someone left behind after
 * reading a diff. Those sit a commit or two back, so they win the
 * fewest-commits test outright and become the "base" — a scratch ref this
 * branch was never cut from. Having a counterpart on the remote is what tells a
 * branch somebody is stacked on from a bookmark somebody made. Repos with no
 * remote keep the unfiltered set, because there the distinction does not exist.
 *
 * What comes back is a *name*, not the ref to measure. `--merged` can only ever
 * match a copy of the base this branch is already level with, so measuring the
 * ref it returns is guaranteed to report zero — see `freshest`, which `baseOf`
 * applies to the answer.
 *
 * Relative to `branch`, never to `HEAD`: `worktrees()` resolves every sibling's
 * base from the family's MAIN checkout, so `HEAD` there is the main branch, not
 * the sibling being asked about — reading `--merged HEAD` made every worktree
 * infer the main branch's base and fall through to the trunk. `<branch>` names
 * the tip we actually mean regardless of which checkout runs the query.
 *
 * Returns null when there is nothing between the branch and the trunk, so
 * `baseOf` falls back to the trunk. A branch's own upstream (`origin/<self>`)
 * and the trunk itself are never candidates.
 */
async function inferBase(root: string, branch: string, trunk: string | null): Promise<string | null> {
  if (!trunk) return null;
  const trunkShort = trunk.replace(/^origin\//, "");
  const out = await gitAsync(root, [
    "for-each-ref", "--merged", branch, "--no-merged", trunk,
    "--format=%(refname:short)", "refs/heads/", "refs/remotes/origin/",
  ]);
  const cands = out.stdout.split("\n").map((s) => s.trim()).filter((r) => {
    if (!r) return false;
    const short = r.replace(/^origin\//, "");
    return short !== branch && short !== trunkShort; // never self (local or its remote), never the trunk
  });
  // Checked against the shared published set in memory rather than a `rev-parse`
  // per candidate. A repo with no origin refs at all has no way to tell a
  // stacked branch from a bookmark, so it keeps every candidate rather than none.
  const published = await publishedRefs(root);
  const eligible = published.size ? cands.filter((r) => published.has(r.replace(/^origin\//, ""))) : cands;
  let best: string | null = null;
  let bestN = Infinity;
  for (const r of eligible) {
    const n = Number((await gitAsync(root, ["rev-list", "--count", `${r}..${branch}`])).stdout.trim());
    if (Number.isFinite(n) && n > 0 && n < bestN) { bestN = n; best = r; }
  }
  return best;
}

/**
 * The base branch a pull request declares for this head — the authoritative
 * answer, from whoever is already holding it.
 *
 * Git does not record what a branch was cut from, so everything else here is
 * inference off the shape of history, and inference is ambiguous exactly when
 * branches are stacked: on a real repo four sibling card branches and a
 * leftover review ref all scored within two commits of each other, and the
 * wrong one won. The pull request is not ambiguous. It names its base, and that
 * name is what GitHub's own "N commits behind" is measured against — so taking
 * it is what makes this panel agree with the check on the pull request page.
 *
 * The pull-request list is already fetched and cached with `baseRefName` in it,
 * so this costs a map lookup: no `gh`, no network, nothing on the poll path.
 *
 * A hook for the same reason `setGitChangeHook` is one: this module must not
 * import the pull-request layer, which spawns `gh` and knows about auth. It
 * answers null whenever it cannot answer — cache still cold, no `gh`, no PR for
 * this branch — and the ladder falls through to inference, so a repo that has
 * never seen a pull request behaves exactly as it did before.
 */
type PrBaseLookup = (root: string, branch: string) => Promise<string | null>;
let prBaseFor: PrBaseLookup | null = null;
export function setPrBaseHook(fn: PrBaseLookup | null): void { prBaseFor = fn; }

/**
 * What this branch is measured against, in order of how much the answer is
 * actually *known*: an override somebody wrote down, then the base its pull
 * request declares, then what the branch tracks, then the shape of history,
 * then the trunk.
 *
 * Whatever wins, what comes back is the freshest copy of that branch (see
 * `freshest`). That is not a detail — it is the difference between a number and
 * nothing at all. A base is worth showing precisely when it has moved on, and
 * the copy sitting on this disk is the one that has not.
 */
export async function baseOf(root: string, branch: string): Promise<string | null> {
  if (!branch || branch === "(detached)") return null;
  const key = `${root}\u0000${branch}`;
  const hit = baseCache.get(key);
  if (hit && Date.now() - hit.at < DEFAULT_BRANCH_TTL_MS) return hit.base;
  // Two subprocesses, and `worktrees()` asks once per checkout — 34 of them on
  // a repo with seventeen. Left synchronous they were the 806ms this endpoint
  // still cost after everything around them had been awaited.
  const cfg = (await gitAsync(root, ["config", "--get", `branch.${branch}.agentglassbase`])).stdout.trim();
  let base: string | null;
  if (cfg && validRef(cfg) && (await gitAsync(root, ["rev-parse", "--verify", "--quiet", cfg])).code === 0) {
    base = cfg; // an answer somebody wrote down beats every guess below it
  } else {
    // Only asked once the override has lost, so a branch with an explicit base
    // costs nothing here.
    const declared = (await prBaseFor?.(root, branch))?.trim() || "";
    if (declared && declared !== branch && validRef(declared) && (await publishedRefs(root)).has(declared)) {
      // Named against the remote, because that is where a pull request's base
      // lives: the name GitHub reports may have no local copy here at all, and
      // when it does have one, that copy is routinely the stale half of the
      // very problem this is measuring.
      base = `origin/${declared}`;
    } else {
      /*
       * What the branch says it tracks, before anything is inferred from the
       * shape of history.
       *
       * `git worktree add -b card --track origin/other` and `git checkout -b
       * card origin/other` both write `branch.card.merge`, so this is not a
       * guess: somebody said what this was cut from and git wrote it down. The
       * inference below cannot see it — `--merged <branch>` only matches a base
       * this branch still contains, and the moment the base picks up a commit
       * of its own it stops being an ancestor and drops out of the candidates,
       * leaving the trunk. Which is the report: a branch stacked on another
       * feature branch showed "origin/master" as its base while the header
       * beside it correctly read "tracking origin/<that branch>".
       *
       * Skipped when the upstream is this branch's own remote copy, which is
       * what tracking means for every branch that has simply been pushed —
       * `sameBranch` because `origin/card` and `card` are one branch under two
       * names.
       */
      const up = (await gitAsync(root, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`])).stdout
        .trim().replace(/^refs\/remotes\//, "").replace(/^refs\/heads\//, "");
      const tracked = up && validRef(up) && !(await sameBranch(root, up, branch)) ? up : "";
      if (tracked) {
        base = tracked;
      } else {
        const trunk = await defaultBranch(root);
        // No base recorded anywhere: infer the branch this one was stacked on (its
        // base is THAT, not the trunk). Falls back to the trunk when there is
        // nothing between HEAD and it. A branch is not its own base; the trunk
        // checkout simply has none.
        const inferred = await inferBase(root, branch, trunk);
        base = inferred ?? (!trunk || trunk === branch || trunk.replace(/^origin\//, "") === branch ? null : trunk);
      }
    }
  }
  if (base) base = await freshest(root, base);
  if (baseCache.size > 400) baseCache.clear();
  baseCache.set(key, { at: Date.now(), base });
  return base;
}

/**
 * Do two refs name the same branch, ignoring which remote they came through?
 *
 * `origin/main` and `main` are one branch wearing two names, and telling them
 * apart matters: a branch that tracks the trunk directly — every local-only
 * branch made with `git branch --track main`, and every worktree cut from one —
 * has `@{upstream}` pointing at the trunk rather than at a remote copy of
 * itself. Comparing the strings says "different"; comparing what they resolve
 * to says "the same", and only the second answer is useful.
 *
 * Compared as full ref names rather than by stripping a slash, because branch
 * names contain slashes too: chopping the first segment off `native/egui-shell`
 * leaves `egui-shell`, which is not a branch anyone has.
 */
// Awaited: two rev-parses on the branchInfo (/git/tree) path, off the loop.
async function sameBranch(root: string, a: string, b: string): Promise<boolean> {
  const short = async (ref: string): Promise<string> => {
    const full = (await gitAsync(root, ["rev-parse", "--symbolic-full-name", ref])).stdout.trim();
    return full
      .replace(/^refs\/heads\//, "")
      .replace(/^refs\/remotes\/[^/]+\//, "");
  };
  const x = await short(a);
  return !!x && x === await short(b);
}

export async function setBase(rootIn: unknown, branch: unknown, base: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (typeof branch !== "string" || !validRef(branch)) return { ok: false, error: "invalid branch" };
  if (base === null || base === "") {
    const key = `branch.${branch}.agentglassbase`;
    // Clearing an override that was never set changes nothing, so say so rather
    // than handing it to git: `--unset` exits 5 on a missing key, which would
    // turn "work it out for me" into an error toast on every branch that never
    // had an override — which is most of them. Nothing goes stale by skipping
    // the write either: with no override, the base already was the inferred one.
    if (!(await gitAsync(root, ["config", "--get", key])).stdout.trim()) return { ok: true };
    return await runAsync(root, ["config", "--unset", key]);
  }
  if (typeof base !== "string" || !validRef(base)) return { ok: false, error: "invalid base" };
  return await runAsync(root, ["config", `branch.${branch}.agentglassbase`, base]);
}

/** How many commits the base has that this branch does not. Cached: it moves
 *  only when something fetches or merges, and these views poll. */
const BEHIND_TTL_MS = 15_000;
const behindCache = new Map<string, { at: number; n: number }>();
export async function behindBase(root: string, branch: string, base: string): Promise<number> {
  const key = `${root}\u0000${branch}\u0000${base}`;
  const hit = behindCache.get(key);
  if (hit && Date.now() - hit.at < BEHIND_TTL_MS) return hit.n;
  // ~200ms per checkout on a large repo, and `worktrees()` asks it once per
  // worktree — seventeen of them here. Awaited, so the seventeen overlap and
  // none of them holds the thread the terminal is on.
  const r = await gitAsync(root, ["rev-list", "--count", `${branch}..${base}`]);
  const n = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  if (behindCache.size > 400) behindCache.clear();
  behindCache.set(key, { at: Date.now(), n });
  return n;
}

/**
 * Bring the base's commits into a checkout — "update from base", the action a
 * pull request page offers as "Update branch".
 *
 * A merge, not a rebase. Rebase rewrites commits that may already be pushed,
 * which turns a one-click convenience into a force-push and somebody else's
 * bad afternoon. The merge runs *in the worktree that has the branch checked
 * out*, which is what makes this possible at all: you cannot merge into a
 * branch you are not on, and a worktree per card means every branch is on one.
 */
export async function syncFromBase(dirIn: unknown, baseIn?: unknown): Promise<GitActionResult> {
  const dir = await repoRootAsync(dirIn); if (!dir) return { ok: false, error: "not a git repository root" };
  const g = await guard(dir); if (g) return g;
  const branch = await currentBranch(dir);
  if (!branch || branch === "(detached)") return { ok: false, error: "this checkout is not on a branch" };
  const base = typeof baseIn === "string" && baseIn ? baseIn : await baseOf(dir, branch);
  if (!base) return { ok: false, error: "no base branch is known for this checkout" };
  if (!validRef(base)) return { ok: false, error: "invalid base" };
  // Refuse on a dirty tree rather than merging over uncommitted work: git would
  // usually stop anyway, but "usually" is not a promise worth making with
  // somebody's changes.
  if ((await gitAsync(dir, ["status", "--porcelain"])).stdout.trim()) return { ok: false, error: "commit or stash your changes first" };
  return await runAsync(dir, ["merge", "--no-edit", base]);
}

/**
 * Files git has left conflicted, from `--diff-filter=U`.
 *
 * A conflicted file is not "modified": it is a file git has stopped in the
 * middle of and will not commit until you say what it should contain. The
 * working-tree lists showed them alongside ordinary edits with no way to tell,
 * which is how you end up committing a file with `<<<<<<<` in it.
 */
export async function conflicts(rootIn: unknown): Promise<{ ok: boolean; state: GitTreeState; files: string[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, state: "clean", files: [], error: "not a git repository root" };
  const r = await gitAsync(root, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  const files = r.stdout.split("\u0000").filter(Boolean).map((rel) => join(root, rel));
  return { ok: true, state: treeState(root), files };
}

/** Take one side of a conflicted file wholesale, and stage it — the two
 *  resolutions that need no editor and cover most conflicts (a lockfile, a
 *  generated migration, a file the other branch deleted). */
export async function resolveWith(rootIn: unknown, relIn: unknown, side: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (side !== "ours" && side !== "theirs") return { ok: false, error: "side must be ours or theirs" };
  const rels = validRels(root, Array.isArray(relIn) ? relIn : [relIn]);
  if (!rels?.length) return { ok: false, error: "invalid path" };
  const co = await runAsync(root, ["checkout", `--${side}`, "--", ...rels]);
  if (!co.ok) return co;
  const added = await runAsync(root, ["add", "--", ...rels]);
  if (added.ok) noteResolved(root, sessionOp(await mergeInfo(root)), rels);
  return added;
}

/** Abandon the merge and put the tree back exactly as it was. The only move
 *  that is always safe, and the one someone reaches for first. */
export async function mergeAbort(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const state = treeState(root);
  if (state === "rebasing") return await runAsync(root, ["rebase", "--abort"]);
  if (state === "cherry-picking") return await runAsync(root, ["cherry-pick", "--abort"]);
  if (state === "reverting") return await runAsync(root, ["revert", "--abort"]);
  // A bisect is not a merge, and the fallthrough treated it as one: this ran
  // `git merge --abort` and came back with "There is no merge to abort", so a
  // repository left mid-bisect was a dead end on every surface — treeState()
  // named the state, the header showed it, and nothing could leave it.
  if (state === "bisecting") return await runAsync(root, ["bisect", "reset"]);
  return await runAsync(root, ["merge", "--abort"]);
}

/** Finish once every conflict is staged. Refuses while any remain rather than
 *  letting git fail with a message nobody reads. */
export async function mergeContinue(rootIn: unknown, anywayIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const left = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim();
  if (left) return { ok: false, error: `still conflicted: ${left.split("\n").length} file(s) to resolve` };

  /*
   * The gap the unmerged list cannot see.
   *
   * Anything can stage a file with markers still in it — an agent that stopped
   * halfway, an editor, a stray `git add -A` — and from that moment git counts
   * it as resolved and will commit `<<<<<<<` into the branch without a word.
   * Scoped to this stop's own files, because a sweep of the index would trip
   * over every test fixture whose committed content is conflict markers.
   */
  // Read before continuing: MERGE_HEAD and rebase-merge/ are gone the instant
  // it succeeds, so neither the stop nor which commit it was can be named
  // afterwards.
  const before = await mergeInfo(root);
  const op = sessionOp(before);
  const step0 = stepLabel(before);
  if (anywayIn !== true) {
    const dirty = markersLeft(root, stopFor(root, op)?.files ?? []);
    if (dirty.length) {
      const many = dirty.length > 1;
      return {
        ok: false,
        error: `${dirty.join(", ")} ${many ? "are" : "is"} staged but still ${many ? "have" : "has"} conflict markers in ${many ? "them" : "it"} — resolve ${many ? "them" : "it"}, or put the conflict back and start again.`,
      };
    }
  }

  const state = treeState(root);
  const r = state === "rebasing" ? await runAsync(root, ["-c", "core.editor=true", "rebase", "--continue"])
    : state === "cherry-picking" ? await runAsync(root, ["-c", "core.editor=true", "cherry-pick", "--continue"])
    : state === "reverting" ? await runAsync(root, ["-c", "core.editor=true", "revert", "--continue"])
    // `merge --continue` needs an editor; --no-edit keeps git's own message.
    : await runAsync(root, ["commit", "--no-edit"]);

  /*
   * A rebase that stops again has not failed — it has advanced.
   *
   * `git rebase --continue` exits NON-ZERO when it commits the current step
   * and the next commit conflicts, which for a branch of any size is the
   * ordinary case rather than the exception. Taking that exit code at face
   * value reported the most normal outcome in the world as an error: the
   * screen showed a failure toast and stayed on the review of a commit that
   * had in fact just landed, over a repository already stopped on the next
   * one. Found by driving a three-commit rebase; git's own message says
   * "Rebasing (2/3)" in the middle of the text it fails with.
   *
   * So the verdict comes from where the repository ENDED UP, not from the exit
   * code: the operation is either over, or somewhere new, or exactly where it
   * was — and only the last of those is a failure.
   */
  // A resolution that leaves the tree as it was ("Keep ours" on a revert):
  // git refuses to commit nothing and stays mid-operation. Skip the step.
  if (!r.ok && /nothing to commit|now empty/.test(r.output ?? "") && (state === "reverting" || state === "cherry-picking")) {
    const sk = await runAsync(root, ["-c", "core.editor=true", state === "reverting" ? "revert" : "cherry-pick", "--skip"]);
    if (sk.ok && treeState(root) === "clean") { forget(root, op); return { ok: true, output: "the resolution left the branch unchanged — nothing to commit, step skipped" }; }
  }
  const after = await mergeInfo(root);
  const moved = sessionOp(after) !== op;
  if (r.ok || moved) {
    forget(root, op);
    if (after.state === "clean") return { ok: true, output: r.output || "done" };
    const where = stepLabel(after);
    return {
      ok: true,
      output: `committed${step0 ? ` ${step0}` : ""} — stopped again${where ? ` on ${where}` : ""}, ${after.state === "rebasing" ? "the rebase continues" : "there is more to resolve"}`,
    };
  }
  return r;
}

/** "commit 2 of 5", or null when the operation happens once. Mirrors the
 *  client's own wording so the toast and the screen say the same thing. */
function stepLabel(i: MergeInfo): string | null {
  return i.step && i.total && i.total > 1 ? `commit ${i.step} of ${i.total}` : null;
}

/**
 * What you can sensibly merge from.
 *
 * Local heads *and* remote-tracking refs, because the default base is a remote
 * one — `origin/master`, the master that has actually been fetched. Offering
 * only local branches meant the picker's `master` was a different, usually
 * staler commit than the base it was replacing, and nothing said so.
 *
 * Remotes first: on a repo where every branch is a ticket, the thing you merge
 * from is nearly always upstream.
 */
export async function baseCandidates(rootIn: unknown): Promise<{ ok: boolean; refs: { name: string; remote: boolean }[] }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, refs: [] };
  const read = async (ref: string) =>
    (await gitAsync(root, ["for-each-ref", "--sort=-committerdate", ref, "--format=%(refname:short)"]))
      .stdout.split("\n").filter(Boolean);
  // Drop `origin/HEAD` and the bare `origin` symref: neither is a branch you
  // merge from, and the bare one reads as if it were.
  const remotes = (await read("refs/remotes")).filter((n) => !n.endsWith("/HEAD") && n.includes("/"));
  const locals = await read("refs/heads");
  const seen = new Set<string>();
  const refs: { name: string; remote: boolean }[] = [];
  for (const n of remotes) if (!seen.has(n)) { seen.add(n); refs.push({ name: n, remote: true }); }
  for (const n of locals) if (!seen.has(n)) { seen.add(n); refs.push({ name: n, remote: false }); }
  return { ok: true, refs };
}

/**
 * Is the tip an undoable merge?
 *
 * Three conditions, all about not destroying anything you cannot get back:
 *
 *  - the tip is a merge commit (two parents), so there is a "before" to return
 *    to that is exactly the branch as it was;
 *  - nothing is committed on top of it, which the first condition already
 *    guarantees — a later commit would be the tip instead;
 *  - it has not been pushed. Rewriting local history is free; rewriting
 *    published history is somebody else's problem tomorrow.
 *
 * A dirty tracked tree disqualifies it too: the undo is a hard reset, and there
 * is no version of "discard your uncommitted work as a side effect" worth
 * offering. Untracked files only count when the reset would write over one.
 */
// Awaited: reached from branchInfo (/git/tree) on every poll, and its two reads
// were among the synchronous spawns holding the loop there. The write path
// (undoMerge) awaits it too.
export async function undoableMerge(root: string, ahead: number, upstream: string | null): Promise<boolean> {
  if (!await tipIsUnpushedMerge(root, ahead, upstream)) return false;
  const t = await undoTreeState(root);
  return !t.dirty && !t.clash.length;
}

async function tipIsUnpushedMerge(root: string, ahead: number, upstream: string | null): Promise<boolean> {
  // Pushed work is never undone this way. `ahead` is already computed for the
  // header, so this costs nothing for a branch level with its remote.
  //
  // No upstream at all is the *safest* case, not the most dangerous: nothing
  // has been published anywhere, so there is nobody to surprise. Reading
  // ahead===0 as "already pushed" got that exactly backwards and refused the
  // one situation where the undo is unambiguously free.
  if (upstream && ahead < 1) return false;
  // A detached HEAD (a bisect midpoint, a checked-out tag) has no branch to
  // put back, and "no upstream" would read it as unpushed work.
  if ((await gitAsync(root, ["symbolic-ref", "-q", "HEAD"])).code !== 0) return false;
  const parents = (await gitAsync(root, ["rev-list", "--parents", "-n", "1", "HEAD"])).stdout.trim().split(/\s+/);
  return parents.length >= 3; // sha + two parents = a merge
}

/**
 * What stands between the tree and a hard reset to the first parent: tracked
 * changes (`dirty`), and untracked files at a path the merge changed (`clash`).
 * Untracked files elsewhere survive `reset --hard`, and refusing over a scratch
 * note sent people to delete it first.
 *
 * A path clashes when it is the same, or one holds the other as a directory;
 * compared lower-cased because on a case-insensitive disk `Notes.txt` is
 * `notes.txt`. A diff that cannot be read counts every untracked file. Ignored
 * files count as untracked: the reset overwrites them just the same.
 * Only called for a tip that is a merge, so `HEAD^1` exists.
 */
async function undoTreeState(root: string): Promise<{ dirty: boolean; clash: string[] }> {
  const st = await gitAsync(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching"]);
  const entries = st.stdout.split("\0").filter(Boolean);
  const loose = (e: string) => e.startsWith("?? ") || e.startsWith("!! ");
  const untrackedPaths = entries.filter(loose).map((e) => e.slice(3).replace(/\/$/, ""));
  const dirty = st.code !== 0 || entries.some((e) => !loose(e));
  if (!untrackedPaths.length) return { dirty, clash: [] };
  const d = await gitAsync(root, ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"]);
  if (d.code !== 0) return { dirty, clash: untrackedPaths };
  const changed = d.stdout.split("\0").filter(Boolean).map((p) => p.toLowerCase());
  const clash = untrackedPaths.filter((u) => {
    const l = u.toLowerCase();
    return changed.some((c) => c === l || c.startsWith(l + "/") || l.startsWith(c + "/"));
  });
  return { dirty, clash };
}

/** Put the branch back exactly as it stood before its last merge. */
export async function undoMerge(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  // Re-checked here, never trusted from the client: this is a hard reset, and
  // these conditions are the only thing making it safe.
  const info = await branchInfo(root);
  if (!await undoableMerge(root, info.ahead, info.upstream)) {
    // Only an unpushed merge tip has a clash worth naming; anything else is the
    // plain "nothing to undo" (and a root commit has no HEAD^1 to diff).
    if (await tipIsUnpushedMerge(root, info.ahead, info.upstream)) {
      const { dirty, clash } = await undoTreeState(root);
      if (!dirty && clash.length) {
        const shown = clash.slice(0, 5).join(", ") + (clash.length > 5 ? `, and ${clash.length - 5} more` : "");
        return { ok: false, error: `cannot undo — the reset would write over untracked ${clash.length === 1 ? "file" : "files"}: ${shown}. Move ${clash.length === 1 ? "it" : "them"} aside, then undo again` };
      }
    }
    return { ok: false, error: "nothing to undo — the tip is not an unpushed merge, or the tree is dirty" };
  }
  return await runAsync(root, ["reset", "--hard", "HEAD^1"]);
}

/** Parse `git worktree list --porcelain` — no base branch, no rev-list, no
 *  per-checkout status. The cheap half, for callers that only need to know which
 *  paths exist and what is checked out in them. */
export function parseWorktreeList(stdout: string, root: string): GitWorktree[] {
  const out: GitWorktree[] = [];
  let cur: Partial<GitWorktree> | null = null;
  const flush = () => {
    if (cur && cur.path) out.push({ path: cur.path, branch: cur.branch || "(detached)", head: cur.head || "", current: cur.path === root, bare: !!cur.bare, locked: !!cur.locked, prunable: !!cur.prunable });
    cur = null;
  };
  for (const line of stdout.split("\n")) {
    if (line.startsWith("worktree ")) { flush(); cur = { path: line.slice(9) }; }
    else if (!line) flush();
    else if (!cur) continue;
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5, 12);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace("refs/heads/", "");
    else if (line === "bare") cur.bare = true;
    else if (line === "detached") cur.branch = "(detached)";
    else if (line.startsWith("locked")) cur.locked = true;
    // A gitdir that points nowhere valid — including one an attacker fabricated
    // to name an arbitrary path. Captured so privileged callers can refuse it.
    else if (line.startsWith("prunable")) cur.prunable = true;
  }
  flush();
  return out;
}

/** Synchronous — for the mutating guards that already run off any poll (a
 *  worktree add/remove, a rescue), where one spawn on the loop is not the cost
 *  and the caller is a one-shot. */
async function worktreeList(root: string): Promise<GitWorktree[]> {
  return parseWorktreeList((await gitAsync(root, ["worktree", "list", "--porcelain"])).stdout, root);
}

/** Awaited twin — for the poll paths (`worktrees()`, the scoped repo picker).
 *  One `git worktree list` per poll is small, but on a worktree-heavy repo it
 *  is one more synchronous spawn on the thread the PTY rides, several times a
 *  poll; routed through the pool it queues off the loop like everything else. */
async function worktreeListAsync(root: string): Promise<GitWorktree[]> {
  return parseWorktreeList((await gitAsync(root, ["worktree", "list", "--porcelain"])).stdout, root);
}

export async function worktrees(rootIn: unknown): Promise<GitWorktree[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const out = await worktreeListAsync(root);
  // The trunk, a branch's base and its behind-count are shared by the whole
  // worktree family: one object store, one set of refs, one config. So they are
  // resolved against the family's MAIN checkout — which `git worktree list`
  // always names first — rather than against whichever sibling was queried.
  //
  // This is what makes switching between the fourteen worktrees cheap. Keyed off
  // the queried checkout, `/git/worktrees?root=orbit-WEB-1001` and
  // `…?root=orbit-WEB-1002` computed the identical fourteen bases and trunk from
  // scratch — a fresh fan-out per sibling, which under interaction load pinned
  // the spawn pool with dozens queued behind the PTY. Keyed off the shared main
  // checkout they hit one another's caches, so the family is priced once.
  const refRoot = out[0]?.path ?? root;
  // How far each checkout has drifted from what it was branched off. One
  // rev-list per worktree, cached, and only for the ones on a real branch —
  // and all of them at once rather than one after another: seventeen serial
  // 200ms calls is the 1955ms this endpoint used to cost, all of it on the
  // thread carrying the terminal.
  await Promise.all(out.map(async (w) => {
    const base = w.branch === "(detached)" ? null : await baseOf(refRoot, w.branch);
    w.base = base;
    w.behindBase = base ? await behindBase(refRoot, w.branch, base) : 0;
  }));
  return out;
}

/**
 * The worktree list, plus how dirty each checkout is.
 *
 * Split from `worktrees()` because it costs a `git status` per checkout — a
 * dozen subprocesses on a worktree-heavy repo, which the repo picker already
 * pays for the same paths, but which callers like `discoverRepos` must not pay
 * twice. Run concurrently, so it's one status' worth of wall clock rather than
 * a dozen.
 *
 * The panel needs this for one reason: `syncFromBase` refuses to merge into a
 * dirty checkout, and a button that can only fail is worse than a disabled one.
 */
/**
 * Dirty counts, held briefly.
 *
 * `git status` per checkout is fifteen subprocesses on a worktree-heavy repo,
 * and even fully awaited that is fifteen spawns' worth of setup on the loop —
 * the last measurable cost in this endpoint once everything else was converted
 * (~200ms a call, on a 10s poll). The repo picker already statuses the same
 * paths on its own cache; this stops the two of them racing to re-derive the
 * same answer seconds apart.
 *
 * Short, and stretched by `backoff()` while a shell is in use: a dirty dot on a
 * checkout you are not looking at can be a few seconds old, and every write
 * clears it through run() anyway.
 */
const DIRTY_TTL_MS = 5_000;
const dirtyCache = new Map<string, { at: number; n: number }>();

/**
 * Lowest pid whose working directory is inside each path. Linux only (`/proc`),
 * read-only: one readlink per process, once per call, matched against every
 * path. Processes we may not read (other users') are skipped, and the scan
 * stops at 200 processes that live inside any worktree. Elsewhere, or on any failure, an empty map —
 * the rows then simply carry no pid. Not the server's own pid.
 */
function cwdOwners(paths: string[]): Map<string, number> {
  const found = new Map<string, number>();
  if (process.platform !== "linux") return found;
  let inside = 0;
  // Longest first: a worktree nested under the main checkout owns its processes.
  const byLength = [...paths].sort((a, b) => b.length - a.length);
  try {
    const pids = readdirSync("/proc").filter((n) => /^\d+$/.test(n)).map(Number).filter((n) => n !== process.pid).sort((a, b) => a - b);
    for (const pid of pids) {
      let cwd: string;
      try { cwd = readlinkSync(`/proc/${pid}/cwd`); } catch { continue; }
      const p = byLength.find((x) => cwd === x || cwd.startsWith(x + "/"));
      if (!p) continue;
      if (!found.has(p)) found.set(p, pid);
      if (++inside >= 200) break;
    }
  } catch { /* no /proc: no pids */ }
  return found;
}

export async function worktreesWithState(rootIn: unknown): Promise<GitWorktree[]> {
  const out = await worktrees(rootIn);
  const owners = cwdOwners(out.filter((w) => !w.bare).map((w) => w.path));
  for (const w of out) {
    const pid = owners.get(w.path);
    if (pid !== undefined) { w.pid = pid; w.busy = true; }
  }
  const ttl = DIRTY_TTL_MS * backoff();
  await Promise.all(out.map(async (w) => {
    if (w.bare) return; // no working tree to be dirty
    const hit = dirtyCache.get(w.path);
    if (hit && Date.now() - hit.at < ttl) { w.dirty = hit.n; return; }
    const r = await gitAsync(w.path, ["status", "--porcelain"]);
    // A checkout whose directory was deleted from under git answers non-zero;
    // "unknown" is honest there, and leaves the button enabled rather than
    // silently blocking on a status we never got.
    if (r.code === 0) {
      w.dirty = r.stdout.split("\n").filter(Boolean).length;
      if (dirtyCache.size > 200) dirtyCache.clear();
      dirtyCache.set(w.path, { at: Date.now(), n: w.dirty });
    }
  }));
  return out;
}
/**
 * Where a new worktree is allowed to land.
 *
 * safeAbs alone accepts any absolute path, which would let a caller plant a
 * full checkout anywhere the server can write — a served web root, an autostart
 * directory. So this is an allowlist of two shapes, and only two:
 *
 *   * `<repo>-<name>` beside the repo — the sibling layout, which is what the
 *     panel's own "+ add worktree" has always sent (`${root}-${branch}`) and
 *     what a worktree-per-ticket setup looks like on disk. It was NOT accepted
 *     here, so that button answered "worktree path must be under
 *     <repo>/.worktrees/" every single time it was pressed, for every user,
 *     since the first release. The rule and its only caller disagreed, and the
 *     rule was the one nobody read.
 *   * `<repo>/.worktrees/<name>` — the nested layout, kept because it was the
 *     documented one. It has a cost the sibling layout doesn't: the directory
 *     is untracked, so the repo reports itself dirty forever after.
 *
 * A prefix test is enough for both because the name is a single path segment:
 * `dirname` of the candidate must be exactly the repo's parent (so `../..`
 * cannot climb) and the basename must start with the repo's own.
 */
function worktreeSpot(root: string, abs: string): boolean {
  const nested = resolve(root, ".worktrees");
  if (abs !== nested && abs.startsWith(nested + sep)) return true;
  const parent = dirname(root);
  return dirname(abs) === parent && basename(abs).startsWith(basename(root) + "-");
}

/**
 * `startPoint` is what the new branch is cut from — a remote branch, when the
 * Remotes tab is the one asking. Omitted it means HEAD, which is right for
 * "start a new card from where I am" and wrong for "give me a checkout of
 * somebody's branch", and those are the two things this call is used for.
 */
export async function addWorktree(rootIn: string, pathIn: unknown, branch: string, newBranch: boolean, startPoint?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathIn); if (!abs) return { ok: false, error: "invalid path" };
  if (!worktreeSpot(root, abs)) {
    return { ok: false, error: `worktree path must be ${basename(root)}-<name> beside the repo, or under ${basename(root)}/.worktrees/` };
  }
  if (!validRef(branch)) return { ok: false, error: "invalid branch name" };
  let from: string[] = [];
  if (startPoint != null && startPoint !== "") {
    if (typeof startPoint !== "string" || !validRef(startPoint)) return { ok: false, error: "invalid start point" };
    if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", startPoint])).code !== 0) return { ok: false, error: `${startPoint} does not exist here — fetch first` };
    from = [startPoint];
  }
  const r = await runAsync(root, newBranch ? ["worktree", "add", "-b", branch, abs, ...from] : ["worktree", "add", abs, branch]);
  // Record what the new branch was cut from, so a later "sync" merges from its
  // REAL base instead of falling back to the trunk. Without this a card stacked
  // on another feature branch (base = ORBIT-…, not master) synced against master
  // and pulled in changes that never belonged on it — the exact failure this
  // config exists to prevent. Only for a genuinely new branch off a start point;
  // `git worktree add <path> <existing-branch>` adopts a branch whose base, if
  // any, is already recorded. `branch.*` config is shared across worktrees, so
  // writing it from the main root is visible from the new checkout.
  if (r.ok && newBranch && from.length) {
    await runAsync(root, ["config", `branch.${branch}.agentglassbase`, from[0]!]);
  }
  if (r.ok) seedFrom(root, abs);
  return r;
}

/** What git does not carry into a new worktree, from the repository's own
 *  `.worktreeinclude` — see worktreeseed.ts. Tracked paths are git's. */
export function seedFrom(root: string, worktree: string): SeedReport {
  // Still a blocking git per include path: seedWorktree asks through a sync
  // predicate, and its own `git check-ignore` beside it is sync too. Making
  // the seed async is worktreeseed's change, not this one.
  return seedWorktree(root, worktree, (rel) => git(root, ["ls-files", "--error-unmatch", "--", rel]).code === 0);
}
/**
 * Put a pull request's conflict somewhere you can actually work on it.
 *
 * GitHub only ever PREDICTS the conflict: "this branch has conflicts with the
 * base". Nothing has been merged anywhere, so there is nothing for a conflict
 * resolver — ours or anyone's — to resolve. This does the merge for real, and
 * it does it in a worktree of its own.
 *
 * A worktree rather than the checkout you are standing in, and that is the
 * whole safety story: your branch, your uncommitted work and your place in the
 * repository are untouched, a second attempt is idempotent, and if it goes
 * wrong the remedy is deleting a directory. A button that rewrites the tree you
 * are working in is a button people learn not to press.
 *
 * What comes back is where it happened and which files are in conflict — which
 * is exactly what the resolver already takes.
 */
export interface ConflictPrep {
  ok: boolean;
  /** The worktree the merge was done in. */
  root?: string;
  /** Relative paths, as git reports them. Empty with `ok` means the merge went
   *  through cleanly — the branch was only behind, not conflicting. */
  conflicts?: string[];
  /** The merge left nothing to resolve; the worktree holds a finished merge
   *  waiting to be pushed. */
  clean?: boolean;
  error?: string;
}

export async function prepareConflictMerge(rootIn: string, branch: string, base: string): Promise<ConflictPrep> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return { ok: false, error: g.error };
  if (!validRef(branch) || !validRef(base)) return { ok: false, error: "invalid branch name" };

  // Fresh refs first: merging a base the checkout last saw a week ago produces
  // a conflict that is nobody's, or hides one that is real.
  for (const argv of await fetchArgvs(root)) await gitAsync(root, argv);

  /*
   * The checkout that already has this branch, when there is one.
   *
   * The first version refused here — "already checked out at …" — which is a
   * fact, not an instruction, and left somebody staring at a button that could
   * not work. It is also the wrong answer: a checkout of that branch is exactly
   * where the merge belongs, and it is where they would have done it by hand.
   *
   * Only when it is CLEAN. Merging into somebody's half-finished work is the one
   * thing this whole design exists to avoid, so a dirty one is refused with the
   * two words that fix it.
   */
  const held = (await worktreeList(root)).find((w) => w.branch === branch && w.path !== root);
  if (held) {
    // Our own half-done merge first. Conflict markers ARE uncommitted changes,
    // so checking "is it dirty" before this refuses on the work the first
    // button just did — which it did, and the tests are why this order exists.
    const standing = await unmerged(held.path);
    if (standing.length) return { ok: true, root: held.path, conflicts: standing };
    // Then somebody else's. Not left to git: it only refuses when the merge
    // would touch the same files, so unrelated work in that checkout would have
    // been merged around silently — a branch quietly given a merge commit in a
    // tree somebody is using.
    const dirty = (await gitAsync(held.path, ["status", "--porcelain"])).stdout.trim();
    if (dirty) {
      return { ok: false, error: `${branch} is checked out at ${held.path}, and it has uncommitted changes — commit or stash them there and press again` };
    }
    return await mergeInto(held.path, base);
  }

  // Beside the repo, named for the pull request's branch — the same shape the
  // worktree guard already allows, so this cannot write outside it.
  const abs = `${root}-conflict-${branch.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60)}`;
  const already = (await worktreeList(root)).find((w) => w.path === abs);
  if (!already) {
    const local = (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    // Adopt the local branch when there is one; otherwise cut it from the
    // remote. `-b` against an existing branch is an error, and adopting a
    // branch that only exists on the remote is not possible.
    // A branch neither here nor fetched is a fact about the checkout, not a
    // git failure to quote: say what to do about it.
    if (!local && (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).code !== 0) {
      return { ok: false, error: `${branch} is not in this checkout — it is not fetched from origin. Fetch it (git fetch origin ${branch}) and press again` };
    }
    const add = local
      ? await runAsync(root, ["worktree", "add", abs, branch])
      : await runAsync(root, ["worktree", "add", "-b", branch, abs, `origin/${branch}`]);
    if (!add.ok) return { ok: false, error: add.error ?? "could not cut a worktree" };
    seedFrom(root, abs);
  }
  return await mergeInto(abs, base);
}

/** The files git has marked as unmerged — the resolver's whole input. */
async function unmerged(where: string): Promise<string[]> {
  return (await gitAsync(where, ["diff", "--name-only", "--diff-filter=U"])).stdout
    .split("\n").map((l) => l.trim()).filter(Boolean);
}

/**
 * The merge itself, wherever it is happening.
 *
 * `--no-edit` so it cannot sit waiting on an editor nobody can see, and
 * `origin/<base>` rather than `<base>` because the local copy of the base is
 * exactly what tends to be stale.
 */
async function mergeInto(where: string, base: string): Promise<ConflictPrep> {
  // Already mid-merge from a previous press: report where it stands rather than
  // running `git merge` again, which refuses and says nothing useful.
  const standing = await unmerged(where);
  if (standing.length) return { ok: true, root: where, conflicts: standing };

  const merged = await gitAsync(where, ["merge", "--no-edit", `origin/${base}`]);
  const conflicts = await unmerged(where);
  if (conflicts.length) return { ok: true, root: where, conflicts };
  if (merged.code === 0) return { ok: true, root: where, conflicts: [], clean: true };
  // Merged badly and left nothing marked: not a conflict, something else — a
  // hook, an unrelated history. Say what git said rather than inventing a
  // conflict that is not there.
  return { ok: false, root: where, error: (merged.stderr || merged.stdout || "the merge did not complete").trim().slice(0, 300) };
}

/**
 * Ignored paths that are output, not work — safe to leave out of "here is what
 * you lose", because deleting them costs a rebuild and nothing else.
 *
 * Deliberately short, and matched on whole path segments. Every name here is
 * one whose contents are reproducible from the repo by definition of the tool
 * that writes it. `dist`, `build`, `target`, `out` and `.cache` are NOT here
 * and are not oversights: they're plausible directory names for real sources in
 * a repo somebody else laid out, and the cost of being wrong is asymmetric —
 * over-listing makes a confirmation dialog longer, under-listing deletes work.
 */
const REBUILDABLE = new Set([
  "__pycache__", ".mypy_cache", ".ruff_cache", ".pytest_cache", ".tox",
  "node_modules", ".venv", "venv", ".turbo", ".parcel-cache", ".next",
  ".gradle", ".eggs", ".nyc_output", ".sass-cache", "htmlcov", "coverage",
  ".DS_Store",
]);
const rebuildable = (rel: string): boolean =>
  rel.split("/").some((seg) => REBUILDABLE.has(seg) || seg.endsWith(".egg-info")) ||
  /\.(pyc|pyo)$/.test(rel);

/**
 * How many paths a report names before it starts counting.
 *
 * Twelve, back when this filled a text `confirm()` and the list was only ever
 * read. It now fills a scrolling modal where each row is a thing you can TICK,
 * so anything past the cap is not merely unmentioned — it cannot be rescued at
 * all, and the count that replaces it offers no way to get at it. On a real
 * checkout twelve hid eight entries.
 *
 * Sixty scrolls fine and comfortably clears the worst checkout here (34).
 * Entries are sorted safe-and-small first, so a cap that does bite still bites
 * the build output rather than the notes.
 */
const LEFTOVERS_MAX = 60;
/** Ignored directories opened up to see what's inside — one git call each. */
const EXPAND_MAX = 8;
/** Above this, two same-sized files are called `differs` rather than read.
 *  Being wrong here only over-reports: it lists an entry that had nothing to
 *  lose, and refuses to pre-select it. Reading 12 MB to say "identical" is not
 *  worth blocking the dialog for. */
const COMPARE_MAX_BYTES = 2 * 1024 * 1024;
/** Files walked when measuring a directory. Past it the size is a floor, which
 *  is all the number is for — nobody needs `dist/` weighed precisely. */
const WALK_MAX = 4000;

/** How many children a wholly-ignored directory is broken into before it stays
 *  one row. Past this it is a build output or a dependency tree, and forty rows
 *  of it would bury the file the list exists for. */
const CHILDREN_MAX = 40;

/**
 * The immediate children of a directory git refused to look inside, as paths
 * relative to the worktree. Directories keep their trailing slash so the rest
 * of the pipeline treats them as directories.
 *
 * Falls back to the directory itself when it is too crowded to be worth
 * splitting, or unreadable — both of which have to keep the entry on the list
 * rather than drop it.
 */
function readOneLevel(worktree: string, dir: string): string[] {
  const rel = dir.endsWith("/") ? dir.slice(0, -1) : dir;
  try {
    const kids = readdirSync(join(worktree, rel), { withFileTypes: true });
    if (!kids.length || kids.length > CHILDREN_MAX) return [dir];
    return kids.map((k) => `${rel}/${k.name}${k.isDirectory() ? "/" : ""}`);
  } catch { return [dir]; }
}

/** Entries walked looking for foreign owners before the answer becomes "at
 *  least this many". One is already enough to block the removal; the rest of
 *  the count is only there to make the message honest. */
const OWNER_SCAN_MAX = 20_000;

/**
 * Paths in this checkout that belong to somebody else.
 *
 * A repo built with docker-compose gets `tmp/`, `.mypy_cache/` and
 * `.ruff_cache/` written by a container running as root, straight into the
 * bind-mounted worktree. They are root:root on the host, so nothing the user
 * runs can delete them — and `git worktree remove --force` finds that out
 * halfway through, AFTER it has already deleted the worktree's registration.
 * What is left is a directory that is no longer a worktree of anything, with
 * some of its tracked files gone: measured on a real repo, 1450 files deleted
 * out of one checkout and its registration destroyed, while the root-owned
 * caches sat there untouched.
 *
 * So this is a precondition, not a diagnosis after the fact.
 *
 * Reported per top-level directory because that is the unit that gets fixed:
 * one `chown -R` on `tmp/` settles the four hundred files under it.
 */
export function foreignOwned(dir: string): BlockedByOwner | null {
  const me = typeof process.getuid === "function" ? process.getuid() : -1;
  if (me < 0) return null; // no uids to compare (Windows) — nothing to claim
  const tops = new Set<string>();
  const owners = new Set<string>();
  let count = 0, seen = 0, more = false;

  const walk = (abs: string, top: string): void => {
    if (seen >= OWNER_SCAN_MAX) { more = true; return; }
    let entries;
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (seen++ >= OWNER_SCAN_MAX) { more = true; return; }
      const child = join(abs, e.name);
      if (e.isSymbolicLink()) continue; // the link is ours even when the target isn't
      let st;
      try { st = statSync(child); } catch { continue; }
      if (st.uid !== me) {
        count++;
        tops.add(top || e.name);
        owners.add(String(st.uid));
        // No need to descend: the whole subtree goes in one chown, and walking
        // 30k root-owned cache files to raise a number nobody reads is waste.
        if (e.isDirectory()) continue;
      } else if (e.isDirectory()) {
        walk(child, top || e.name);
      }
    }
  };
  walk(dir, "");
  if (!count) return null;
  return {
    count, more,
    paths: [...tops].sort().slice(0, 12),
    // uid 0 is root everywhere; anything else is named by number, which is
    // still what `chown` wants.
    owners: [...owners].map((u) => (u === "0" ? "root" : `uid ${u}`)),
  };
}

/** The repository's main working checkout — where a rescued file belongs.
 *  `git worktree list` puts it first; that is its documented order, and it is
 *  the one entry whose `.git` is a real directory rather than a file. */
async function mainCheckout(root: string): Promise<string> {
  return (await worktreeList(root))[0]?.path ?? root;
}

/** Bytes under `p`, recursive, bounded. -1 when it can't be read at all. */
function sizeOf(p: string): number {
  try {
    const st = statSync(p);
    if (!st.isDirectory()) return st.size;
    let total = 0, seen = 0;
    const walk = (d: string): void => {
      if (seen >= WALK_MAX) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (seen++ >= WALK_MAX) return;
        const child = join(d, e.name);
        // Never follow a symlink out of the tree we're measuring.
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) walk(child);
        else { try { total += statSync(child).size; } catch { /* vanished mid-walk */ } }
      }
    };
    walk(p);
    return total;
  } catch { return -1; }
}

/**
 * What the main checkout has at this path, and how big the worktree's copy is.
 *
 * "Same" has to mean byte-identical, because the entire consequence of the
 * answer is that the entry stops being shown at all. Size first (one stat, and
 * it settles most of them), contents only when the sizes match and the file is
 * small enough to be worth reading.
 *
 * Directories are never called "same": proving it means walking both trees, and
 * the answer that costs nothing — list it, don't pre-select it — is already the
 * safe one.
 */
async function compareToMain(main: string, worktree: string, rel: string): Promise<{ vsMain: "same" | "absent" | "differs"; bytes: number }> {
  const clean = rel.endsWith("/") ? rel.slice(0, -1) : rel;
  const mine = join(worktree, clean);
  const theirs = join(main, clean);
  const bytes = sizeOf(mine);
  let a, b;
  try { a = statSync(mine); } catch { return { vsMain: "absent", bytes }; }
  try { b = statSync(theirs); } catch { return { vsMain: "absent", bytes }; }
  if (a.isDirectory() || b.isDirectory()) return { vsMain: "differs", bytes };
  if (a.size !== b.size) return { vsMain: "differs", bytes };
  if (a.size > COMPARE_MAX_BYTES) return { vsMain: "differs", bytes };
  try {
    const [x, y] = await Promise.all([Bun.file(mine).arrayBuffer(), Bun.file(theirs).arrayBuffer()]);
    return { vsMain: Buffer.from(x).equals(Buffer.from(y)) ? "same" : "differs", bytes };
  } catch { return { vsMain: "differs", bytes }; }
}

/**
 * What `git worktree remove` would delete here that git would never warn about.
 *
 * The whole point is the ignored files. Git refuses to remove a worktree with
 * modified or untracked files, so those already have a guard; ignored ones have
 * none, and `remove` (no `--force`) deletes them silently — measured, not
 * assumed: a worktree whose only content is a gitignored `secrets.env` reports
 * `status --porcelain` empty and is removed with exit 0, file included.
 *
 * On a real checkout that is `compose/envs/*.env` and a page of local notes
 * sitting beside four hundred `__pycache__/` directories, so the ignored list
 * is filtered through REBUILDABLE — otherwise the noise buries the one line
 * that mattered, and a dialog nobody reads guards nothing.
 *
 * `--ignored` in its traditional mode, not `=matching`: it collapses an ignored
 * directory to one entry instead of listing every file under it, which is the
 * difference between 403 lines and 3356 on this repo, and 100ms of work.
 */
export async function worktreeLeftovers(rootIn: string, pathIn: unknown): Promise<WorktreeLeftovers> {
  const root = await repoRootAsync(rootIn);
  const abs = safeAbs(pathIn);
  if (!root || !abs) return { path: String(pathIn ?? ""), entries: [], more: 0, skipped: 0, identical: 0, error: "invalid path" };
  // Only a path this repo actually owns as a worktree, so this can't be used to
  // enumerate arbitrary directories through the API.
  if (!(await worktreeList(root)).some((w) => w.path === abs)) {
    return { path: abs, entries: [], more: 0, skipped: 0, identical: 0, error: "not a worktree of this repository" };
  }
  const r = await gitAsync(abs, ["-c", "core.quotePath=false", "status", "--porcelain=v1", "--ignored"]);
  // A directory git can't read is not an empty one. Say so, and let the caller
  // present it as a reason to keep the worktree rather than a green light.
  if (r.code !== 0) return { path: abs, entries: [], more: 0, skipped: 0, identical: 0, error: r.stderr.trim() || "could not read that checkout" };

  const parse = (out: string): { code: string; rel: string }[] =>
    out.split("\n").filter((l) => l.length >= 4).map((l) => ({
      code: l.slice(0, 2),
      // Quoted when the path has odd bytes in it; core.quotePath=false keeps
      // UTF-8 readable, and the quotes that remain are honest about the rest.
      rel: l.slice(3).replace(/^"|"$/g, ""),
    })).filter((e) => e.rel);

  const work: string[] = [];    // modified / untracked — git already guards these
  const ignored: string[] = []; // the ones nothing guards
  const dirs: string[] = [];    // ignored directories worth looking inside
  let skipped = 0;
  for (const { code, rel } of parse(r.stdout)) {
    if (code !== "!!") { work.push(rel); continue; }
    if (rebuildable(rel)) { skipped++; continue; }
    if (rel.endsWith("/")) dirs.push(rel); else ignored.push(rel);
  }

  // A directory whose every entry is ignored collapses to one line — `cfg/`,
  // not `cfg/local.env` and `cfg/__pycache__/`. That single line is both too
  // alarming and too vague: it can be nothing but a cache, or it can be the one
  // env file you needed, and it reads identically either way. So look inside
  // the ones we don't already recognise, one level, and let the names speak.
  //
  // Bounded, and only ever a handful in practice: a directory collapses only
  // when it holds nothing tracked at all. Past the cap the directory keeps its
  // own name in the list, which over-reports rather than under-reports.
  const expand = dirs.slice(0, EXPAND_MAX);
  ignored.push(...dirs.slice(EXPAND_MAX));
  const inner = await Promise.all(expand.map((d) =>
    gitAsync(abs, ["-c", "core.quotePath=false", "status", "--porcelain=v1", "--ignored=matching", "--", d])));
  for (let i = 0; i < expand.length; i++) {
    const dir = expand[i]!;
    const entries = inner[i]!.code === 0 ? parse(inner[i]!.stdout).filter((e) => e.code === "!!") : [];
    // Git will not descend when the ignore rule names the DIRECTORY — a
    // `.gitignore` line of `.specs/` makes `--ignored=matching -- .specs/`
    // answer `.specs/` again, forever. That is the common shape, and left here
    // it costs the whole feature: an undivided `.specs/` is "differs" against
    // the main checkout's own `.specs/`, so it can never be pre-ticked and the
    // rescue would refuse it as already-existing. The one file inside that
    // nobody has a copy of never gets offered.
    //
    // So when git says nothing new, read the directory. One level: deeper turns
    // a screenshots folder into forty rows, and the directory is the useful
    // unit anyway.
    const useful = entries.filter((e) => e.rel !== dir);
    if (!useful.length) { for (const child of readOneLevel(abs, dir)) { if (rebuildable(child)) skipped++; else ignored.push(child); } continue; }
    for (const { rel } of useful) { if (rebuildable(rel)) skipped++; else ignored.push(rel); }
  }

  // Now the question that turns a warning into an offer: what does the main
  // checkout already have at each of these paths? A worktree is a second copy
  // of the repo, so most of this list is a duplicate of a file sitting safely
  // in the main checkout — on the repo this was built for, 20 of 34.
  const main = await mainCheckout(root);
  const entries: LeftoverEntry[] = [];
  let identical = 0;
  // Work git would have stopped for goes first: if there is any, the answer is
  // "don't do this" and it should be the first thing read.
  for (const rel of [...work, ...ignored]) {
    const cmp = await compareToMain(main, abs, rel);
    if (cmp.vsMain === "same") { identical++; continue; }
    entries.push({ path: rel, bytes: cmp.bytes, dir: rel.endsWith("/"), vsMain: cmp.vsMain });
  }
  // Safe-to-rescue first, then by size ascending. Notes are small and unique;
  // build output is large and already-there. Sorting this way is what stops a
  // 708K directory of screenshots hiding behind 22 MB of `dist/` in a list that
  // gets cut at twelve.
  entries.sort((a, b) =>
    Number(a.vsMain === "differs") - Number(b.vsMain === "differs") || a.bytes - b.bytes || a.path.localeCompare(b.path));
  // Asked here rather than at removal time so the dialog can say "this one
  // can't go" while there is still a decision to make about it.
  const blocked = foreignOwned(abs);
  return {
    path: abs, entries: entries.slice(0, LEFTOVERS_MAX),
    more: Math.max(0, entries.length - LEFTOVERS_MAX), skipped, identical,
    ...(blocked ? { blocked } : {}),
  };
}

/** How long one rescued path may take to copy before the copy is ended. */
export const RESCUE_COPY_LIMIT_MS = 10 * 60_000;

/**
 * Copy chosen leftovers out of a worktree and into the main checkout, at the
 * same relative path, before the worktree is removed.
 *
 * The main checkout rather than an invented archive directory, because that is
 * where these files already live: this repo's `.specs/` in the main checkout
 * holds 157 of exactly these notes, and the worktree's three are simply the
 * ones that never made it back. A rescue folder would be a second place to
 * look for the same thing.
 *
 * Refuses to overwrite. That is the whole safety property: a "rescue" that
 * clobbers the main checkout's `tmp/` or `dist/` with the dying worktree's
 * version is the exact accident this feature exists to prevent, and it would
 * happen silently. Callers that genuinely want that must delete the target
 * themselves; there is no force flag, on purpose.
 *
 * Every path is re-derived from the worktree root here rather than trusted from
 * the request, so `../` in a relative path lands outside and is rejected rather
 * than reaching into the filesystem.
 */
export async function rescueLeftovers(rootIn: string, pathIn: unknown, relsIn: unknown): Promise<GitActionResult & { copied?: string[]; skipped?: { path: string; why: string }[] }> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathIn); if (!abs) return { ok: false, error: "invalid path" };
  if (!(await worktreeList(root)).some((w) => w.path === abs)) return { ok: false, error: "not a worktree of this repository" };
  const main = await mainCheckout(root);
  if (main === abs) return { ok: false, error: "that is the main checkout — nothing to rescue it into" };
  if (!Array.isArray(relsIn)) return { ok: false, error: "no paths given" };
  const rels = relsIn.filter((r): r is string => typeof r === "string" && !!r).slice(0, 500);

  const copied: string[] = [];
  const skipped: { path: string; why: string }[] = [];
  for (const rel of rels) {
    const clean = rel.endsWith("/") ? rel.slice(0, -1) : rel;
    const from = resolve(abs, clean);
    const to = resolve(main, clean);
    // Both ends have to stay inside their tree. `resolve` has already collapsed
    // any `..`, so this catches it wherever it appeared in the string.
    if (from !== abs && !from.startsWith(abs + sep)) { skipped.push({ path: rel, why: "outside the worktree" }); continue; }
    if (to !== main && !to.startsWith(main + sep)) { skipped.push({ path: rel, why: "outside the main checkout" }); continue; }
    if (existsSync(to)) { skipped.push({ path: rel, why: "already exists in the main checkout" }); continue; }
    if (!existsSync(from)) { skipped.push({ path: rel, why: "no longer in the worktree" }); continue; }
    try {
      mkdirSync(dirname(to), { recursive: true });
      // `cp -R` rather than a hand-rolled walk: it is one spawn for a file or a
      // whole tree, and it preserves what a copy of somebody's notes should
      // preserve. `-n` is a second refusal to clobber behind the check above.
      //
      // Beside the loop (spawnOut). It was a blocking spawn with no limit at
      // all, on the server's only thread: copying a tree of a few GB out of a
      // worktree held every panel until `cp` was done. A limit of ten minutes
      // now ends a copy that hangs (a dead network mount), and a copy that was
      // ended is reported as not copied, whatever part of it arrived.
      const p = await spawnOut(["cp", "-Rn", from, to], { timeoutMs: RESCUE_COPY_LIMIT_MS });
      if (p.killed || p.exitCode !== 0) { skipped.push({ path: rel, why: p.stderr.trim() || (p.killed ? "copy took too long and was stopped" : "copy failed") }); continue; }
      // Look, rather than believe the exit code. `cp -n` returns 0 when it
      // declines to overwrite, and a caller about to delete the original needs
      // "it is there" to mean the file is there. Five screenshots were reported
      // copied, were not on disk, and the checkout holding them was removed
      // straight after — the cause is still unknown, so this closes the hole
      // the cause can come through.
      if (!existsSync(to)) { skipped.push({ path: rel, why: "copy reported success but nothing arrived" }); continue; }
      copied.push(rel);
    } catch (e) { skipped.push({ path: rel, why: String(e) }); }
  }
  return { ok: skipped.length === 0, copied, skipped, ...(skipped.length ? { error: `${skipped.length} of ${rels.length} not copied` } : {}) };
}

/**
 * Put back the administrative entry `git worktree remove` deletes first.
 *
 * Its removal is not atomic: the registration under `.git/worktrees/<name>`
 * goes before the files do, so a removal that fails partway — a root-owned
 * cache it cannot unlink — leaves a full directory that is no longer a worktree
 * of anything. `git worktree repair` does not help: it relinks a worktree that
 * MOVED, and refuses here because the directory it would point at is gone.
 *
 * Rebuilding it by hand is three small files and a `reset`, which is what git
 * itself writes. The reset restores the index from HEAD without touching the
 * working tree, so tracked files that survived stay exactly as they are and the
 * ones the failed removal did delete show up as deletions to restore, rather
 * than as a checkout nobody can read.
 */
async function restoreRegistration(root: string, abs: string, branch: string): Promise<boolean> {
  try {
    const dotgit = join(abs, ".git");
    if (!existsSync(dotgit)) return false;
    // The name git used, read back out of the worktree's own .git pointer, so
    // this cannot invent a different one.
    const ref = readFileSync(dotgit, "utf8").replace(/^gitdir:\s*/, "").trim();
    const name = basename(ref);
    if (!name) return false;
    const admin = join(gitDir(root) ?? join(root, ".git"), "worktrees", name);
    if (existsSync(admin)) return false; // still registered — nothing to undo
    mkdirSync(admin, { recursive: true });
    writeFileSync(join(admin, "gitdir"), `${dotgit}\n`);
    writeFileSync(join(admin, "commondir"), "../..\n");
    writeFileSync(join(admin, "HEAD"), branch && branch !== "(detached)" ? `ref: refs/heads/${branch}\n` : "");
    await gitAsync(abs, ["reset", "-q"]);
    return true;
  } catch { return false; }
}

/**
 * Hand a worktree's files back to the user, through the system's own auth
 * dialog, so the removal it blocks can proceed.
 *
 * Three deliberate limits, because this is the only place in the app that
 * reaches root:
 *
 *   1. `pkexec`, not `sudo`. The password prompt is the desktop's, it shows the
 *      exact command being elevated, and this process never sees, stores or
 *      transports the password. An input of our own asking for a sudo password
 *      is the thing not to build, whatever it would save.
 *   2. `chown` and nothing else. Never `rm` as root. Root's job is to give the
 *      files back; the deletion still happens as the user afterwards, subject
 *      to every check that already exists. The worst outcome of a bug here is
 *      that a directory the user owns becomes a directory the user owns.
 *   3. The path is not taken from the caller. It has to match a worktree this
 *      repository currently reports, so a crafted request cannot point root at
 *      an arbitrary directory. Arguments go as an array — there is no shell to
 *      inject into.
 */
/** How long the pkexec password prompt may stay open before the chown gives up. */
const CHOWN_DIALOG_MS = 120_000;

export async function fixWorktreeOwnership(rootIn: string, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathIn); if (!abs) return { ok: false, error: "invalid path" };
  // Only a path git itself vouches for, and never the checkout we are in.
  if (abs === root) return { ok: false, error: "that is the main checkout" };
  // Must be a *live* worktree, not a prunable one: a prunable entry is a broken
  // registration whose gitdir points nowhere valid, and an attacker with write
  // access to the repo can fabricate one aimed at an arbitrary root-owned path.
  // Trusting it here would point `pkexec chown -R` at that path — a privilege
  // escalation. `git worktree list` flags such entries prunable, so we require a
  // non-prunable match before handing the path to root.
  if (!(await worktreeList(root)).some((w) => w.path === abs && !w.prunable)) return { ok: false, error: "not a worktree of this repository" };
  if (!foreignOwned(abs)) return { ok: true, output: "already yours" };

  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  const gid = typeof process.getgid === "function" ? process.getgid() : -1;
  if (uid < 0 || gid < 0) return { ok: false, error: "no user to hand ownership to on this platform" };

  // Awaited: pkexec waits on a password dialog, and a blocking spawn held the
  // loop (every terminal with it) for as long as the user took to answer.
  //
  // Bounded: this runs inside the root's write turn, so a dialog left open
  // would hold every git write on that repository for as long as it stayed up.
  // The turn is kept (not released before the dialog) because the worktree
  // check above and the chown must stay one step: let a remove or add run in
  // between and root could be pointed at whatever sits at that path by then.
  // Through the spawn broker: a fork of the server stalls every request.
  const ran = await runChild(["pkexec", "chown", "-R", `${uid}:${gid}`, "--", abs], { timeoutMs: CHOWN_DIALOG_MS });
  // pkexec runs setuid root, so the timeout's kill (as the user) fails with
  // EPERM and the dialog can outlive this turn: an answer given later still
  // runs chown -R, on a check made minutes ago, and may stop halfway. So say
  // so instead of "try again", which invites a second dialog.
  if (ran.timedOut) return { ok: false, error: "the password prompt was not answered in time. It may still be open: close it, because answering it later can still change ownership, possibly only in part. Then check the folder and try again" };
  const p = { exitCode: ran.code ?? 127 };
  const err = (ran.stderr || ran.error || "").trim();
  if (p.exitCode === 126 || /dismissed|not authorized/i.test(err)) return { ok: false, error: "cancelled" };
  if (p.exitCode !== 0) return { ok: false, error: err || `pkexec exited ${p.exitCode}` };
  // Verified, not assumed: pkexec can succeed while chown skips something.
  const left = foreignOwned(abs);
  return left
    ? { ok: false, error: `still ${left.count}${left.more ? "+" : ""} files owned by ${left.owners.join(", ")}` }
    : { ok: true, output: "ownership restored" };
}

export async function removeWorktree(rootIn: string, pathIn: unknown, force: boolean): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathIn); if (!abs) return { ok: false, error: "invalid path" };
  if (abs === root) return { ok: false, error: "can't remove the current worktree" };
  // Must be a worktree git reports for THIS root — the same check its siblings
  // (worktreeLeftovers, rescueLeftovers, fixWorktreeOwnership) all make. Without
  // it, a linked worktree of a *different* repo makes `git worktree remove` fail
  // and the restoreRegistration fallback below fabricates a phantom registration
  // inside this repo's .git, corrupting its metadata.
  if (!(await worktreeList(root)).some((w) => w.path === abs)) return { ok: false, error: "not a worktree of this repository" };

  // Refuse rather than start something that cannot finish. Git deletes the
  // registration before the files, so "try it and see" is not free: the failure
  // mode is a directory that is no longer a worktree, missing some of its
  // tracked files, with the undeletable ones still sitting there.
  const blocked = foreignOwned(abs);
  if (blocked) {
    const what = blocked.paths.map((p) => `${basename(abs)}/${p}`).join(" ");
    return {
      ok: false,
      error: `${blocked.count}${blocked.more ? "+" : ""} files here belong to ${blocked.owners.join(", ")} — a container wrote them. `
        + `Nothing can delete them as you, and a partial removal would leave this directory orphaned.\n\n`
        + `Fix it first:\n  sudo chown -R "$(id -un):$(id -gn)" ${what}`,
    };
  }

  // The branch, captured while the worktree is still registered — it is what
  // the registration has to be rebuilt from if the removal fails anyway.
  const branch = (await worktreeList(root)).find((w) => w.path === abs)?.branch ?? "";
  const r = await runAsync(root, force ? ["worktree", "remove", "--force", abs] : ["worktree", "remove", abs]);
  if (!r.ok && existsSync(abs) && await restoreRegistration(root, abs, branch)) {
    return { ...r, error: `${r.error ?? "worktree remove failed"} — the worktree is still registered; nothing was left orphaned` };
  }
  if (r.ok) { forgetWorktreeBranch(abs); clearFlowDone(abs); }
  return r;
}

/** `git worktree unlock` — a locked worktree refuses removal and pruning. Same
 *  guard as removal: the path must be one git reports for THIS root. */
export async function unlockWorktree(rootIn: string, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathIn); if (!abs) return { ok: false, error: "invalid path" };
  if (!(await worktreeList(root)).some((w) => w.path === abs)) return { ok: false, error: "not a worktree of this repository" };
  return await runAsync(root, ["worktree", "unlock", abs]);
}

export async function checkout(rootIn: string, name: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name)) return { ok: false, error: "invalid branch name" };
  return await runAsync(root, ["checkout", name, "--"]); // -- so a name matching a tracked path can't silently revert that file
}
export async function createBranch(rootIn: string, name: string, from?: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name)) return { ok: false, error: "invalid branch name" };
  if (from && !validHash(from)) return { ok: false, error: "invalid start commit" };
  return await runAsync(root, from ? ["checkout", "-b", name, from] : ["checkout", "-b", name]); // create + switch
}
export async function deleteBranch(rootIn: string, name: string, force: boolean): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!validRef(name)) return { ok: false, error: "invalid branch name" };
  if (await isProtected(root, name)) return { ok: false, error: `${name} is protected — unprotect it in the Branches tab to delete it` };
  if ((await gitAsync(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() === name) return { ok: false, error: `${name} is checked out here — switch away before deleting it` };
  return await runAsync(root, ["branch", force ? "-D" : "-d", name]);
}

/** Commits on `name` that no other branch (local or remote) holds: what deleting
 *  it would strand. Newest first, capped; null when git cannot say. */
export async function branchOnlyHere(rootIn: unknown, name: string): Promise<{ count: number; shared: number; commits: { shortHash: string; subject: string }[] } | null> {
  const root = await repoRootAsync(rootIn);
  if (!root || !name || name.startsWith("-")) return null;
  const r = await gitAsync(root, ["log", "-n20", `--pretty=format:%h${US}%s`, `refs/heads/${name}`, "--not", `--exclude=refs/heads/${name}`, "--branches", "--remotes"]);
  if (r.code !== 0) return null;
  const c = await gitAsync(root, ["rev-list", "--count", `refs/heads/${name}`, "--not", `--exclude=refs/heads/${name}`, "--branches", "--remotes"]);
  const commits = r.stdout.split("\n").filter(Boolean).map((l) => { const [shortHash, subject] = l.split(US); return { shortHash, subject: subject || "" }; });
  const count = c.code === 0 ? Number(c.stdout.trim()) || commits.length : commits.length;
  // Shared = commits just below the only-here run that another ref also has: the boundary of that run. 0 for a never-pushed branch.
  const b = await gitAsync(root, ["rev-list", "--boundary", "-n40", `refs/heads/${name}`, "--not", `--exclude=refs/heads/${name}`, "--branches", "--remotes"]);
  const shared = b.code === 0 ? Math.min(3, b.stdout.split("\n").filter((l) => l.startsWith("-")).length) : 0;
  return { count, shared, commits };
}

export async function log(rootIn: unknown, limit = 100): Promise<GitCommit[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const n = Math.max(1, Math.min(500, limit | 0));
  const fmt = `%H${US}%h${US}%s${US}%an${US}%ar${US}%D`;
  const r = await gitAsync(root, ["log", `-n${n}`, `--pretty=format:${fmt}`]);
  const out: GitCommit[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [hash, shortHash, subject, author, date, refs] = line.split(US);
    out.push({ hash, shortHash, subject: subject || "", author: author || "", date: date || "", refs: refs || "" });
  }
  return out;
}

/** The diff a single commit introduced (vs its first parent), as FileChanges. */
export async function commitDiff(rootIn: unknown, hash: string): Promise<GitFileChange[]> {
  const root = await repoRootAsync(rootIn);
  if (!root || !validHash(hash)) return [];
  // vs first parent (matches the comment) + UTF-8 paths.
  const r = await gitAsync(root, ["-c", "core.quotePath=false", "show", hash, "--no-color", "--first-parent", "--format=", "--unified=3"]);
  return parseDiff(root, r.stdout, false);
}

/**
 * The difference between two refs, in the shape a branch-comparison dialog
 * wants: how far ahead/behind each side is, and the diff between the two
 * tips. A three-dot range — `other...base` — compares the merge-base, so
 * the diff is "what your side changed", not the full downstream drift.
 */
/** The `other` of a compare that means the working tree. */
const WORKTREE = "@worktree";
export async function compareRefs(rootIn: unknown, baseIn: unknown, otherIn: unknown): Promise<{ ok: boolean; ahead?: GitCommit[]; behind?: GitCommit[]; diff?: GitFileChange[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, error: "not a git repository root" };
  const base = typeof baseIn === "string" ? baseIn.trim() : "";
  const other = typeof otherIn === "string" ? otherIn.trim() : "";
  if (!base || !other) return { ok: false, error: "two refs are required" };
  // git log is silent about refs it cannot resolve — an empty ahead/behind is
  // indistinguishable from a real \"nothing to compare\" unless we ask.
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])).code !== 0) return { ok: false, error: `${base} is not a commit` };
  // `@worktree` is not a ref: it means "the files as they are on disk". A real
  // ref cannot be spelled with an `@` alone plus letters, so it never collides.
  if (other === WORKTREE) {
    const out = await gitAsync(root, ["-c", "core.quotePath=false", "diff", base, "--no-color", "--unified=3", "--"]);
    return { ok: true, ahead: [], behind: [], diff: parseDiff(root, out.stdout, false) };
  }
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${other}^{commit}`])).code !== 0) return { ok: false, error: `${other} is not a commit` };
  const fmt = `%H${US}%h${US}%s${US}%an${US}%ar${US}%D`;
  // Ahead: commits base has that other lacks (other..base).
  const aheadOut = await gitAsync(root, ["log", "--pretty=format:" + fmt, `${other}..${base}`]);
  // Behind: commits other has that base lacks (base..other).
  const behindOut = await gitAsync(root, ["log", "--pretty=format:" + fmt, `${base}..${other}`]);
  const parse = (text: string): GitCommit[] => text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, subject, author, date, refs] = line.split(US);
      return { hash, shortHash, subject: subject || "", author: author || "", date: date || "", refs: refs || "" };
    });
  const diffOut = await gitAsync(root, ["-c", "core.quotePath=false", "diff", `${other}...${base}`, "--no-color", "--unified=3"]);
  return {
    ok: true,
    ahead: parse(aheadOut.stdout),
    behind: parse(behindOut.stdout),
    diff: parseDiff(root, diffOut.stdout, false),
  };
}

/**
 * Every ref a compare dialog could pick: local branches, tags, then remote
 * branches. Short names, roughly grouped, so a ref menu reads like a menu.
 */
export async function refs(rootIn: unknown): Promise<{ ok: boolean; refs?: string[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, error: "not a git repository root" };
  const out: string[] = [];
  for (const [prefix, re] of [
    ["refs/heads", null],
    ["refs/tags", null],
    ["refs/remotes", /\/HEAD$/],
  ] as const) {
    const r = await gitAsync(root, ["for-each-ref", "--format=%(refname:short)", prefix]);
    for (const line of r.stdout.split("\n")) {
      if (!line) continue;
      if (re && re.test(line)) continue;
      out.push(line);
    }
  }
  return { ok: true, refs: out };
}

/** Configured remotes, with a branch count each so the list says something
 *  before you drill into it. `remote -v` lists fetch and push separately, and
 *  they differ on a fork setup (push to yours, fetch from upstream). */
export async function remotes(rootIn: unknown): Promise<GitRemote[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const counts = new Map<string, number>();
  for (const line of (await gitAsync(root, ["for-each-ref", "--format=%(refname:short)", "refs/remotes"])).stdout.split("\n")) {
    const name = line.split("/")[0];
    // Count `origin/x`, never `origin` on its own.
    //
    // That bare line IS `refs/remotes/origin/HEAD`: `%(refname:short)` shortens
    // a remote's HEAD all the way down to the remote's name, so the obvious
    // guard — skipping refs that end in `/HEAD` — silently matches nothing.
    // It is a pointer at another ref in this same list, and remoteBranches()
    // drops it, so counting it made the tab claim 790 over a list of 789.
    if (name && line.includes("/") && !line.endsWith("/HEAD")) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const byName = new Map<string, GitRemote>();
  for (const line of (await gitAsync(root, ["remote", "-v"])).stdout.split("\n")) {
    // "origin\tgit@host:owner/repo.git (fetch)"
    const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
    if (!m) continue;
    const [, name, url, kind] = m;
    const cur = byName.get(name) ?? { name, fetchUrl: "", pushUrl: "", branches: counts.get(name) ?? 0 };
    if (kind === "fetch") cur.fetchUrl = url; else cur.pushUrl = url;
    byName.set(name, cur);
  }
  return [...byName.values()];
}

/**
 * The branches on one remote, newest first, each marked with whether you
 * already have it.
 *
 * Read from `refs/remotes/<remote>/*` — the last fetch's answer, not a live
 * call to the server. That is the honest thing to show: every other number in
 * this panel (ahead, behind, gone) is measured against exactly these refs, and
 * a list that quietly went and asked the network would disagree with all of
 * them.
 *
 * Sent whole rather than paged. 800 refs is one `for-each-ref` and ~100KB of
 * JSON; paging it server-side would mean a round trip per keystroke of the
 * search box, for a list the client can filter in a frame. The rendering side
 * is where the cost actually was, and useIncremental already handles that.
 *
 * `origin/HEAD` is dropped: it is a symbolic pointer at another row in this
 * same list, not a branch of its own.
 */
export async function remoteBranches(rootIn: unknown, remoteIn: unknown, limit = 3000): Promise<{ ok: boolean; remote: string; branches: GitRemoteBranch[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, remote: "", branches: [], error: "not a git repository root" };
  const remote = typeof remoteIn === "string" && remoteIn ? remoteIn : ((await remotes(root))[0]?.name ?? "");
  if (!remote) return { ok: true, remote: "", branches: [] };
  if (!validRef(remote) || remote.includes("/")) return { ok: false, remote: "", branches: [], error: "invalid remote" };

  // What you already have, so the list can answer "do I have this one" without
  // a call per row: local heads, what each one tracks, and which checkout has
  // it out.
  const localTracks = new Map<string, string>(); // local branch -> its upstream
  for (const line of (await gitAsync(root, ["for-each-ref", `--format=%(refname:short)${US}%(upstream:short)`, "refs/heads"])).stdout.split("\n")) {
    if (!line) continue;
    const [name, upstream] = line.split(US);
    if (name) localTracks.set(name, upstream || "");
  }
  const checkedOut = new Map<string, string>(); // branch -> worktree path
  for (const w of await worktreeList(root)) if (w.branch && w.branch !== "(detached)") checkedOut.set(w.branch, w.path);

  const n = Math.max(1, Math.min(10_000, limit | 0));
  const fmt = `%(refname:short)${US}%(objectname:short)${US}%(contents:subject)${US}%(authorname)${US}%(committerdate:relative)`;
  const r = await gitAsync(root, ["-c", "core.quotePath=false", "for-each-ref", "--sort=-committerdate", `--count=${n}`, `refs/remotes/${remote}`, `--format=${fmt}`]);
  const branches: GitRemoteBranch[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [ref, hash, subject, author, date] = line.split(US);
    if (!ref || !ref.startsWith(remote + "/")) continue;
    const name = ref.slice(remote.length + 1);
    if (!name || name === "HEAD") continue;
    const upstream = localTracks.get(name);
    branches.push({
      name, ref, hash: hash || "", subject: subject || "", author: author || "", date: date || "",
      local: upstream !== undefined,
      tracking: upstream === ref,
      ...(checkedOut.has(name) ? { worktree: checkedOut.get(name)! } : {}),
    });
  }
  return { ok: true, remote, branches };
}

/**
 * Make a remote branch local: a branch of the same name, tracking it.
 *
 * `switch` decides whether this checkout moves onto it. Both exist because both
 * are wanted — "let me look at this PR" wants the switch, and "grab it, I'll
 * open it in a worktree later" must not yank the working tree out from under
 * an agent that is mid-edit.
 *
 * Refuses when the local name is taken rather than silently reusing it: the
 * existing branch may be a *different* branch that happens to share a name, and
 * the difference between checking that out and checking out the remote's
 * version is somebody's afternoon.
 */
export async function trackRemoteBranch(rootIn: unknown, refIn: unknown, opts: { switch?: boolean } = {}): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const ref = typeof refIn === "string" ? refIn : "";
  if (!validRef(ref) || !ref.includes("/")) return { ok: false, error: "invalid remote branch" };
  // The remote prefix has to be a real remote, or "origin/feature/x" and a
  // local branch literally called that are indistinguishable.
  const remote = ref.slice(0, ref.indexOf("/"));
  if (!(await remotes(root)).some((r) => r.name === remote)) return { ok: false, error: `no remote called ${remote}` };
  const name = ref.slice(remote.length + 1);
  if (!name || name === "HEAD" || !validRef(name)) return { ok: false, error: "invalid branch name" };
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref}`])).code !== 0) {
    return { ok: false, error: `${ref} is not here — fetch first` };
  }
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).code === 0) {
    return { ok: false, error: `you already have a local ${name} — check it out from the Branches tab` };
  }
  return opts.switch
    ? await runAsync(root, ["switch", "-c", name, "--track", ref])
    : await runAsync(root, ["branch", "--track", name, ref]);
}

/** Tags, newest first. `creatordate` rather than `taggerdate` so lightweight
 *  tags — which have no tagger — sort by their commit instead of sorting last. */
export async function tags(rootIn: unknown, limit = 300): Promise<GitTag[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const fmt = `%(refname:short)${US}%(objecttype)${US}%(contents:subject)${US}%(creatordate:relative)${US}%(objectname:short)`;
  const r = await gitAsync(root, ["for-each-ref", "--sort=-creatordate", `--count=${Math.max(1, Math.min(1000, limit | 0))}`, "refs/tags", `--format=${fmt}`]);
  const out: GitTag[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [name, type, subject, date, hash] = line.split(US);
    out.push({ name, subject: subject || "", date: date || "", hash: hash || "", annotated: type === "tag" });
  }
  return out;
}

/** Remote names of a repo, `origin` first — the order F9 asks the remotes in. */
export async function remoteNames(rootIn: unknown): Promise<string[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const names = (await gitAsync(root, ["remote"])).stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  return names.sort((a, b) => Number(b === "origin") - Number(a === "origin"));
}

/** Tag names one remote holds, or null when it did not answer (error, no
 *  network, past the deadline). Prompts are off: a remote that wants a
 *  password is a remote that did not answer. */
async function remoteTagNames(root: string, remote: string, ms: number): Promise<Set<string> | null> {
  try {
    // Through the spawn broker: a fork of the server stalls every request.
    // stderr goes to /dev/null in the child, not to a pipe: a transport helper
    // git starts (ssh, ext::) inherits it, and a pipe it holds open would keep
    // the read waiting past the limit that already ended git.
    const { stdout: text, code } = await runChild(["sh", "-c", 'exec "$@" 2>/dev/null', "sh", "git", "-C", root, "ls-remote", "--tags", "--refs", "--", remote], {
      timeoutMs: ms, read: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" },
    });
    if (code !== 0) return null; // a killed process ends with a null code
    const out = new Set<string>();
    for (const line of text.split("\n")) {
      const ref = line.split("\t")[1];
      if (ref?.startsWith("refs/tags/")) out.add(ref.slice(10));
    }
    return out;
  } catch { return null; }
}

/**
 * Is each local tag on a remote? One `ls-remote --tags` per remote, in
 * parallel, 8 s each. "yes" names the first remote that has it (origin first);
 * "no" only when EVERY remote answered and none has it; any silence leaves a
 * tag nobody holds as "unknown" — an unreachable origin is not "only here".
 * No remotes: nothing was asked, so every tag is "unknown" and no process runs.
 */
export async function tagsOrigin(rootIn: unknown, ms = 8_000): Promise<{ name: string; onOrigin: "yes" | "no" | "unknown"; remote?: string }[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const [local, names] = await Promise.all([tags(root, 1000), remoteNames(root)]);
  const held = await Promise.all(names.map((n) => remoteTagNames(root, n, ms)));
  const allAnswered = names.length > 0 && held.every((h) => h !== null);
  return local.map((t) => {
    const i = held.findIndex((h) => h?.has(t.name));
    if (i >= 0) return { name: t.name, onOrigin: "yes" as const, remote: names[i] };
    return { name: t.name, onOrigin: allAnswered ? "no" as const : "unknown" as const };
  });
}

// --- Tags power-ups ---------------------------------------------------------

/** Create a tag. Lightweight by default; `annotated` adds `-a -m`, `signed`
 *  adds `-s` (which is annotated too and so also needs the message — a signed
 *  tag without one would open an editor nobody can drive). The target is HEAD
 *  unless `target` is given. Refuses names that already exist locally. */
export async function createTag(rootIn: unknown, nameIn: unknown, optsIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const name = String(nameIn ?? "").trim();
  if (!validRef(name)) return { ok: false, error: "invalid tag name" };
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}`])).code === 0) {
    return { ok: false, error: `tag ${name} already exists` };
  }
  const opts = (optsIn ?? {}) as { annotated?: boolean; message?: string; signed?: boolean; target?: string };
  const args = ["tag"];
  if (opts.signed) args.push("-s");
  else if (opts.annotated) args.push("-a");
  const message = String(opts.message ?? "").trim();
  if (opts.signed || opts.annotated) {
    if (!message) return { ok: false, error: "an annotated tag needs a message" };
    args.push("-m", message);
  }
  args.push(name);
  const target = String(opts.target ?? "").trim();
  if (target) args.push(target);
  return await runAsync(root, args);
}

/** Delete a local tag. `tag -d` refuses tags that are not stored in
 *  `refs/tags` (i.e. on a branch or remote), which is the ownership check the
 *  plan wants: it never touches a tag you don't have locally. */
export async function deleteTag(rootIn: unknown, nameIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const name = String(nameIn ?? "").trim();
  if (!validRef(name)) return { ok: false, error: "invalid tag name" };
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}`])).code !== 0) {
    return { ok: false, error: `no local tag ${name}` };
  }
  return await runAsync(root, ["tag", "-d", name]);
}

async function tagRemote(root: string, remoteIn?: unknown): Promise<string | null> {
  const remote = String(remoteIn ?? "").trim() || "origin";
  return (await gitAsync(root, ["remote"])).stdout.split("\n").includes(remote) ? remote : null;
}

/** Push a tag to the remote. */
export async function pushTag(rootIn: unknown, nameIn: unknown, remoteIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const name = String(nameIn ?? "").trim();
  if (!validRef(name)) return { ok: false, error: "invalid tag name" };
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}`])).code !== 0) {
    return { ok: false, error: `no local tag ${name}` };
  }
  const remote = await tagRemote(root, remoteIn);
  if (!remote) return { ok: false, error: "no such remote" };
  return await runAsync(root, ["push", remote, name]);
}

/** Delete a tag on the remote (`push <remote> :refs/tags/<name>`). */
export async function deleteRemoteTag(rootIn: unknown, nameIn: unknown, remoteIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const name = String(nameIn ?? "").trim();
  if (!validRef(name)) return { ok: false, error: "invalid tag name" };
  const remote = await tagRemote(root, remoteIn);
  if (!remote) return { ok: false, error: "no such remote" };
  return await runAsync(root, ["push", remote, `:refs/tags/${name}`]);
}

// --- Blame + file history ---------------------------------------------------

/** A line of blame: the final line number, the commit that wrote it, and the
 *  content. `sha` is empty for lines not yet committed (working-tree edits). */
export type BlameLine = {
  line: number;
  sha: string;
  author: string;
  time: number;
  subject: string;
  content: string;
};

export type FileHistoryEntry = {
  hash: string;      // short
  fullHash: string;
  author: string;
  time: number;
  subject: string;
};

/** `git blame --line-porcelain`: every group of consecutive lines from one
 *  commit carries its own header block, then the content lines (tab-prefixed).
 *  The header fields we keep are `author`, `author-time` and `summary`. */
export async function blameFile(rootIn: unknown, pathIn: unknown, refIn: unknown): Promise<{ ok: boolean; lines?: BlameLine[]; error?: string }> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const pathStr = String(pathIn ?? "").trim();
  if (!pathStr || pathStr.startsWith("-")) return { ok: false, error: "invalid path" };
  const abs = inRepo(root, pathStr);
  if (!abs) return { ok: false, error: "invalid path" };
  const path = relative(root, abs);
  const ref = typeof refIn === "string" && refIn.trim() && refIn.trim() !== "HEAD" ? refIn.trim() : null;
  const inTree = await gitAsync(root, ["cat-file", "-e", `${ref ?? "HEAD"}:${path}`]);
  if (inTree.code !== 0) return { ok: false, error: `${path} is not in ${ref ?? "HEAD"} — nothing to blame` };
  // Only pass the revision when there is one. With a rev git blames the file
  // CONTENT at that rev — which is exactly what "reblame as of this commit"
  // wants — while without one it blames the working tree, where the lines not
  // yet committed come out as zero-sha "local" entries. Measured on 2.55.0.
  const r = await gitAsync(root, ["blame", "--line-porcelain", ...(ref ? [ref] : []), "--", path]);
  if (r.code !== 0) return { ok: false, error: r.stderr.trim() || "blame failed" };
  const lines: BlameLine[] = [];
  let cur: BlameLine | null = null;
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("\t")) {
      // Content line: completes the current header block.
      const c = cur ?? { line: 0, sha: "", author: "", time: 0, subject: "", content: "" };
      c.content = line.slice(1);
      lines.push(c);
      cur = null;
      continue;
    }
    // `sha orig final [count] [boundary]` — the count only appears on the
    // FIRST line of a commit's group; later lines of the same group carry
    // just `sha orig final`. (Measured on 2.55.0.)
    const m = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+\d+)?(?:\s+boundary)?$/.exec(line);
    if (m) {
      const zero = m[1].replace(/0/g, "").length === 0;
      cur = { line: Number(m[3]), sha: zero ? "" : m[1], author: "", time: 0, subject: "", content: "" };
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(" ");
    if (colon === -1) continue;
    const key = line.slice(0, colon);
    const value = line.slice(colon + 1);
    if (key === "author") cur.author = value;
    else if (key === "author-time") cur.time = Number(value) || 0;
    // Zero-sha groups carry a placeholder like "Version of a.txt from a.txt"
    // as their summary; a local edit has no commit, so it gets no subject.
    else if (key === "summary") cur.subject = cur.sha ? value : "";
  }
  return { ok: true, lines };
}

/** A file's commit history, following renames. `--follow` only accepts a
 *  single path, which is exactly what this takes. */
export async function fileHistory(rootIn: unknown, pathIn: unknown): Promise<{ ok: boolean; entries?: FileHistoryEntry[]; error?: string }> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const pathStr = String(pathIn ?? "").trim();
  if (!pathStr || pathStr.startsWith("-")) return { ok: false, error: "invalid path" };
  const abs = inRepo(root, pathStr);
  if (!abs) return { ok: false, error: "invalid path" };
  const path = relative(root, abs);
  const r = await gitAsync(root, ["log", "--follow", `--format=%H${US}%an${US}%at${US}%s${RS}`, "--", path]);
  if (r.code !== 0) return { ok: false, error: r.stderr.trim() || "git log failed" };
  const entries: FileHistoryEntry[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [hash, author, at, subject] = line.split(US);
    if (!hash) continue;
    entries.push({ hash: hash.slice(0, 7), fullHash: hash, author: author || "", time: Number(at) || 0, subject: (subject || "").replace(/\x1e$/, "") });
  }
  return { ok: true, entries };
}

// --- Guided bisect ----------------------------------------------------------

/** The shape of a `git bisect` session, parsed from the replayed `bisect log`
 *  (BISECT_LOG in the git dir — `git bisect status` does not exist on 2.55,
 *  and the log carries every mark plus the verdict). When `bisecting` is true
 *  the repo is mid-run (or finished but not reset — git keeps the state until
 *  `bisect reset`): `current` is the candidate checked out at HEAD, `firstBad`
 *  the verdict once the run has converged. */
export type GitBisectStatus = {
  ok: boolean;
  bisecting: boolean;
  error?: string;
  /** git's own "N revisions left to test after this (roughly M steps)". */
  remaining?: number;
  steps?: number;
  current?: { sha: string; subject: string };
  firstBad?: { sha: string; subject: string };
};

async function headInfo(root: string, ref: string): Promise<{ sha: string; subject: string } | null> {
  const r = await gitAsync(root, ["log", "-1", `--format=%H${US}%s`, ref]);
  if (r.code !== 0) return null;
  const [sha, subject] = r.stdout.trim().split(US);
  if (!sha) return null;
  return { sha, subject: (subject || "").replace(/\x1e$/, "") };
}

export async function bisectStatus(rootIn: unknown): Promise<GitBisectStatus> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, bisecting: false, error: "not a git repository root" };
  const dir = gitDir(root);
  if (!dir || !existsSync(join(dir, "BISECT_LOG"))) return { ok: true, bisecting: false };
  const log = readFileSync(join(dir, "BISECT_LOG"), "utf8");
  const st: GitBisectStatus = { ok: true, bisecting: true };
  st.current = await headInfo(root, "HEAD") ?? undefined;
  // Converged: "# first <term> commit: [<sha>] <subject>" (terms are quoted
  // with the default bad/good — "first 'bad' commit" — so accept any term).
  const verdict = /^# first .* commit: \[([0-9a-f]{7,40})\] (.+)$/m.exec(log);
  if (verdict) {
    st.firstBad = await headInfo(root, verdict[1]) ?? { sha: verdict[1], subject: verdict[2] };
    return st;
  }
  // Mid-run: ask git itself. `rev-list --bisect-vars` is the computation
  // `git bisect` prints "N revisions left to test (roughly M steps)" from, over
  // every good mark and the bad one. The old range count and log2 shown here
  // said 13 and 4 where git said 6 and 3: the range counts every suspect, git
  // counts what is left after the NEXT test, and the step estimate is not log2.
  const refs = (await gitAsync(root, ["for-each-ref", "--format=%(refname)", "refs/bisect"])).stdout.split("\n").filter(Boolean);
  const bad = refs.find((r) => r === "refs/bisect/bad");
  const goods = refs.filter((r) => r.startsWith("refs/bisect/good-"));
  if (bad && goods.length) {
    const v = await gitAsync(root, ["rev-list", "--bisect-vars", bad, "--not", ...goods]);
    const nr = /^bisect_nr=(\d+)$/m.exec(v.stdout)?.[1];
    const steps = /^bisect_steps=(\d+)$/m.exec(v.stdout)?.[1];
    if (v.code === 0 && nr != null && steps != null) { st.remaining = Number(nr); st.steps = Number(steps); }
  }
  return st;
}

async function bisectRef(root: string, refIn: unknown, label: string): Promise<{ ok: boolean; ref?: string; error?: string }> {
  const ref = String(refIn ?? "").trim();
  if (!ref || ref.startsWith("-")) return { ok: false, error: `invalid ${label} ref` };
  // Refnames like "HEAD~4" legitimately reach a commit; git's own
  // rev-parse --verify is the judge of whether that is true.
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code !== 0) {
    return { ok: false, error: `${label} ${ref} is not a commit` };
  }
  return { ok: true, ref };
}

export async function bisectStart(rootIn: unknown, badIn: unknown, goodIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const bad = await bisectRef(root, badIn, "bad");
  if (!bad.ok) return bad;
  const good = await bisectRef(root, goodIn, "good");
  if (!good.ok) return good;
  return await runAsync(root, ["bisect", "start", bad.ref!, good.ref!]);
}

export async function bisectMark(rootIn: unknown, markIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const mark = String(markIn ?? "").trim();
  if (mark !== "good" && mark !== "bad") return { ok: false, error: "mark must be good or bad" };
  return await runAsync(root, ["bisect", mark]);
}

export async function bisectReset(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  return await runAsync(root, ["bisect", "reset"]);
}

// --- Submodules -------------------------------------------------------------
/** A submodule as the panel shows it: the gitlink the index pins (the source
 *  of truth for what this repo expects), the URL from .gitmodules, and the
 *  checked-out state from `git submodule status`. */
export type GitSubmodule = {
  name: string;
  path: string;
  url: string;
  sha: string;
  branch?: string;
  status: "clean" | "modified" | "uninitialized" | "conflict";
};

/** Merge three sources: the .gitmodules sections (name → path/url/branch),
 *  the index gitlinks (mode 160000 — what this repo pins), and `submodule
 *  status` (where the checkout actually is: "-" uninitialized, "+" ahead of
 *  the pin, "U" conflicted). */
export async function submodules(rootIn: unknown): Promise<GitSubmodule[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  // .gitmodules sections: submodule.<name>.path / .url / .branch. The path is
  // the stable join key with the index gitlinks below.
  const byName = new Map<string, { name: string; path: string; url: string; branch: string }>();
  const cfg = await gitAsync(root, ["config", "-f", ".gitmodules", "--null", "--list"]);
  // --null emits "<key>\n<value>\0" per entry — the parts split on \0 and the
  // key/value pair is joined by the first \n.
  for (const part of cfg.stdout.split("\0")) {
    if (!part) continue;
    const nl = part.indexOf("\n");
    if (nl === -1) continue;
    const m = /^submodule\.([^.\s]+)\.(path|url|branch)$/.exec(part.slice(0, nl));
    if (!m) continue;
    const e = byName.get(m[1]) ?? { name: m[1], path: "", url: "", branch: "" };
    if (m[2] === "path") e.path = part.slice(nl + 1);
    else if (m[2] === "url") e.url = part.slice(nl + 1);
    else e.branch = part.slice(nl + 1);
    byName.set(m[1], e);
  }
  const byPath2 = new Map<string, GitSubmodule>();
  for (const e of byName.values()) {
    if (!e.path) continue;
    byPath2.set(e.path, { name: e.name, path: e.path, url: e.url, sha: "", branch: e.branch, status: "uninitialized" });
  }
  // Gitlinks in the index (mode 160000) — the authoritative submodule set.
  // The index rather than HEAD: `submodule add` only stages, and a remove only
  // un-stages; reading HEAD would ghost in or out entries that never moved.
  const ls = await gitAsync(root, ["ls-files", "-s"]);
  for (const line of ls.stdout.split("\n")) {
    const m = /^160000 ([0-9a-f]{40}) \d+\t(.+)$/.exec(line.trim());
    if (!m) continue;
    const path = m[2];
    const existing = byPath2.get(path);
    byPath2.set(path, existing
      ? { ...existing, sha: m[1], status: existing.status === "uninitialized" ? "uninitialized" : "clean" }
      : { name: path, path, url: "", sha: m[1], status: "uninitialized" });
  }
  // The checkout state from `git submodule status` — "-" uninitialized, "+"
  // checked-out differs from the pin, "U" conflicted.
  const st = await gitAsync(root, ["submodule", "status"]);
  for (const line of st.stdout.split("\n")) {
    const m = /^([-+U]?)([0-9a-f]{40})\s+(.+?)(?:\s+\((.*)\))?$/.exec(line.trim());
    if (!m) continue;
    const [_, flag, sha, path, describe] = m;
    const e = byPath2.get(path);
    if (!e) continue;
    e.sha = sha;
    if (flag === "-") e.status = "uninitialized";
    else if (flag === "+") e.status = "modified";
    else if (flag === "U") e.status = "conflict";
    else e.status = "clean";
    if (describe) e.branch = describe;
  }
  return [...byPath2.values()];
}

async function submodulePath(root: string, pathIn: unknown): Promise<string | null> {
  if (typeof pathIn !== "string" || !pathIn.trim()) return null;
  const p = pathIn.trim();
  return (await submodules(root)).some((s) => s.path === p) ? p : null;
}

/** Add a submodule: clone `url` into `path` and record the gitlink. A network
 *  op like pull, so it is bounded by the same machinery. */
export async function submoduleAdd(rootIn: unknown, urlIn: unknown, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const url = String(urlIn ?? "").trim();
  if (!url || url.startsWith("-")) return { ok: false, error: "invalid submodule URL" };
  const path = String(pathIn ?? "").trim();
  if (!path || path.startsWith("-") || path.includes("..") || !validRef(path.replace(/\//g, "-"))) {
    return { ok: false, error: "invalid submodule path" };
  }
  if ((await gitAsync(root, ["ls-files", "--error-unmatch", "--", path])).code === 0) {
    return { ok: false, error: `${path} is already tracked` };
  }
  return await runAsync(root, ["submodule", "add", url, path]);
}

/** Initialize and check out submodules (optionally one). A network op —
 *  async so the terminal's loop never blocks on it. */
export async function submoduleUpdate(rootIn: unknown, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const args = ["submodule", "update", "--init", "--recursive"];
  const path = await submodulePath(root, pathIn);
  if (path) args.push("--", path);
  const r = await gitAsync(root, args);
  afterMutation(root);
  return { ok: r.code === 0, error: r.code !== 0 ? (r.stderr.trim() || r.stdout.trim() || "submodule update failed") : undefined, output: (r.stdout + r.stderr).trim() };
}

/** Re-write the submodule URLs from .gitmodules into the checkouts (and into
 *  .git/config) — what you run after the remote URL moves. */
export async function submoduleSync(rootIn: unknown, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const args = ["submodule", "sync", "--recursive"];
  const path = await submodulePath(root, pathIn);
  if (path) args.push("--", path);
  return await runAsync(root, args);
}

/** Detach a submodule's checkout: the directory goes, the gitlink and the
 *  .gitmodules section stay. */
export async function submoduleDeinit(rootIn: unknown, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const path = await submodulePath(root, pathIn);
  if (!path) return { ok: false, error: "pick a submodule from the list" };
  return await runAsync(root, ["submodule", "deinit", "-f", "--", path]);
}

/** Remove a submodule for good: deinit (directory goes), drop the gitlink,
 *  strip its .gitmodules section (and the file itself if it empties). */
export async function submoduleRemove(rootIn: unknown, pathIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const path = await submodulePath(root, pathIn);
  if (!path) return { ok: false, error: "pick a submodule from the list" };
  const sm = (await submodules(root)).find((s) => s.path === path);
  const name = sm?.name || path;
  let r = await runAsync(root, ["submodule", "deinit", "-f", "--", path]);
  if (!r.ok) return r;
  r = await runAsync(root, ["rm", "--cached", "-f", "--", path]);
  if (!r.ok) return r;
  // deinit only empties the directory; the shell of it can survive, and a
  // stale checkout directory at the gitlink path would shadow the next add.
  const absPath = inRepo(root, path);
  if (absPath && existsSync(absPath)) rmSync(absPath, { recursive: true, force: true });
  r = await runAsync(root, ["config", "-f", ".gitmodules", "--remove-section", `submodule.${name}`]);
  if (!r.ok) return r;
  const modulesFile = join(root, ".gitmodules");
  const remaining = existsSync(modulesFile) ? readFileSync(modulesFile, "utf8").trim() : "";
  if (!remaining) {
    r = await runAsync(root, ["rm", "-f", "--", ".gitmodules"]);
  } else {
    r = await runAsync(root, ["add", "-A", "--", ".gitmodules"]);
  }
  return r;
}

/**
 * Where HEAD has been — the trail that makes a bad reset or rebase recoverable.
 *
 * The action is split out from the message because it's the useful column: a
 * list of "commit / rebase (finish) / reset" tells you what happened at a
 * glance, and it's how you find the commit you were on before things went
 * wrong. `%gs` is "reset: moving to HEAD~3", so the action is everything up to
 * the first colon.
 */
export async function reflog(rootIn: unknown, limit = 200): Promise<GitReflogEntry[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const n = Math.max(1, Math.min(1000, limit | 0));
  const fmt = `%gD${US}%h${US}%gs${US}%ar`;
  const r = await gitAsync(root, ["reflog", `-n${n}`, `--pretty=format:${fmt}`]);
  const out: GitReflogEntry[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [ref, shortHash, gs, date] = line.split(US);
    const at = (gs || "").indexOf(":");
    out.push({
      ref: ref || "", shortHash: shortHash || "", date: date || "",
      action: at === -1 ? (gs || "") : gs.slice(0, at),
      subject: at === -1 ? "" : gs.slice(at + 1).trim(),
    });
  }
  return out;
}

/** Whether git is told to keep no reflog here (`core.logAllRefUpdates=false`). */
export async function reflogIsOff(rootIn: unknown): Promise<boolean> {
  const root = await repoRootAsync(rootIn);
  if (!root) return false;
  return reflogOff((await gitAsync(root, ["config", "--get", "core.logAllRefUpdates"])).stdout);
}

/** Turn the reflog on for this repository. Idempotent: already on is ok. */
export async function reflogEnable(rootIn: string): Promise<GitActionResult> {
  const g = await guard(rootIn); if (g) return g;
  return await runAsync((await repoRootAsync(rootIn))!, reflogEnableArgv());
}

/** Files one stash touches. `git show` on the stash commit, first parent only
 *  (`-m --first-parent`): a stash is a merge commit, and the default combined
 *  view lists only paths that differ from BOTH parents. Untracked files live
 *  in a third parent and are not listed. */
export async function stashFiles(rootIn: string, hash: string): Promise<{ status: string; path: string }[]> {
  const root = await repoRootAsync(rootIn);
  if (!root || !validHash(hash)) return [];
  const r = await gitAsync(root, ["show", "-m", "--first-parent", "--name-status", "--format=", hash]);
  if (r.code !== 0) return [];
  const out: { status: string; path: string }[] = [];
  for (const line of r.stdout.split("\n")) {
    const cols = line.split("\t");
    if (cols.length < 2) continue;
    out.push({ status: cols[0].slice(0, 1), path: cols[cols.length - 1] }); // a rename lists old then new
  }
  return out;
}

export async function stashList(rootIn: unknown): Promise<GitStash[]> {
  const root = await repoRootAsync(rootIn);
  if (!root) return [];
  const r = await gitAsync(root, ["stash", "list", `--format=%gd${US}%gs${US}%H`]);
  const out: GitStash[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [ref, message, hash] = line.split(US);
    const m = ref.match(/stash@\{(\d+)\}/);
    // The stash commit's hash, from the same read as the list, so the diff a
    // person opens is of the stash they saw even if the stack moves meanwhile.
    // Untracked files live in a third parent and are not part of this diff.
    out.push({ index: m ? Number(m[1]) : out.length, ref, message: message || "", hash: hash || "" });
  }
  return out;
}
/** The stash on top, or "". A push that changed it made a stash, whatever it exited with. */
const stashTop = async (root: string): Promise<string> => (await gitAsync(root, ["rev-parse", "-q", "--verify", "refs/stash"])).stdout.trim();

export async function stashPush(rootIn: string, message: string): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const args = ["stash", "push", "--include-untracked"];
  if (message && message.trim()) args.push("-m", message.trim());
  const before = await stashTop(root);
  const r = await runAsync(root, args);
  // `-u` exits non-zero AFTER stashing when it cannot open or empty a directory
  // (a volume owned by another user): the files are in the stash, and "failed"
  // would leave them there out of sight.
  if (!r.ok && await stashTop(root) !== before) return { ok: true, output: `Stashed, though git reported a problem: ${r.error ?? "unknown"}` };
  return r;
}
async function stashOp(rootIn: string, op: "apply" | "pop" | "drop", index: number): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!Number.isInteger(index) || index < 0 || index > 999) return { ok: false, error: "invalid stash index" };
  return await runAsync(root, ["stash", op, `stash@{${index}}`]);
}
export const stashApply = async (r: string, i: number) => await stashOp(r, "apply", i);
export const stashPop = async (r: string, i: number) => await stashOp(r, "pop", i);
export const stashDrop = async (r: string, i: number) => await stashOp(r, "drop", i);

/** The stash is a reflog: `logs/refs/stash`, oldest entry first, so entry i is
 *  `lines[len - 1 - i]`. Each line is "<sha> <sha> <name> <email> <ts> <tz>\t
 *  <subject>" and the subject is what `git stash list` shows. */
async function stashReflog(root: string): Promise<string> {
  const common = (await gitAsync(root, ["rev-parse", "--git-common-dir"])).stdout.trim();
  return join(resolve(root, common), "logs", "refs", "stash");
}

/** Rename a stash, keeping the "On <branch>: " / "WIP on <branch>: " prefix so
 *  the row still says which branch it belongs to. There is no porcelain for
 *  this — `update-ref` can only append entries — so the reflog file is
 *  rewritten in place, preserving identity, timestamp and every other field. */
export async function stashRename(rootIn: unknown, indexIn: unknown, messageIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const index = Number(indexIn);
  if (!Number.isInteger(index) || index < 0 || index > 999) return { ok: false, error: "invalid stash index" };
  const message = String(messageIn ?? "").trim();
  if (!message) return { ok: false, error: "stash message required" };
  const file = await stashReflog(root);
  if (!existsSync(file)) return { ok: false, error: "no stashes to rename" };
  const lines = readFileSync(file, "utf8").split("\n");
  const pos = lines.length - 2 - index; // -1 for the trailing newline, -index for the entry
  if (pos < 0 || pos >= lines.length - 1) return { ok: false, error: `no stash@{${index}}` };
  const line = lines[pos];
  const tab = line.indexOf("\t");
  if (tab === -1) return { ok: false, error: `stash@{${index}} has no message to rename` };
  const subject = line.slice(tab + 1);
  // Prefix = everything through the first ": " ("On main: ", "WIP on main: ").
  // Branch names cannot contain ":", so the first colon is always the split.
  const colon = subject.indexOf(":");
  const prefix = colon === -1 ? "" : subject.slice(0, colon + 2);
  lines[pos] = line.slice(0, tab + 1) + prefix + message;
  try {
    writeFileSync(file, lines.join("\n"));
  } catch (e) {
    return { ok: false, error: `could not rewrite the stash reflog: ${String(e)}` };
  }
  afterMutation(root);
  return { ok: true, output: `renamed ${message}` };
}

/** Split a stash off onto its own branch: `git stash branch` checks out a new
 *  branch at the stash's base, applies the stash onto it, and drops the stash
 *  on success (on a conflict it keeps the stash and says so). */
export async function stashToBranch(rootIn: unknown, indexIn: unknown, branchIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const index = Number(indexIn);
  if (!Number.isInteger(index) || index < 0 || index > 999) return { ok: false, error: "invalid stash index" };
  const branch = String(branchIn ?? "").trim();
  if (!validRef(branch)) return { ok: false, error: "invalid branch name" };
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0) {
    return { ok: false, error: `a branch called ${branch} already exists` };
  }
  return await runAsync(root, ["stash", "branch", branch, `stash@{${index}}`]);
}

/** Stash only the given paths (with an optional keep-index). Untracked files
 *  among them come along, matching the panel's "stash all" behavior. */
export async function stashPartial(rootIn: unknown, pathsIn: unknown, keepIndexIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const v = validRels(root, pathsIn); if (!v || !v.length) return { ok: false, error: "no valid paths" };
  const keep = keepIndexIn === true;
  // "stash & keep" means the picked files stay in the working tree, staged and
  // ready to commit. --keep-index only preserves changes that are in the
  // index, so the picked paths are staged first.
  if (keep) {
    const r = await runAsync(root, ["add", "-A", "--", ...v]);
    if (!r.ok) return r;
  }
  const args = ["stash", "push", "--include-untracked"];
  if (keep) args.push("--keep-index");
  args.push("--", ...v);
  return await runAsync(root, args);
}

/** Undo a stash apply that clashed: `git reset --merge` puts the index and every
 *  path the apply touched back to HEAD and keeps what was edited by hand before
 *  it (those paths differ between index and tree, which --merge leaves alone).
 *  The stash entry is not touched. Only while unmerged paths exist: with none,
 *  the same command would quietly drop a staged change that was never a clash. */
export async function stashPutBack(rootIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (!(await unmerged(root)).length) return { ok: false, error: "nothing is in conflict, so there is nothing to put back" };
  // A real merge or cherry-pick conflict also has unmerged paths, and `reset --merge` would drop its state.
  if (!["clean", "bisecting"].includes(treeState(root)))
    return { ok: false, error: "a merge, rebase or pick is in progress, not a stash apply, so there is nothing to put back" };
  return await runAsync(root, ["reset", "--merge"]);
}

/** Apply a stash even when the working tree has moved on at the stashed paths:
 *  delete the colliding working-tree versions first, then apply. The deleted
 *  content is replaced by the stash's — which is why the panel confirms this
 *  before calling it. */
export async function stashApplyOverwrite(rootIn: unknown, indexIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const index = Number(indexIn);
  if (!Number.isInteger(index) || index < 0 || index > 999) return { ok: false, error: "invalid stash index" };
  const sha = (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `refs/stash@{${index}}`])).stdout.trim();
  if (!sha) return { ok: false, error: `no stash@{${index}}` };
  return await overwriteThenApply(root, sha, `stash@{${index}}`);
}

/** Delete the working-tree files a stash-shaped commit would collide with, then
 *  apply it. Shared by a stash and a WIP snapshot: both are `stash create`
 *  commits. */
async function overwriteThenApply(root: string, sha: string, applyRef: string): Promise<GitActionResult> {
  // A plain apply dies on two things: a path the working tree changed AND the
  // stash changed ("local changes would be overwritten"), and an untracked file
  // the stash also holds ("already exists"). Only those paths go. The first
  // version removed every file that differed from the stash's tree, which also
  // deleted an unrelated edit made since, and `stash apply` cannot bring back
  // a path the stash never touched.
  //
  // What the stash changed is its delta against the commit it was taken on (the
  // first parent), plus, when taken with --include-untracked, the files in its
  // third parent.
  const lines = async (a: string[]) => (await gitAsync(root, a)).stdout.split("\n").filter(Boolean);
  const delta = new Set(await lines(["diff", "--name-only", `${sha}^1`, sha]));
  if ((await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${sha}^3`])).code === 0) {
    for (const p of await lines(["ls-tree", "-r", "--name-only", `${sha}^3`])) delta.add(p);
  }
  // Dirty means changed since HEAD (index or working tree) or untracked: that is
  // what makes apply refuse, even when the file already equals the stash's copy.
  const dirty = await lines(["diff", "--name-only", "HEAD", "--", "."]);
  const untracked = await lines(["ls-files", "--others", "--exclude-standard"]);
  const doomed = [...new Set([...dirty, ...untracked])].filter((p) => delta.has(p));
  for (const p of doomed) {
    const abs = inRepo(root, p);
    if (abs) rmSync(abs, { force: true });
  }
  return await runAsync(root, ["stash", "apply", applyRef]);
}

// --- WIP snapshots ----------------------------------------------------------
/**
 * A named full-tree snapshot: `git stash create` makes a commit that touches
 * NOTHING in the working tree, and `update-ref` hangs it off
 * `refs/agx/wip/<timestamp>` where it is visible, listable and deletable
 * without ever disturbing the working tree. Restore applies that commit's
 * tree back — the same machinery a stash apply uses, without the stash stack
 * bookkeeping.
 *
 * Cap at 30, pruning the oldest on create: a safety net that grows forever
 * is a leak, and anything older than the 30 most recent is no longer a
 * "quick undo" anyway.
 */

const WIP_CAP = 30;

export type WipSnapshot = { sha: string; ref: string; time: string; label: string };

/** `stash create` mangles its -m into "On <branch>: -m <label>", so the label
 *  lives in the ref name instead: refs/agx/wip/<ts>-<label>. Sanitised so a
 *  ref can never be smuggled in via a label. */
function wipRef(ts: number, label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `refs/agx/wip/${ts}${slug ? "-" + slug : ""}`;
}
function wipLabelFromRef(ref: string): string {
  const m = /^refs\/agx\/wip\/\d+-(.+)$/.exec(ref);
  return m ? m[1]!.replace(/-/g, " ") : "";
}
/** The timestamp a snapshot ref was created at — embedded in the name because
 *  `for-each-ref`'s creatordate is the commit's committer date, which the
 *  stash commits all share to the second. */
function wipTs(ref: string): number {
  const m = /^refs\/agx\/wip\/(\d+)/.exec(ref);
  return m ? Number(m[1]) : 0;
}

/** All snapshots, newest first. */
export async function listSnapshots(rootIn: unknown): Promise<{ ok: boolean; snapshots?: WipSnapshot[]; error?: string }> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, error: "not a git repository root" };
  const fmt = `%(refname)${US}%(objectname)${US}%(creatordate:iso8601)`;
  const r = await gitAsync(root, ["for-each-ref", `--format=${fmt}`, "refs/agx/wip"]);
  const snapshots: WipSnapshot[] = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const [ref, sha, time] = line.split(US);
    if (!ref || !sha) continue;
    snapshots.push({ sha, ref, time: time || "", label: wipLabelFromRef(ref) });
  }
  snapshots.sort((a, b) => wipTs(b.ref) - wipTs(a.ref));
  return { ok: true, snapshots };
}

/** Capture the working tree as a snapshot. Requires a dirty tree (a clean
 *  snapshot is a nothing-burger), and label may be empty. */
export async function createSnapshot(rootIn: unknown, labelIn: unknown): Promise<GitActionResult & { sha?: string; ref?: string }> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  if (treeState(root) !== "clean") return { ok: false, error: `cannot snapshot while ${treeState(root)}` };
  const dirty = (await gitAsync(root, ["status", "--porcelain"])).stdout.trim();
  if (!dirty) return { ok: false, error: "the working tree is clean — nothing to snapshot" };
  const label = typeof labelIn === "string" ? labelIn.trim().slice(0, 80) : "";
  // Note: no -u. `git stash create` ignores it (it becomes part of the
  // message) — snapshots capture tracked changes, which is what a safety net
  // needs to guarantee; untracked files are already cheap to regenerate.
  const made = await gitAsync(root, ["stash", "create", "-m", label || "wip snapshot"]);
  if (made.code !== 0 || !made.stdout.trim()) return { ok: false, error: "could not create a snapshot commit" };
  const sha = made.stdout.trim();
  if (!validHash(sha)) return { ok: false, error: "snapshot produced an unusable commit" };
  const ref = wipRef(Date.now(), label);
  const upd = await runAsync(root, ["update-ref", ref, sha]);
  if (!upd.ok) return upd;
  // Prune the oldest beyond the cap — the ts lives in the ref name.
  const all = (await gitAsync(root, ["for-each-ref", "--format=%(refname)", "refs/agx/wip"])).stdout.trim().split("\n").filter(Boolean);
  all.sort((a, b) => wipTs(b) - wipTs(a));
  for (const old of all.slice(WIP_CAP)) await runAsync(root, ["update-ref", "-d", old]);
  return { ok: true, output: upd.output, sha, ref };
}

/** Bring a snapshot's tree back. Applies the snapshot commit's tree onto the
 *  current tree — the stash-apply machinery, which leaves the snapshot ref
 *  in place (restore is not a one-shot ticket). */
export async function restoreSnapshot(rootIn: unknown, shaIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const sha = typeof shaIn === "string" ? shaIn.trim() : "";
  if (!validHash(sha)) return { ok: false, error: "invalid snapshot sha" };
  // The dialog promises that changed files at the snapshot's paths are
  // replaced; a plain `stash apply` aborts "would be overwritten by merge" on
  // exactly those, so the colliding files go first (same path as a stash).
  return await overwriteThenApply(root, sha, sha);
}

/** Delete a snapshot for good. */
export async function deleteSnapshot(rootIn: unknown, shaIn: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const sha = typeof shaIn === "string" ? shaIn.trim() : "";
  if (!validHash(sha)) return { ok: false, error: "invalid snapshot sha" };
  // The ref is `refs/agx/wip/<timestamp>`, not the sha — find the one that
  // points at this snapshot.
  const r = await gitAsync(root, ["for-each-ref", `--format=%(refname)${US}%(objectname)`, "refs/agx/wip"]);
  for (const line of r.stdout.split("\n")) {
    const [ref, obj] = line.split(US);
    if (obj === sha) return await runAsync(root, ["update-ref", "-d", ref || ""]);
  }
  return { ok: false, error: "no snapshot with that sha" };
}

/** Auto-stash wrapper for history surgery: if the tree is dirty, push the
 *  changes (with untracked) first, run the op, then pop. If the op fails,
 *  LEAVE the stash — the working tree is exactly as the failure left it, and
 *  popping would smear the failure's partial state over the WIP. The error
 *  names the stash index so the user can recover it.
 *  One exception: a refusal that changed nothing (HEAD where it was, tree
 *  clean — a pull that cannot fast-forward) has no partial state to protect,
 *  so the stash is popped back and Changes shows the work as before. */
export async function withAutoStash(root: string, op: () => GitActionResult | Promise<GitActionResult>): Promise<GitActionResult> {
  return await underStashLock(root, async () => {
    const st = await stashBefore(root);
    if ("refused" in st) return st.refused;
    return st.dirty ? await stashAfter(root, st.head, await op()) : op();
  });
}

/** The stash stack is shared by every worktree of a repo, and `stashAfter` pops
 *  `stash@{0}`: two push-op-pop dances must not interleave, or one pops the
 *  other's work. One queue per common git dir. */
const stashLocks = new Map<string, Promise<void>>();
async function underStashLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const common = (await gitAsync(root, ["rev-parse", "--git-common-dir"])).stdout.trim();
  const key = resolve(root, common || ".git");
  const prev = stashLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  const tail = prev.then(() => mine);
  stashLocks.set(key, tail);
  await prev;
  try { return await fn(); } finally { release(); if (stashLocks.get(key) === tail) stashLocks.delete(key); }
}

/** The same, for an op that waits for git beside the loop (pull). */
export async function withAutoStashAsync(root: string, op: () => Promise<GitActionResult>): Promise<GitActionResult> {
  return await withAutoStash(root, op);
}

async function stashBefore(root: string): Promise<{ dirty: boolean; head: string } | { refused: GitActionResult }> {
  const dirty = (await gitAsync(root, ["status", "--porcelain"])).stdout.trim();
  if (!dirty) return { dirty: false, head: "" };
  const before = await stashTop(root);
  const head = (await gitAsync(root, ["rev-parse", "HEAD"])).stdout.trim();
  const pushed = await gitAsync(root, ["stash", "push", "--include-untracked", "-m", "agx: auto-stash before surgery"]);
  // A non-zero exit with a new stash on top still stashed (see stashPush): carry on.
  if (pushed.code !== 0 && await stashTop(root) === before) return { refused: { ok: false, error: "auto-stash failed — the operation was not started" } };
  return { dirty: true, head };
}

async function stashAfter(root: string, head: string, r: GitActionResult): Promise<GitActionResult> {
  if (!r.ok) {
    const untouched = (await gitAsync(root, ["rev-parse", "HEAD"])).stdout.trim() === head && (await gitAsync(root, ["status", "--porcelain"])).stdout.trim() === "";
    if (untouched && (await gitAsync(root, ["stash", "pop", "stash@{0}"])).code === 0) return r;
  }
  if (!r.ok) return { ...r, error: `${r.error ?? "operation failed"} — your changes are safe in stash@{0} ("agx: auto-stash before surgery")` };
  const popped = await gitAsync(root, ["stash", "pop", "stash@{0}"]);
  if (popped.code !== 0) {
    // The op succeeded; the pop hit a conflict (the op touched the same files).
    // Leaving the stash is the only honest option — the tree is NOT dirty by
    // us, it is the op's result, and the WIP is intact on the stack.
    return { ...r, error: `${r.error ?? "operation succeeded"}, but restoring your changes hit a conflict — they are safe in stash@{0} ("agx: auto-stash before surgery")` };
  }
  return r;
}

// --- interactive hunk staging (lazygit's signature) --------------------------
async function gitApplyStdin(root: string, args: string[], patch: string): Promise<{ code: number; stderr: string }> {
  try {
    // Through the spawn broker: a fork of the server stalls every request.
    const r = await runChild(["git", "-C", root, ...args], { stdin: patch, timeoutMs: 15_000 });
    return { code: r.code ?? 1, stderr: r.stderr || (r.error ?? "") };
  } catch (e) { return { code: 1, stderr: String(e) }; }
}

type HunkIn = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/** Stage / unstage / discard a single hunk by re-applying a one-hunk patch. */
export async function applyHunk(rootIn: string, pathAbs: unknown, staged: boolean, action: "stage" | "unstage" | "discard", hunk: HunkIn): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const abs = safeAbs(pathAbs); if (!abs) return { ok: false, error: "invalid path" };
  const rel = relative(root, abs);
  if (!inRepo(root, rel)) return { ok: false, error: "path escapes repo" };
  if (!hunk || !Array.isArray(hunk.lines) || !hunk.lines.length) return { ok: false, error: "invalid hunk" };
  // Every line must be a real diff body line (context/add/del/no-newline) — this
  // stops a crafted request smuggling extra `diff --git`/`@@`/`---` headers into
  // the reconstructed patch to retarget other files.
  for (const l of hunk.lines) if (typeof l !== "string" || !l.length || !" +-\\".includes(l[0])) return { ok: false, error: "invalid hunk line" };
  const nums = [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines];
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return { ok: false, error: "invalid hunk header" };

  const patch =
    `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n` +
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n` +
    hunk.lines.join("\n") + "\n";

  // stage: apply to index; unstage: reverse-apply the staged hunk from index;
  // discard: reverse-apply the working-tree hunk.
  const args =
    action === "stage" ? ["apply", "--cached", "--recount"]
      : action === "unstage" ? ["apply", "--cached", "--reverse", "--recount"]
      : action === "discard" ? ["apply", "--reverse", "--recount"]
      : null;
  if (!args) return { ok: false, error: "invalid action" };
  void staged;
  const r = await gitApplyStdin(root, args, patch);
  if (r.code !== 0) return { ok: false, error: r.stderr.trim() || "git apply failed (the hunk may no longer apply cleanly)" };
  return { ok: true, output: `${action}d hunk` };
}


/* ------------------------------------------- which two sides git stopped on */

/**
 * Name a commit as a branch, when it is the tip of one.
 *
 * Local heads before remote-tracking refs: `main` reads better than
 * `origin/main` and is the same commit when both point at it. Returns null
 * rather than inventing a name — a rebase's stopped commit is a commit, and
 * `name-rev` would happily call it `feat~2`, which is not a branch and reads
 * like one.
 */
async function refAt(root: string, sha: string): Promise<string | null> {
  if (!validHash(sha)) return null;
  const heads = (await gitAsync(root, ["for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/heads"]))
    .stdout.split("\n").filter(Boolean);
  if (heads.length) return heads[0]!;
  const remotes = (await gitAsync(root, ["for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/remotes"]))
    .stdout.split("\n").filter(Boolean).filter((n) => !n.endsWith("/HEAD"));
  return remotes[0] ?? null;
}

/** A commit's first line, so a side with no branch name is still nameable. */
async function subjectOf(root: string, sha: string): Promise<string> {
  if (!validHash(sha)) return "";
  const r = await gitAsync(root, ["log", "-1", "--format=%s", sha]);
  return r.code === 0 ? r.stdout.trim() : "";
}

const sideOf = async (root: string, sha: string, ref?: string | null): Promise<MergeSide | null> =>
  validHash(sha) ? { ref: ref ?? await refAt(root, sha), sha, subject: await subjectOf(root, sha) } : null;

/* Awaited twins of the three above, for the read routes (see mergeInfoAsync).
   Same commands in the same order; only the waiting differs. */
async function refAtAsync(root: string, sha: string): Promise<string | null> {
  if (!validHash(sha)) return null;
  const heads = (await gitAsync(root, ["for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/heads"]))
    .stdout.split("\n").filter(Boolean);
  if (heads.length) return heads[0]!;
  const remotes = (await gitAsync(root, ["for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/remotes"]))
    .stdout.split("\n").filter(Boolean).filter((n) => !n.endsWith("/HEAD"));
  return remotes[0] ?? null;
}

async function subjectOfAsync(root: string, sha: string): Promise<string> {
  if (!validHash(sha)) return "";
  const r = await gitAsync(root, ["log", "-1", "--format=%s", sha]);
  return r.code === 0 ? r.stdout.trim() : "";
}

async function sideOfAsync(root: string, sha: string, ref?: string | null): Promise<MergeSide | null> {
  if (!validHash(sha)) return null;
  const name = ref ?? await refAtAsync(root, sha);
  return { ref: name, sha, subject: await subjectOfAsync(root, sha) };
}

/** Read one of git's little state files, or "" — they are absent as often as
 *  they are present, and an absent one is not an error. */
function stateFile(dir: string, name: string): string {
  try { return readFileSync(join(dir, name), "utf8").trim(); } catch { return ""; }
}

/**
 * Which two things git has stopped between — measured from `.git`, not deduced.
 *
 * Every operation keeps its state somewhere different, and only one of them
 * keeps it in MERGE_HEAD:
 *
 *   merge         MERGE_HEAD is the incoming commit
 *   rebase        rebase-merge/{onto,head-name,stopped-sha,msgnum,end}, and
 *                 NO MERGE_HEAD at all — checked against a real rebase
 *   cherry-pick   CHERRY_PICK_HEAD
 *   revert        REVERT_HEAD
 *
 * The sides invert under a rebase, which is the whole reason this is worth
 * reading properly: git replays YOUR commits onto the other branch, so `ours`
 * is the branch you are landing on and `theirs` is your own work. Somebody —
 * or an agent — told to "prefer theirs" while thinking that means the base
 * resolves the entire rebase backwards, confidently.
 *
 * Goes through gitDir(), never `<root>/.git`: in a linked worktree that path is
 * a FILE containing a pointer, and every read here would come back empty.
 */
export async function mergeInfo(rootIn: unknown): Promise<MergeInfo> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, state: "clean", ours: null, theirs: null, error: "not a git repository root" };
  const dir = gitDir(root);
  if (!dir) return { ok: false, state: "clean", ours: null, theirs: null, error: "cannot find the git directory" };

  const state = treeState(root);
  const head = (await gitAsync(root, ["rev-parse", "HEAD"])).stdout.trim();
  const branch = (await gitAsync(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;

  const ask = mergeAsk(dir, state, head, branch);
  // Bisecting is a state, but not one with two sides to choose between.
  if (!ask) return { ok: true, state, ours: null, theirs: null };
  const ours = ask.ours ? await sideOf(root, ask.ours.sha, ask.ours.ref) : null;
  const theirs = ask.theirs ? await sideOf(root, ask.theirs.sha, ask.theirs.ref) : null;
  return { ok: true, state, ours, theirs, ...(ask.step ? { step: ask.step } : {}), ...(ask.total ? { total: ask.total } : {}) };
}

/**
 * {@link mergeInfo}, waiting for git beside the server's loop: what the read
 * routes call (`GET /git/merge-info`, and the merge session behind
 * `GET /git/merge-session`).
 *
 * mergeInfo is up to eight blocking spawns (HEAD, the branch, then two
 * for-each-ref and a log per side) on the server's only thread, and the
 * conflict screen asks for it while a merge is stopped, which on a loaded
 * machine is when a spawn is slow. A blocking spawn of the same kind was
 * measured holding the installed app for 9.7 s and 19.9 s.
 *
 * A twin, not a replacement, and that is the ceiling of this change: the
 * write paths (resolveWith, resolveBlocks, mergeContinue, reopenConflict)
 * still call the blocking mergeInfo, between blocking git writes of their
 * own. Which sides are asked about is decided once, in mergeAsk, so the two
 * cannot come to name different commits.
 */
export async function mergeInfoAsync(rootIn: unknown): Promise<MergeInfo> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, state: "clean", ours: null, theirs: null, error: "not a git repository root" };
  const dir = gitDir(root);
  if (!dir) return { ok: false, state: "clean", ours: null, theirs: null, error: "cannot find the git directory" };

  const state = treeState(root);
  const head = (await gitAsync(root, ["rev-parse", "HEAD"])).stdout.trim();
  const branch = (await gitAsync(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;

  const ask = mergeAsk(dir, state, head, branch);
  if (!ask) return { ok: true, state, ours: null, theirs: null };
  const ours = ask.ours ? await sideOfAsync(root, ask.ours.sha, ask.ours.ref) : null;
  const theirs = ask.theirs ? await sideOfAsync(root, ask.theirs.sha, ask.theirs.ref) : null;
  return { ok: true, state, ours, theirs, ...(ask.step ? { step: ask.step } : {}), ...(ask.total ? { total: ask.total } : {}) };
}

/** One side as it will be asked of git: the commit, and its name when the
 *  operation's own state already gives one. */
type SideAsk = { sha: string; ref?: string | null };

/**
 * Which two commits a stopped operation is between, read from its state
 * files. No git call: the blocking and the awaited mergeInfo both start here.
 * Null when the state has no two sides.
 */
function mergeAsk(
  dir: string, state: GitTreeState, head: string, branch: string | null,
): { ours: SideAsk | null; theirs: SideAsk | null; step?: number; total?: number } | null {
  switch (state) {
    case "merging":
      return { ours: { sha: head, ref: branch }, theirs: { sha: stateFile(dir, "MERGE_HEAD") } };

    case "rebasing": {
      // Two implementations, and they keep the same facts under different
      // names: the merge backend counts with msgnum/end, the apply backend
      // (`git rebase --apply`, and `git am`) with next/last.
      const md = existsSync(join(dir, "rebase-merge")) ? join(dir, "rebase-merge") : join(dir, "rebase-apply");
      const onto = stateFile(md, "onto");
      // head-name is a full ref: refs/heads/feat.
      const headName = stateFile(md, "head-name").replace(/^refs\/heads\//, "") || null;
      const stopped = stateFile(md, "stopped-sha") || stateFile(md, "original-commit") || head;
      const step = Number(stateFile(md, "msgnum") || stateFile(md, "next")) || undefined;
      const total = Number(stateFile(md, "end") || stateFile(md, "last")) || undefined;
      return {
        // Inverted on purpose: see above.
        ours: { sha: onto || head },
        theirs: stopped === head && headName ? { sha: stopped, ref: headName } : { sha: stopped },
        ...(step ? { step } : {}),
        ...(total ? { total } : {}),
      };
    }

    case "cherry-picking":
      return { ours: { sha: head, ref: branch }, theirs: { sha: stateFile(dir, "CHERRY_PICK_HEAD") } };

    case "reverting":
      return { ours: { sha: head, ref: branch }, theirs: { sha: stateFile(dir, "REVERT_HEAD") } };

    default:
      return null;
  }
}

/* -------------------------------------- what WOULD conflict, without merging */

/** Answers are cached briefly: the pull-request panel polls, and each miss is
 *  a network fetch plus a tree merge. A minute is shorter than anyone's
 *  round trip to GitHub and back. */
const PREVIEW_TTL_MS = 60_000;
const previewCache = new Map<string, { at: number; v: ConflictPreview; localTip: string }>();

/** A push moves the remote while the local tip stays put, which is the one
 *  change the tip check cannot see: drop every answer so the next look fetches. */
export function forgetConflictPreviews(): void { previewCache.clear(); }

export interface ConflictPreview {
  ok: boolean;
  /** Paths that would conflict, in git's own order. Empty when it merges clean. */
  conflicts: string[];
  clean: boolean;
  /** The refs could not be fetched, so this is from whatever was last pulled
   *  down. Worth saying rather than presenting an old answer as current. */
  stale?: boolean;
  /**
   * You already merged the base in, here, and have not pushed it.
   *
   * The case this exists for: the conflict is settled in a worktree on this
   * machine and the merge commit is local, so GitHub is still perfectly
   * correct that the pull request conflicts — and the panel was repeating that
   * while the answer sat on the same disk it was drawing on. "Merging is
   * blocked" is true of GitHub and false of you, and the difference is one
   * push.
   *
   * `ahead` is how many commits the local branch has that the pushed head does
   * not, so the banner can say what pushing would send.
   */
  resolvedLocally?: { branch: string; ahead: number };
  /** The commit the merge was tried against as the pull request's head. When
   *  the caller passed GitHub's head SHA and git has it, it is that SHA — so
   *  the panel can tell a verdict about the head GitHub has from one about a
   *  stale remote-tracking ref. */
  headSha?: string;
  /** The tree git wrote for the merge, conflicted files included with their
   *  markers. It is what lets one file be read back without merging again; an
   *  unreachable object, so gc may take it — conflictPreviewFile asks again. */
  tree?: string;
  error?: string;
}

/**
 * Which files a merge would conflict on — without performing the merge.
 *
 * `git merge-tree --write-tree --name-only` merges two commits entirely in
 * the object database: it writes a tree, prints the conflicted paths, and exits
 * 1 if there were any. Checked against a real repository: the working tree is
 * untouched, HEAD does not move, and `git status` is empty afterwards. That
 * matters because this runs from a panel poll on a checkout somebody is
 * working in — the existing "Resolve conflicts" button makes a real merge in a
 * worktree of its own, which is the right thing to do when you are about to
 * resolve, and much too much to do just to name three files.
 *
 * The refs are fetched first. GitHub is the authority on what these branches
 * are, and a list built from a stale remote-tracking ref names files that may
 * no longer conflict — a wrong list is worse than none. When the fetch fails
 * the answer is still given, marked stale, because offline-and-approximate
 * beats offline-and-silent.
 */
export async function conflictPreview(rootIn: unknown, base: string, head: string, number?: number, githubHead?: string): Promise<ConflictPreview> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, conflicts: [], clean: false, error: "not a git repository root" };
  if (!validRef(base) || !validRef(head)) return { ok: false, conflicts: [], clean: false, error: "invalid branch name" };
  const pr = Number.isInteger(number) && (number as number) > 0 ? (number as number) : null;
  const sha = githubHead && /^[0-9a-f]{40,64}$/.test(githubHead) ? githubHead : null;

  // GitHub's head is in the key: a push made anywhere — a terminal, another
  // machine, the web editor — moves it, and the next look recomputes.
  const key = `${root}\u0000${base}\u0000${head}\u0000${pr ?? ""}\u0000${sha ?? ""}`;

  /*
   * The clock is the ceiling; the branch is the trigger.
   *
   * A minute of cache is fine for a pull request nobody is touching, and much
   * too long for the one you are working on: you resolve the conflict in a
   * worktree, commit, push, and the panel goes on saying "merging is blocked"
   * because the answer it has is fifty seconds old. The thing that actually
   * changed is a ref on this disk, and reading it costs a rev-parse.
   *
   * So a cached answer is kept only while the local branch is where it was.
   * Move it — a merge, a commit, a rebase, anything that precedes a push — and
   * the next look recomputes, fetch and all. No polling, no extra network on
   * the quiet path.
   */
  const localTipOf = async (b: string) => (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${b}^{commit}`])).stdout.trim();
  const tip = await localTipOf(head);
  const hit = previewCache.get(key);
  if (hit && Date.now() - hit.at < PREVIEW_TTL_MS && hit.localTip === tip) return hit.v;

  /*
   * Explicit refspecs rather than `git fetch origin <branch>`, whose effect on
   * the remote-tracking refs depends on how the remote happens to be
   * configured. These land where they are named or not at all.
   *
   * And the head comes from `refs/pull/<n>/head` when the pull request's
   * number is known. Measured against this repository's own open pull
   * requests: one of the two is from a FORK, so `refs/heads/<branch>` does not
   * exist on origin at all and the first version of this answered "no local
   * copy of provider-usage-gauges-462" for a pull request that conflicts in a
   * file it could name perfectly well. On a public repository a fork is the
   * ordinary case, not the exception — and the same ref also survives the
   * author deleting their branch while the pull request is still open.
   */
  const spec = [`+refs/heads/${base}:refs/remotes/origin/${base}`];
  if (pr) spec.push(`+refs/pull/${pr}/head:refs/remotes/origin/pr/${pr}`);
  else spec.push(`+refs/heads/${head}:refs/remotes/origin/${head}`);
  const fetched = await gitAsync(root, ["fetch", "--quiet", "origin", ...spec]);
  const stale = fetched.code !== 0;

  const have = async (ref: string) => (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
  const pick = async (b: string) => (await have(`origin/${b}`) ? `origin/${b}` : await have(b) ? b : null);
  const a = await pick(base);
  // The pull ref first: it is the pull request's actual head wherever it
  // lives, and a same-named local branch may be something else entirely.
  /*
   * GitHub's own head SHA outranks every ref on this disk.
   *
   * Measured on a real pull request: the merge was pushed, GitHub said
   * MERGEABLE and its head contained the base, and this answered "2 files
   * conflict" and "1143 commits ahead of what GitHub has" — the comparison ran
   * against a remote-tracking ref that was not where GitHub's head was. When
   * the fetch above did not bring that commit down, it is asked for by SHA,
   * once; only if that fails too does the answer fall back to the refs.
   */
  if (sha && !await have(sha)) await gitAsync(root, ["fetch", "--quiet", "origin", sha]);
  const z = (sha && await have(sha) ? sha : null)
    ?? (pr && await have(`origin/pr/${pr}`) ? `origin/pr/${pr}` : null) ?? await pick(head);
  if (!a || !z) {
    const v: ConflictPreview = { ok: false, conflicts: [], clean: false, error: `no local copy of ${!a ? base : head} — fetch first` };
    previewCache.set(key, { at: Date.now(), v, localTip: tip });
    return v;
  }

  const r = await gitAsync(root, ["merge-tree", "--write-tree", "--name-only", a, z]);
  // Older git has no --write-tree (it arrived in 2.38) and answers with a
  // usage error rather than a merge. Saying so beats reporting "no conflicts".
  if (r.code !== 0 && r.code !== 1) {
    const v: ConflictPreview = { ok: false, conflicts: [], clean: false, error: r.stderr.trim() || "git could not compare those branches" };
    previewCache.set(key, { at: Date.now(), v, localTip: tip });
    return v;
  }
  // Line 1 is the written tree's oid; the conflicted paths follow, and a blank
  // line ends them before git's own commentary.
  const lines = r.stdout.split("\n");
  const tree = lines[0]!.trim();
  const conflicts: string[] = [];
  for (const l of lines.slice(1)) { if (!l.trim()) break; conflicts.push(l); }

  /*
   * Before answering "it conflicts", look at what is on this machine.
   *
   * A local branch of the same name that already CONTAINS the base has had the
   * merge done in it. Two `merge-base --is-ancestor` calls and a rev-list, all
   * against refs already fetched above — no network, and only on the path
   * where there is a conflict to explain, so a clean pull request pays nothing.
   */
  let resolvedLocally: ConflictPreview["resolvedLocally"];
  if (conflicts.length && await have(head)) {
    const contains = (await gitAsync(root, ["merge-base", "--is-ancestor", a, head])).code === 0;
    if (contains) {
      // What pushing would send: commits the local branch has and the pushed
      // head does not. Counted against `z`, which is the pull request's actual
      // head wherever it lives.
      const ahead = Number((await gitAsync(root, ["rev-list", "--count", `${z}..${head}`])).stdout.trim()) || 0;
      resolvedLocally = { branch: head, ahead };
    }
  }

  const headSha = (await gitAsync(root, ["rev-parse", "--verify", "--quiet", `${z}^{commit}`])).stdout.trim();
  const v: ConflictPreview = {
    ok: true, conflicts, clean: r.code === 0,
    ...(headSha ? { headSha } : {}),
    ...(/^[0-9a-f]{40,64}$/.test(tree) ? { tree } : {}),
    ...(stale ? { stale: true } : {}),
    ...(resolvedLocally ? { resolvedLocally } : {}),
  };
  if (previewCache.size > 200) previewCache.clear();
  previewCache.set(key, { at: Date.now(), v, localTip: tip });
  return v;
}

/* --------------------------------------------- the set git stops remembering */

/**
 * A name for THIS stop, not for the operation.
 *
 * A rebase stops once per commit with a different set of files each time, so
 * the commit being replayed is part of the identity: settle commit 1 and
 * commit 2's screen must not open claiming three files are already done.
 */
export function sessionOp(info: MergeInfo): string {
  if (!info.theirs?.sha || info.state === "clean" || info.state === "bisecting") return "";
  return `${info.state}:${info.theirs.sha}`;
}

/**
 * What this stop conflicted, including the files already resolved.
 *
 * The observation happens here, on read, because there is no other moment
 * that reliably happens: the panel may be opened at any point during a merge,
 * including one somebody started in a terminal an hour ago.
 */
export async function mergeSession(rootIn: unknown): Promise<MergeSessionView> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, op: "", files: [], left: [], mine: [], error: "not a git repository root" };
  const info = await mergeInfo(root);
  const left = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\u0000").filter(Boolean);
  return sessionView(root, info, left);
}

/** {@link mergeSession}, waiting for git beside the server's loop: what
 *  `GET /git/merge-session` calls. See mergeInfoAsync for why, and for what
 *  still uses the blocking one. */
export async function mergeSessionAsync(rootIn: unknown): Promise<MergeSessionView> {
  const root = await repoRootAsync(rootIn);
  if (!root) return { ok: false, op: "", files: [], left: [], mine: [], error: "not a git repository root" };
  const info = await mergeInfoAsync(root);
  const left = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\u0000").filter(Boolean);
  const view = sessionView(root, info, left);
  if (view.op && left.length) {
    const places: Record<string, number> = {};
    for (const rel of left.slice(0, 200)) {
      try {
        const abs = join(root, rel);
        if (statSync(abs).size > 2_000_000) continue;
        places[rel] = (readFileSync(abs, "utf8").match(/^<<<<<<< /gm) ?? []).length;
      } catch { /* a file git lists but the disk lacks: no count */ }
    }
    view.places = places;
  }
  return view;
}

/** The session as the screen reads it, from what git just said. The
 *  observation (see mergeSession) happens here, for both ways of asking. */
function sessionView(root: string, info: MergeInfo, left: string[]): MergeSessionView {
  const op = sessionOp(info);
  if (!op) {
    // Nothing is stopped. Whatever we knew is about a merge that is over.
    return { ok: true, op: "", files: [], left, mine: [] };
  }
  const stop = observe(root, op, left);
  return { ok: true, op, files: stop.files, left, mine: stop.mine };
}

/**
 * Put a resolved file back to how git left it.
 *
 * `git checkout --merge -- <path>` is the obvious way to do this and it is a
 * shredder. Driven against a real repository: hand-resolve a conflict, stage
 * it, run that command — exit 0, not one word of output, and the hand-written
 * resolution replaced by the original markers. It is the same destruction the
 * whole-file `--ours` already sits behind a confirmation for, on a control
 * that reads like an undo.
 *
 * So it refuses without an explicit confirmation, and the refusal says what
 * would be lost — including, when the file was resolved somewhere else, that
 * the work being thrown away is not ours and we cannot say what it was.
 */
export async function reopenConflict(rootIn: unknown, relIn: unknown, confirmIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const rels = validRels(root, [relIn]);
  if (!rels?.length) return { ok: false, error: "invalid path" };
  const rel = rels[0]!;

  const info = await mergeInfo(root);
  const op = sessionOp(info);
  if (!op) return { ok: false, error: "nothing is being merged here — there is no conflict to put back" };
  const stop = stopFor(root, op);
  if (!stop?.files.includes(rel)) {
    return { ok: false, error: `${rel} was not one of this merge's conflicts` };
  }
  const unmerged = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\u0000").filter(Boolean);
  if (unmerged.includes(rel)) return { ok: false, error: `${rel} is still conflicted — there is nothing to put back` };

  if (confirmIn !== true) {
    const mine = stop.mine.includes(rel);
    return {
      ok: false,
      error: mine
        ? `This throws away how ${rel} was resolved and restores the original conflict. Confirm to continue.`
        : `${rel} was resolved outside this panel — by an agent, an editor, or by hand. Putting the conflict back deletes that work and this panel cannot show you what it was. Open the file first if you are not sure. Confirm to continue.`,
    };
  }

  const r = await runAsync(root, ["checkout", "--merge", "--", rel]);
  if (!r.ok) return r;
  // Verify rather than assume: `checkout --merge` exits 0 in cases where it
  // has done nothing, and a button that silently does nothing is worse than
  // one that fails.
  const after = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\u0000").filter(Boolean);
  if (!after.includes(rel)) return { ok: false, error: `git did not put the conflict in ${rel} back` };
  noteReopened(root, op, rel);
  return { ok: true, output: `${rel} is conflicted again` };
}

/**
 * What must not run while git is stopped in the middle of something.
 *
 * The screen hides these, and hiding is not enforcement: the routes are still
 * there, the Diff view reaches some of them, and an agent with the app open
 * reaches all of them. So the refusal lives here, where it applies to whoever
 * asks.
 *
 * The list is not "everything". Each of these is either destructive in this
 * state or produces a result nobody wants:
 *
 *   staging, unstaging, discarding, hunk surgery — this is how a file with
 *     `<<<<<<<` in it gets marked resolved, and how a conflicted file gets
 *     thrown away by a control meant for ordinary edits;
 *   committing — a merge is finished with `merge --continue`, which checks for
 *     leftover markers first; `commit` does not;
 *   push and pull — push publishes the state from BEFORE the merge, which
 *     reads as "my merge vanished"; pull refuses anyway, with git's wording;
 *   checkout, branch delete or rename, reset, stash, another merge or rebase —
 *     all of them either fail obscurely or leave two operations in flight.
 *
 * Fetch is absent on purpose: it writes nothing to the working tree and it is
 * often exactly what you want before deciding.
 */
const STOPPED_REFUSES = new Set([
  "/git/stage", "/git/unstage", "/git/stage-all", "/git/unstage-all",
  "/git/discard", "/git/apply-hunk", "/git/commit-staged",
  "/git/push", "/git/pull", "/git/sync-base",
  "/git/checkout", "/git/branch-delete", "/git/branch-rename", "/git/reset",
  "/git/stash-push", "/git/stash-apply", "/git/stash-pop",
  "/git/merge", "/git/rebase", "/git/undo-merge",
]);

/**
 * The refusal, or null to let it through.
 *
 * Says what to do rather than what happened: "finish it or abandon it" is the
 * whole content of the message, and the two buttons that do those things are
 * on the screen it will appear on.
 */
export async function stoppedRefusal(rootIn: unknown, pathname: string): Promise<GitActionResult | null> {
  if (!STOPPED_REFUSES.has(pathname)) return null;
  const root = await repoRootAsync(rootIn);
  if (!root) return null;
  const state = treeState(root);
  if (state === "clean" || state === "bisecting") return null;
  const n = (await gitAsync(root, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim();
  const left = n ? n.split("\n").length : 0;
  // "merging" -> "merge", "rebasing" -> "rebase"; stripping "ing" gave "merg".
  const doing = ({ merging: "merge", rebasing: "rebase", reverting: "revert", "cherry-picking": "cherry-pick" } as Record<string, string>)[state] ?? state;
  return {
    ok: false,
    error: left
      ? `This checkout is mid-${doing} with ${left} file${left === 1 ? "" : "s"} still conflicted. Resolve them, or abandon the ${doing}, before anything else.`
      : `This checkout is mid-${doing}. Finish it or abandon it before anything else.`,
  };
}

/**
 * Files that are staged but still read as conflicted.
 *
 * The gap `--diff-filter=U` cannot see: anything can `git add` a file with
 * markers still in it — an agent that stopped early, an editor, a stray
 * `git add -A` — and from then on git considers it resolved and will happily
 * commit the markers into the branch.
 *
 * Scoped to this stop's own files, with the same patterns the parser uses. A
 * sweep of the whole index would be both slow and wrong: this repository has
 * test fixtures whose committed content is conflict markers, and they would
 * block every merge forever.
 */
export function markersLeft(root: string, rels: string[]): string[] {
  const out: string[] = [];
  for (const rel of rels) {
    let text: string;
    if (!staysIn(root, join(root, rel))) continue;
    try { text = readFileSync(join(root, rel), "utf8"); } catch { continue; }
    if (text.includes("\u0000")) continue;
    for (const line of text.split("\n")) {
      if (C_START.test(line) || C_MID.test(line) || C_END.test(line)) { out.push(rel); break; }
    }
  }
  return out;
}

/* ------------------------------------------------- conflicts, block by block */

/**
 * One `<<<<<<< / ======= / >>>>>>>` region, and the file around it.
 *
 * Whole-file `ours`/`theirs` covers a lockfile or a generated migration, but it
 * is the wrong tool the moment a file has two unrelated conflicts — taking one
 * side wholesale to fix the first silently discards your work in the second.
 * That is the failure this exists to prevent: not a finer-grained version of
 * the same feature, but the case where the existing one loses code.
 */

const C_START = /^<<<<<<< ?(.*)$/;
const C_BASE = /^\|\|\|\|\|\|\| ?(.*)$/;
const C_MID = /^=======\s*$/;
const C_END = /^>>>>>>> ?(.*)$/;

/**
 * Parse a conflicted file into blocks and the text between them.
 *
 * Returns segments rather than only the blocks so that resolving is a rebuild
 * rather than an edit: reassembling from the parts cannot drift from what was
 * shown, whereas patching the original by line number can if anything touched
 * the file in between.
 */
function splitConflicts(text: string): { segments: (string[] | ConflictBlock)[]; blocks: ConflictBlock[] } {
  const lines = text.split("\n");
  // Plain runs are kept as line arrays, not joined strings: an empty run (a
  // conflict at the very start or end of the file, or two adjacent conflicts)
  // must contribute zero lines on reassembly. Joining "" with "\n" instead
  // injected a spurious blank line and silently corrupted the staged file.
  const segments: (string[] | ConflictBlock)[] = [];
  const blocks: ConflictBlock[] = [];
  let plain: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const m = C_START.exec(lines[i]!);
    if (!m) { plain.push(lines[i]!); continue; }

    const ours: string[] = [], theirs: string[] = [];
    let base: string[] | undefined;
    let side: "ours" | "base" | "theirs" = "ours";
    let theirLabel = "";
    const startLine = i + 1;
    let closed = false;

    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (C_BASE.test(l)) { side = "base"; base = []; continue; }
      if (C_MID.test(l)) { side = "theirs"; continue; }
      const e = C_END.exec(l);
      if (e) { theirLabel = e[1] ?? ""; closed = true; break; }
      (side === "ours" ? ours : side === "base" ? base! : theirs).push(l);
    }

    // An unterminated marker is not a conflict, it is a file that happens to
    // contain the characters — a diff pasted into a README, or this source
    // file. Kept as ordinary text instead of swallowing the rest of the
    // document into a block nobody can resolve.
    if (!closed) {
      plain.push(lines[startLine - 1]!);
      for (const l of ours) plain.push(l);
      if (base) { plain.push("|||||||"); for (const l of base) plain.push(l); }
      if (side === "theirs") plain.push("=======");
      for (const l of theirs) plain.push(l);
      continue;
    }

    const block: ConflictBlock = {
      index: blocks.length, line: startLine, ours, theirs,
      ...(base ? { base } : {}),
      ourLabel: m[1] || "ours", theirLabel: theirLabel || "theirs",
    };
    segments.push(plain);
    plain = [];
    segments.push(block);
    blocks.push(block);
  }
  segments.push(plain);
  return { segments, blocks };
}

/**
 * A fingerprint of the file exactly as it was parsed.
 *
 * Cheap and deterministic — length plus a djb2 over the text. Its only job is
 * to answer "is this still the file I showed?", and the thing it guards
 * against is another writer (an agent in a tmux tab, nvim, a rerun of the
 * merge), not a forger.
 */
export function contentStamp(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}.${h.toString(36)}`;
}

/**
 * Walk the parsed segments and give every line its real number.
 *
 * Raw numbers: the ones the file has on disk right now, markers included. That
 * is deliberate — they are what nvim shows when the panel jumps you to a
 * conflict, and a second numbering scheme that disagrees with the editor is
 * worse than none.
 */
function locate(segments: (string[] | ConflictBlock)[]): ConflictSegment[] {
  const out: ConflictSegment[] = [];
  let cur = 1;
  for (const seg of segments) {
    if (Array.isArray(seg)) {
      if (seg.length) out.push({ kind: "text", from: cur, lines: seg });
      cur += seg.length;
      continue;
    }
    const mid = cur + 1 + seg.ours.length + (seg.base ? 1 + seg.base.length : 0);
    seg.ourLine = cur + 1;
    seg.theirLine = mid + 1;
    seg.endLine = mid + 1 + seg.theirs.length;
    out.push({ kind: "conflict", index: seg.index });
    cur = seg.endLine + 1;
  }
  return out;
}

/**
 * The whole conflicted file, not the conflicts on their own.
 *
 * `splitConflicts` has always returned the text between the blocks; the block
 * endpoint discarded it, so the screen showed regions with nothing around them
 * and no way to tell what the code they sit in does. This is the same parse,
 * kept whole.
 */
/** How much of a conflicted file this endpoint is willing to send. Four
 *  megabytes is a very large lockfile and a very small reason to hang a
 *  browser tab. */
const CONFLICT_FILE_MAX = 4 * 1024 * 1024;

export async function conflictFile(rootIn: unknown, relIn: unknown): Promise<ConflictFile> {
  return conflictFileAt(await repoRootAsync(rootIn), relIn);
}

/** {@link conflictFile} for `GET /git/conflict-file`: the one git call in it,
 *  finding the repository root, waits beside the server's loop. The file
 *  itself is read the same way by both. */
export async function conflictFileAsync(rootIn: unknown, relIn: unknown): Promise<ConflictFile> {
  return conflictFileAt(await repoRootAsync(rootIn), relIn);
}

function conflictFileAt(root: string | null, relIn: unknown): ConflictFile {
  const empty = { segments: [], blocks: [], lines: 0, stamp: "" };
  if (!root) return { ok: false, ...empty, error: "not a git repository root" };
  const rels = validRels(root, [relIn]);
  if (!rels?.length) return { ok: false, ...empty, error: "invalid path" };
  if (!staysIn(root, join(root, rels[0]!))) return { ok: false, ...empty, error: "that path leaves the repository" };
  let text: string;
  try { text = readFileSync(join(root, rels[0]!), "utf8"); }
  catch { return { ok: false, ...empty, error: "cannot read that file" }; }
  return parseConflictText(text);
}

/** The size and binary refusals and the parse, shared by the file on disk and
 *  the one read out of a preview tree. */
function parseConflictText(text: string): ConflictFile {
  const empty = { segments: [], blocks: [], lines: 0, stamp: "" };
  // A binary file has no lines to choose between, so whole-file is the only
  // resolution — saying so beats rendering its bytes.
  if (text.includes("\u0000")) return { ok: false, ...empty, error: "binary file — resolve it whole" };
  // Above this it is not a file somebody reads a conflict in, it is a
  // generated artefact — and sending it would be megabytes of JSON to render a
  // screen nobody can use. Refused outright rather than truncated: a silently
  // shortened file is how you resolve a conflict you were never shown.
  if (text.length > CONFLICT_FILE_MAX) {
    return { ok: false, ...empty, error: `too big to work through here (${(text.length / 1e6).toFixed(1)} MB) — take one side for the whole file, or open it in your editor` };
  }
  const { segments, blocks } = splitConflicts(text);
  // locate() writes the line numbers onto the blocks, so it runs before they
  // are handed over.
  const located = locate(segments);
  return {
    ok: true,
    segments: located,
    blocks,
    lines: text.split("\n").length,
    stamp: contentStamp(text),
  };
}

/**
 * One conflicted file of a pull request, read out of the tree the preview
 * merge wrote — nothing is checked out and nothing is merged again.
 *
 * Only a path the preview itself named is read, so this cannot be pointed at an
 * arbitrary blob. A modify/delete conflict has no markers (git keeps the
 * surviving side as it is), which `noMarkers` says rather than showing a file
 * that looks resolved.
 */
export async function conflictPreviewFile(
  rootIn: unknown, base: string, head: string, number: number, path: unknown,
): Promise<ConflictFile & { noMarkers?: boolean }> {
  const empty = { segments: [], blocks: [], lines: 0, stamp: "" };
  const fail = (error: string) => ({ ok: false, ...empty, error });
  if (typeof path !== "string" || !path) return fail("invalid path");
  const root = await repoRootAsync(rootIn);
  if (!root) return fail("not a git repository root");
  const read = async (v: ConflictPreview) => {
    if (!v.ok) return { error: v.error ?? "could not compare those branches" };
    if (!v.conflicts.includes(path)) return { error: "that file is not in the conflict list" };
    if (!v.tree) return { error: "git did not report a merge tree" };
    const obj = `${v.tree}:${path}`;
    // Size first: the cap should refuse a generated artefact before it is
    // read into memory, not after.
    const size = await gitAsync(root, ["cat-file", "-s", obj]);
    if (size.code !== 0) return { gone: true as const };
    if (Number(size.stdout.trim()) > CONFLICT_FILE_MAX) return { error: "too big to preview here — open it in your editor" };
    const blob = await gitAsync(root, ["cat-file", "blob", obj]);
    return blob.code === 0 ? { text: blob.stdout } : { gone: true as const };
  };
  let got = await read(await conflictPreview(root, base, head, number));
  if ("gone" in got) {
    // The tree is unreachable, so gc or a prune can have taken it while the
    // cache still named it. Forget the answer and merge once more.
    for (const k of previewCache.keys()) if (k.startsWith(`${root}\u0000`)) previewCache.delete(k);
    got = await read(await conflictPreview(root, base, head, number));
  }
  if ("gone" in got) return fail("git has no content for that file in the merge — it may be deleted on one side");
  if ("error" in got) return fail(got.error!);
  const parsed = parseConflictText(got.text);
  return parsed.ok && !parsed.blocks.length ? { ...parsed, noMarkers: true } : parsed;
}

export async function conflictBlocks(rootIn: unknown, relIn: unknown): Promise<{
  ok: boolean; blocks: ConflictBlock[]; error?: string;
}> {
  return conflictBlocksAt(await repoRootAsync(rootIn), relIn);
}

/** {@link conflictBlocks} for `GET /git/conflict-blocks`, the root found
 *  without holding the server's loop. */
export async function conflictBlocksAsync(rootIn: unknown, relIn: unknown): Promise<{
  ok: boolean; blocks: ConflictBlock[]; error?: string;
}> {
  return conflictBlocksAt(await repoRootAsync(rootIn), relIn);
}

function conflictBlocksAt(root: string | null, relIn: unknown): {
  ok: boolean; blocks: ConflictBlock[]; error?: string;
} {
  if (!root) return { ok: false, blocks: [], error: "not a git repository root" };
  const rels = validRels(root, [relIn]);
  if (!rels?.length) return { ok: false, blocks: [], error: "invalid path" };
  if (!staysIn(root, join(root, rels[0]!))) return { ok: false, blocks: [], error: "that path leaves the repository" };
  let text: string;
  try { text = readFileSync(join(root, rels[0]!), "utf8"); }
  catch { return { ok: false, blocks: [], error: "cannot read that file" }; }
  // A binary file has no lines to choose between, so whole-file is the only
  // resolution — saying so beats rendering its bytes as a diff.
  if (text.includes("\u0000")) return { ok: false, blocks: [], error: "binary file — resolve it whole" };
  return { ok: true, blocks: splitConflicts(text).blocks };
}


/**
 * Write one decision per block, then stage the file.
 *
 * The choice count must match what is in the file. A client holding a stale
 * parse would otherwise apply choice N to a block that is no longer the Nth —
 * resolving the wrong conflict with the wrong side, and looking like it worked.
 * Refusing costs a reload; guessing costs code.
 */
/** As many lines as one hand-written block may carry. Generous for a real
 *  edit, small enough that a runaway client cannot post a book. */
const EDIT_MAX_LINES = 5000;

/**
 * Check a list of block decisions, and say what is wrong with it in words the
 * screen can show.
 *
 * The one that matters is the marker check. A hand-written block containing
 * `<<<<<<<` would be staged by git as RESOLVED while the file still reads as
 * conflicted — so the next parse finds a conflict git does not know about, and
 * the commit carries the markers. Every other rule here is hygiene; that one
 * is the difference between a resolution and a corrupted file.
 */
function validateChoices(list: unknown[]): string | null {
  const sides = new Set(["ours", "theirs", "both", "theirs-first"]);
  for (const c of list) {
    if (typeof c === "string") {
      if (!sides.has(c)) return "unknown choice";
      continue;
    }
    if (!c || typeof c !== "object" || !Array.isArray((c as { edit?: unknown }).edit)) return "unknown choice";
    const lines = (c as { edit: unknown[] }).edit;
    if (lines.length > EDIT_MAX_LINES) return `an edited block is limited to ${EDIT_MAX_LINES} lines`;
    for (const l of lines) {
      if (typeof l !== "string") return "an edited block must be lines of text";
      // Lines, not a blob: the reassembly joins with "\n", so an embedded
      // newline would silently produce a line count nobody chose.
      if (l.includes("\n") || l.includes("\r")) return "an edited block must be split into lines";
      if (C_START.test(l) || C_MID.test(l) || C_END.test(l) || C_BASE.test(l)) {
        return "an edited block cannot contain conflict markers — git would stage it as resolved while the file still reads as conflicted";
      }
    }
  }
  return null;
}

export async function resolveBlocks(rootIn: unknown, relIn: unknown, choicesIn: unknown, stampIn?: unknown): Promise<GitActionResult> {
  const root = await repoRootAsync(rootIn); if (!root) return { ok: false, error: "not a git repository root" };
  const g = await guard(root); if (g) return g;
  const rels = validRels(root, [relIn]);
  if (!rels?.length) return { ok: false, error: "invalid path" };
  if (!Array.isArray(choicesIn)) return { ok: false, error: "choices must be a list" };
  const bad = validateChoices(choicesIn);
  if (bad) return { ok: false, error: bad };
  const choices = choicesIn as BlockChoice[];

  const abs = join(root, rels[0]!);
  // A write too: resolving through a link would rewrite whatever it points at.
  if (!staysIn(root, abs)) return { ok: false, error: "that path leaves the repository" };
  let text: string;
  try { text = readFileSync(abs, "utf8"); } catch { return { ok: false, error: "cannot read that file" }; }
  // The count check below catches a stale parse only when the number of
  // conflicts changed. A rewrite that kept the count — an agent resolving one
  // block and reintroducing another, the merge rerun — passes it, and then
  // choice N lands on a block that is no longer the Nth. The stamp catches
  // that too, and it is what the whole-file view sends.
  if (typeof stampIn === "string" && stampIn && stampIn !== contentStamp(text)) {
    return { ok: false, error: "that file changed since you opened it — reload it" };
  }
  const { segments, blocks } = splitConflicts(text);
  if (blocks.length !== choices.length) {
    return { ok: false, error: `the file has ${blocks.length} conflicts, not ${choices.length} — reload it` };
  }
  if (!blocks.length) return { ok: false, error: "no conflicts left in that file" };

  // Reassemble by flattening line arrays, not by joining segment strings: the
  // markers occupied whole lines, so a resolved block simply substitutes its
  // chosen lines for the marker region. An empty plain run adds no line and so
  // no newline — which is exactly what a boundary conflict needs.
  const outLines: string[] = [];
  for (const seg of segments) {
    if (Array.isArray(seg)) { outLines.push(...seg); continue; }
    const c = choices[seg.index]!;
    outLines.push(...(
      typeof c !== "string" ? c.edit
      : c === "ours" ? seg.ours
      : c === "theirs" ? seg.theirs
      : c === "both" ? [...seg.ours, ...seg.theirs]
      : [...seg.theirs, ...seg.ours]
    ));
  }
  const out = outLines.join("\n");

  try { writeFileSync(abs, out); } catch { return { ok: false, error: "cannot write that file" }; }
  const added = await runAsync(root, ["add", "--", rels[0]!]);
  if (added.ok) noteResolved(root, sessionOp(await mergeInfo(root)), [rels[0]!]);
  return added;
}
