import { publishListChecks } from "./prListChecks.ts";
import type { AutoEntry } from "./housekeeping.ts";
import type { FlowRoleRow } from "../../../shared/browserWorkers.ts";
import type { Plan as CleanupPlan, Report as CleanupReport } from "./cleanupPr.ts";
import { deskGated } from "./deskGate.ts";
import { finalAnswers } from "./finalAnswers.ts";
import { clickupListIdShape } from "../../../shared/cardRef.ts";
import type { LookupAnswer } from "./remoteRepos.ts";
import { invalidate as forgetShared, load as remoteLoad } from "./remoteStore.ts";
import type { UiAction, Field, NoteReply, NoteStatus, PluginPanel, PluginPrNotes, PrNotesSummary } from "./pluginTypes.ts";
import type { ImportedPlace } from "./desktop.ts";
import type { JiraAddChoice, JiraEpicCardsOut, JiraProjectBoard, JiraSpacePickerOut, JiraSpacesEdit, JiraSpacesOut, JiraSpaceTreeOut } from "../../../shared/jiraSpaces.ts";
import type { Policy } from "../../../shared/orchestration.ts";
import type { Flow } from "../../../shared/flow.ts";
import type { PreflightTarget } from "../../../shared/preflightEngine.ts";
import type { ActionAnswer, ActionBody, GithubAnswer, ItemsAnswer, SettingsAnswer, SettingsChange } from "../../../shared/polaris.ts";
import type { AccountsOut } from "../../../shared/pluginAccounts.ts";
import type { SettingRequestView } from "../../../shared/settingClass.ts";
import { DEFAULT_LAUNCH_DENY, type LaunchMode, type LaunchPermissions } from "../../../shared/launchModes.ts";
import type { PinnedPlace, PrWatchFire, PrWatchRule, PrWatchSetItem, PrWatchState, SecretScanReport } from "../../../shared/types.ts";
import type { PrView } from "../../../shared/prFilter.ts";
import type { AskedAlert } from "../../../shared/notifyPayload.ts";
import type { CheckOnBasePlan, CheckOnBaseStatus } from "../../../shared/checkOnBase.ts";
import type { WatchEvent, UsageOpens, SessionRollup, StatsSummary, SkillInfo, FileChange, DiffHunk, Insight, Collision, PendingGate, GateRecord, SessionDetail, GitStatusResponse, CommitResult, WalkthroughResult, WalkthroughInputFile, GitRepoRef, FsCompletion, FolderPrecheck, WorkingTree, GitActionResult, GitBranch, GitCommit, GitStash, GitGraphLine, GitWorktree, WorktreeLeftovers, GitRemote, GitRemoteBranch, GitTag, GitTagOrigin, GitStashFile, GitLastFetch, GitRangeCounts, GitReflogEntry, GitLogEntry, DockerOverview, DockerStat, DockerActionResult, DockerRepoLeftovers, DockerCapability, DockerDisk, DockerPeek, DockerEnvRow, BrowseReport, BrowsePage, FileFacts, FileGitFacts, TerminalCommands, ConflictBlock, ConflictFile, MergeSessionView, BlockChoice, MergeInfo, UpdateStatus, ReleaseNotes, PrListResponse, PrDetail, PrSummary, PrActionResult, PrLocalHead, GitCapability, DbNotice, HookSetupStatus, HookSetupResult, PrCheckJob, CheckFailures, CheckFailureSummary, FailingTests, PrCheckRollup, RemoteStatus, ServeResult, PairState, PairedDevice, DeviceScope, Budget, BudgetStatus, AgentProbe, EnginesReport, SetupState, SetupRepos, SetupScan, UsageHistory, ActionRecord, IssuesReport, IssuePrsReport, IssueDetail, IssueWork, IssueStartResult, IssueActionResult, StartMode, PortsReport, ResourceReport, OrphanReport, OrphanStopResult, DiskCleanReport, DiskSpace, DiskCleanRunResult, SpaceReport, FindReport, GrepReport, DiskPlaces, VolumeList, NetworkList, RemoteStep, AgentPane, PanesResponse, TasksListResponse, RemindersResponse, Reminder, TaskWriteResponse, TidyReport, Recipe, RecipesResponse, ReviewRecipe, ReviewRecipesResponse, BrowserUseStatus, ProviderUsage, GitLocksReport, ProcDetail, PrBranchSummary, ChangeRow, ChangeRowsResult, FileDiff, GitFileChange, RepoStats, Changelog, GitSubmodule, BlameLine, FileHistoryEntry, GitBisectStatus, AgentSessionRow, InboxItem, PluginsStatus, PublicPlugin, PluginUpdateReport, Catalogue, LaneRow, MarkKind, MarkOp, MarkRow, LogDigest, FsBody, FsAnswer, FsJob, FsTrashRow, FsProps, OpenWithList, FinderAction, FinderActionList, MediaFacts } from "../../../shared/types.ts";
import type { JiraUnits } from "../../../shared/jiraStatusUnits.ts";
import type { WorkSend } from "./jiraWorklog.ts";
import type { CardEdit, CardFact, ProvidersResponse, JiraBlockOutcome, JiraConnectResult, JiraHandoffRule, JiraMoves, JiraPerson, JiraSettings, JiraPair, JiraStep, JiraStepChoice, JiraStepKey, JiraStepPr, JiraSteps, JiraStepsRead, JiraStatus, JiraViews, JiraViewRead, JiraBoardAreas, JiraBoardContext, JiraViewChoice, JiraProjectChoice, ProviderStatus, ProviderTasksResponse, SavedView, SavedFolder, ClickUpBoards, ViewTasksResponse, TaskDetail, TaskReply, ProviderTask, ListStatus, ListField, ListPlace, ListMember, ClickUpPrefs, ClickUpSpace, CardPr, CardDev, CardWebLink, CardEvent, TrackerChoice } from "../../../shared/providers.ts";
import type { AccountRow, RepoAccounts } from "./accountsModel.ts";
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs } from "../../../shared/notifyPrefs.ts";
import type { CheckMetric } from "../../../shared/checkBaseline.ts";
import type { UiReply } from "../../../shared/uiActions.ts";
import type { GithubProblem } from "../../../shared/githubStatus.ts";
import type { Look } from "../../../shared/unstick.ts";
import type { NamedAgentRow } from "./workerTab.ts";
import type { ManifestProject, ManifestStartWrite, ManifestSummary, ManifestWrite } from "../../../shared/manifest.ts";

/** A partial update: any group may name just the keys it changes. */
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/** What every ClickUp write answers with: the card as it now stands, or why not. */
/* `conflict` and `unauthorised` are the two failures with a remedy the app can
   name — reload, reconnect — so both are fields. Everything else is prose,
   because this provider answers 401 for a card that does not exist and a code
   pretending to know which it was would be wrong on the common case. */
type ClickUpWrite = { ok: boolean; error?: string; conflict?: boolean; unauthorised?: boolean; task?: ProviderTask };
/** One link type a Jira site has: the phrase for each side ("blocks" / "is blocked by"). */
export interface PublishBody {
  plugin: string; repo: string; number: number; root: string; runId?: string;
  options: import("../../../shared/reviewPublish.ts").PublishOptions;
  /** The dialog's edited text; absent when the person did not touch it. */
  markdown?: string;
}
export interface PublishPreview {
  ok: boolean; error?: string; markdown?: string; chars?: number; openCount?: number; omitted?: number; stale?: boolean;
  existing?: { commentId: string; url: string } | null;
}

export type JiraLinkKind = { id: string; name: string; inward: string; outward: string };
/** One field of a Jira card's Details, as `/jira/edit` takes it (see server/src/jiraEdit.ts). */
export type JiraEditAsk = { field: string; value?: string | boolean | null; add?: string; remove?: string };
/** What a work-log write answers: the card again, and the remaining estimate either side of it. */
export type JiraWorkWrite = ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string; entry?: string; before?: string; after?: string; removed?: boolean };
/** The answer of a watch or a vote: the mark as it now is, and `denied` when the site refused this account itself. */
export type JiraFollowWrite = ClickUpWrite & { on?: boolean; denied?: boolean };
/** A Jira write's answer: ClickUp's shape, plus `partial` when only some of it landed (a warning, never plain success). */
type JiraWrite = ClickUpWrite & { partial?: string; /** What each block of a step did, in run order. */ blocks?: JiraBlockOutcome[] };

/** Local agent spend, attributed to the work objects it happened in — see
 *  server/src/spend.ts, which is where the rule and its limits are written.
 *  `namedUsd` is the part turns claimed for the branch themselves; `inferredUsd`
 *  the part attributed only by the directory it ran in, kept apart so a panel
 *  can say which half it is sure about. Declared here rather than in
 *  shared/types.ts for the same reason ClickUpWrite above is: it is the shape of
 *  one endpoint's answer and nothing else consumes it. */
export type BranchSpend = {
  branch: string; usd: number; namedUsd: number; inferredUsd: number;
  sessions: number; lastTs: number; dirs: string[];
};
export type RepoSpend = {
  ok: boolean; error?: string;
  since: number; seamDay: string | null; beforeSeamUsd: number;
  branches: BranchSpend[];
  worktrees: { dir: string; branch: string | null; usd: number; sessions: number; lastTs: number }[];
};

import { DEPS, type DepsResponse } from "../../../shared/deps.ts";
import type { MemoryReserveReport, MemoryReserveResult } from "../../../shared/memoryReserve.ts";
import * as demo from "./demo.ts";
import type { MergeLock, MergeLockState } from "../../../shared/mergeLock.ts";
export type MergeLockRow = { lock: MergeLock; state: MergeLockState };
export type MergeLockWrite = { ok: boolean; lock?: MergeLock | null; state?: MergeLockState | null; error?: string };
import { latchStage } from "./stageIntent.ts";
import type { KeyringState } from "./keyringRow.ts";

export const IS_DEMO = demo.IS_DEMO;

/** Set when the agentglass server itself served this page (single-port mode) —
 *  it plants the marker into index.html on the way out (server/src/webui.ts).
 *  Serve-time, not build-time, so the same bundle still resolves :4000 under
 *  vite dev/preview and the desktop shell's static server. */
const SERVED_BY_API: boolean =
  typeof window !== "undefined" &&
  (window as unknown as { __AGENTGLASS_SAME_ORIGIN__?: boolean }).__AGENTGLASS_SAME_ORIGIN__ === true;

/** The desktop shell's API origin. Needed because the packaged renderer is
 *  served from `agentglass://app`, whose hostname says nothing about where the
 *  sidecar listens — `http://${location.hostname}:4000` would resolve to the
 *  nonsense `http://app:4000`. */
const DESKTOP_API: string | undefined =
  typeof window !== "undefined"
    ? (window as unknown as { agentglass?: { apiOrigin?: string } }).agentglass?.apiOrigin
    : undefined;

/** Running inside the packaged desktop shell on the host machine — the only
 *  place from which it is safe to broadcast a theme out to the machine's tmux
 *  and nvim on boot. A phone or a paired browser reaches the same server but
 *  must never repaint the host's terminals just by loading; they have no
 *  `apiOrigin`, so this is false for them. */
export const IS_DESKTOP: boolean = !!DESKTOP_API;

export let SERVER: string =
  (import.meta.env.VITE_CW_SERVER as string | undefined)?.replace(/\/$/, "") ||
  DESKTOP_API?.replace(/\/$/, "") ||
  /*
   * Guarded because there is not always a window.
   *
   * This line is the reason no test can import a component: everything reaches
   * `api.ts`, and reading `location` at module scope throws under `bun test`,
   * which has no DOM. An audit proved what that cost — it made `PrView` return
   * null, so the entire Pull requests panel drew nothing, and the suite stayed
   * at 1802 pass because not one test executes the component.
   *
   * The fallback is a string no test will ever call, and in a browser nothing
   * changes: `typeof location` is never "undefined" there.
   */
  (typeof location === "undefined" ? "http://127.0.0.1:4000"
    : SERVED_BY_API ? location.origin : `http://${location.hostname}:4000`);

/**
 * Whether the line above *guessed* the origin rather than being told it.
 *
 * The three configured paths are known-good: `VITE_CW_SERVER` was typed by
 * someone, the desktop shell probes and hands over the origin it verified, and
 * a page the server itself served is the server by definition. Only the last
 * fallback is a guess, and it is the one worth checking.
 */
export const SERVER_GUESSED: boolean =
  !(import.meta.env.VITE_CW_SERVER as string | undefined) && !DESKTOP_API && !SERVED_BY_API;

/**
 * The desktop shell's own report that there is no sidecar, and why.
 *
 * This exists because `SERVER_GUESSED` above is FALSE in the packaged app —
 * `DESKTOP_API` is always set there — and ServerBanner returns early on that,
 * so the "No server" banner was unreachable from inside the desktop. Its own
 * comment said the shell "has probed the port since #126", which is true and is
 * not the same claim: the shell probes to PICK a port and then spawns into it.
 * If that spawn never answers, the origin is configured, looks verified, and is
 * empty. Nothing else on screen disagreed except a CLOSED pill in the header.
 *
 * So the shell says so out loud (electron/main.js, `reportSidecar`) and this is
 * where the page hears it. `reason` is what happened, the other three are what
 * to put in front of a person.
 */
export type SidecarFailure = {
  reason: "missing" | "spawn" | "exited" | "timeout";
  what: string;
  where?: string;
  fix: string;
  /** The tail of the server's own stderr. Often the only text that names the
   *  real cause — a bind error names the port. May be empty. */
  detail?: string;
  port?: number;
};

type ShellBridge = {
  sidecarFailure?: SidecarFailure | null;
  onServerFailed?: (fn: (f: SidecarFailure | null) => void) => () => void;
  /** The shell's verdict at call time; older shells do not have it. */
  sidecarFailureNow?: () => SidecarFailure | null;
  /** Whether the shell has CONFIRMED a server, as opposed to not having seen
   *  one fail. Asked at call time; see whenServerUp. */
  sidecarUp?: () => boolean;
  /** The adopted server whose desk another process holds, if any. */
  deskTaken?: () => { port: number } | null;
  onDeskTaken?: (fn: (d: { port: number } | null) => void) => () => void;
  retryDesk?: () => void;
  flushStorage?: () => void;
};

const SHELL: ShellBridge | undefined =
  typeof window !== "undefined" ? (window as unknown as { agentglass?: ShellBridge }).agentglass : undefined;

/** The desk notice: which adopted server another process holds the desk of.
 *  Asked once after subscribing, like onSidecarFailure, so a push that landed
 *  between load and mount is not lost. A no-op outside the desktop. */
export function onDeskTaken(fn: (d: { port: number } | null) => void): () => void {
  if (!SHELL?.onDeskTaken) return () => {};
  const off = SHELL.onDeskTaken(fn);
  fn(SHELL.deskTaken?.() ?? null);
  return off;
}

export function retryDesk(): void {
  SHELL?.retryDesk?.();
}

/** Ask the desktop shell to put localStorage on disk now. A no-op outside it. */
export function flushStorage(): void {
  SHELL?.flushStorage?.();
}

/** What the shell knew when this page loaded. Null in a browser tab, which has
 *  no shell to ask and keeps the origin-probe path below instead. */
export function sidecarFailure(): SidecarFailure | null {
  return SHELL?.sidecarFailure ?? null;
}

/** Everything the shell learns after that, failures and recoveries alike. A
 *  no-op unsubscribe outside the desktop, so the caller needs no branch.
 *
 *  Plus the failure it missed. What the preload read at load can be older than
 *  the subscription: a server that exits on its first line fails after that
 *  read and before the banner has mounted, and the push went to nobody — the
 *  window then waited for ever on panels with no banner above them. Asked once,
 *  after subscribing, so nothing can fall between the two. */
export function onSidecarFailure(fn: (f: SidecarFailure | null) => void): () => void {
  if (!SHELL?.onServerFailed) return () => {};
  const off = SHELL.onServerFailed(fn);
  const ask = SHELL.sidecarFailureNow;
  if (ask) {
    /* A recovery missed the same way leaves a stale banner up, so any change
       from what the page read at load is handed over, null included. After
       this returns, so a caller that unsubscribes from inside `fn` has its
       handle by then. */
    const loaded = JSON.stringify(SHELL.sidecarFailure ?? null);
    queueMicrotask(() => {
      const now = ask() ?? null;
      if (JSON.stringify(now) !== loaded) fn(now);
    });
  }
  return off;
}

/** What is answering at `SERVER`. `foreign` is the interesting one: something
 *  is there, it is not us, and every panel is about to ask it for data. */
export type ServerIdentity = "ours" | "foreign" | "down";

/**
 * Ask the origin who it is.
 *
 * A 200 is not proof of identity, and treating it as proof is a bug with teeth:
 * `:4000` is a common default (Phoenix ships on it, and any number of local
 * observability servers pick it), so a machine with one of those running hands
 * the dashboard a stranger. Every request then gets a 404 or a shape we do not
 * understand, and the cockpit renders exactly as it would with no agents at
 * all. The conclusion a reasonable person draws is "this project is broken".
 *
 * The desktop shell has checked this since #126 — it walks eight ports and
 * reads the body of `/health` rather than its status. This is the same check on
 * the side that never had it: run from source, which is contributors.
 *
 * The `ok`/`clients` shape is accepted alongside the name so that a server
 * built before `service` existed still identifies as ours rather than as an
 * impostor.
 */
export async function probeServer(timeoutMs = 2500): Promise<ServerIdentity> {
  const ctl = new AbortController();
  const bail = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${SERVER}/health`, { headers: authHeaders(), signal: ctl.signal });
    // A server that needs a token is still ours, and the header we just sent
    // may simply be missing — that is the auth banner's problem, not this one.
    if (r.status === 401 || r.status === 403) return "ours";
    if (!r.ok) return "foreign";
    // A body we cannot read is still a body: something is listening and it is
    // not us. Letting the parse failure fall through to the catch below would
    // report "nothing is there" about a server that just answered, which is the
    // exact confusion this function exists to end — a Phoenix app on :4000
    // serves HTML from every path, including this one.
    let j: { service?: unknown; ok?: unknown; clients?: unknown };
    try { j = await r.json(); } catch { return "foreign"; }
    return j.service === "agentglass" || (j.ok === true && typeof j.clients === "number") ? "ours" : "foreign";
  } catch (e) {
    // Refused, DNS, CORS, or the abort above: nothing usable is there. Told
    // apart from `foreign` deliberately — "start the server" and "something
    // else owns this port" are different problems with different fixes, and
    // today they look identical.
    return (e as Error)?.name === "AbortError" ? "foreign" : "down";
  } finally {
    clearTimeout(bail);
  }
}

/**
 * Whether this server runs with no token at all.
 *
 * A tokenless server identifies nobody, so a rule about who may act is not
 * enforced on it — the same fact auth.ts prints at start, said where a person
 * reads a setting that would otherwise promise more than the server can keep.
 */
export async function serverIsTokenless(): Promise<boolean> {
  if (IS_DEMO) return false;
  try {
    const r = await fetch(`${SERVER}/health`, { headers: authHeaders() });
    if (!r.ok) return false;
    const j = await r.json() as { tokenless?: unknown };
    return j.tokenless === true;
  } catch { return false; }
}

/** Auth token for a server that requires one (exposed / multi-user box). Read
 *  once from `?token=` — then stripped from the URL bar so it isn't shoulder-
 *  surfed or copied around — or from a prior localStorage save. Empty on the
 *  usual local box, where every call below is a no-op passthrough. */
let TOKEN: string = (() => {
  try {
    const u = new URL(location.href);
    const fromUrl = u.searchParams.get("token");
    if (fromUrl) {
      try { localStorage.setItem("agentglass_token", fromUrl); } catch { /* private mode */ }
      u.searchParams.delete("token");
      history.replaceState(null, "", u.pathname + u.search + u.hash);
      return fromUrl;
    }
    const saved = localStorage.getItem("agentglass_token");
    if (saved) return saved;
  } catch { /* no URL, no storage — fall through to the shell */ }
  // Inside the desktop app, the shell knows the token because it is the thing
  // that minted it (turning on remote access). Nobody should have to paste a
  // secret into an app running on the same machine that generated it.
  try {
    return (window as unknown as { agentglass?: { apiToken?: string | null } }).agentglass?.apiToken || "";
  } catch {
    return "";
  }
})();

/** The desktop app's own key, carried on the requests only a person may
 *  make — letting a held call go, accepting a device, registering the browser
 *  window, changing the orchestration policy — where the app started the server. Empty anywhere but the desktop app. See server/src/desk.ts. */
let DESK_KEY: string = (() => {
  try {
    return (window as unknown as { agentglass?: { deskKey?: string | null } }).agentglass?.deskKey || "";
  } catch {
    return "";
  }
})();
const deskHeader = (): Record<string, string> => (DESK_KEY ? { "x-agentglass-desk": DESK_KEY } : {});

/** Attach the bearer token to fetch headers when one is configured. */
export const authHeaders = (h: Record<string, string> = {}): Record<string, string> =>
  TOKEN ? { ...h, authorization: `Bearer ${TOKEN}` } : h;

/** Append ?token= to URLs a browser can't put a header on: WS upgrades and the
 *  download navigations (export links). */
export const withToken = (url: string): string =>
  TOKEN ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN) : url;

/** Whether this client has a shared-secret token configured. */
export const hasToken = (): boolean => !!TOKEN;

/*
 * There was an `authToken()` here, handing the raw credential out for the one
 * caller that could not use `authHeaders`: the service worker, which answered a
 * gate from a notification with the app closed and therefore needed its own
 * copy in IndexedDB. The worker is gone with Web Push, and so is the only
 * reason this module ever exported the secret rather than a header carrying it.
 */

/** Tell an auth failure apart from a plain outage. A browser WebSocket can't
 *  read the 401 that rejects its upgrade, so a socket that closes before it ever
 *  opens looks identical to the server being down. Probing an authenticated HTTP
 *  endpoint (which *can* read the status) disambiguates: 401 → the token is
 *  wrong/rotated/missing; any other answer → the server is up; a thrown fetch →
 *  it's unreachable. */
export async function probeAuth(): Promise<"ok" | "unauthorized" | "offline"> {
  try {
    // Gated like every other boot read: a direct fetch here skipped whenServerUp
    // and produced one refused request per launch, twice in the measured run.
    await whenServerUp();
    const r = await fetch(SERVER + "/events/filter-options", { headers: authHeaders() });
    return r.status === 401 ? "unauthorized" : "ok";
  } catch {
    return "offline";
  }
}

/**
 * Ask for a token, persist it, and reload so every fetch/WS picks it up. The
 * recovery path when a server starts requiring a token, or rotates it, after
 * this tab was loaded.
 *
 * THE ONE NATIVE DIALOG THIS APP KEEPS, and `no-native-dialogs.test.ts` names
 * it rather than letting it pass unremarked.
 *
 * Every other confirm and prompt is a React dialog (`useDialogs`), which is
 * better in every way except one: it needs React to be mounted and the app to
 * be talking to the server. This function is what runs when neither is true —
 * a token appeared or changed under a tab that is already open, so every fetch
 * is refused and the tree cannot render itself out of it. A dialog rendered by
 * the app that cannot reach the app is not a dialog.
 *
 * The replacement is not a nicer prompt; it is a login surface that works with
 * no session, which is a piece of work rather than a migration. Until then this
 * is deliberate, and the lint's exception says so out loud.
 */
export function reauthPrompt(): void {
  if (typeof window === "undefined") return;
  // eslint-disable-next-line no-alert -- see the note above; the lint has a named exception too
  const t = window.prompt("This server needs an access token.\nPaste it to reconnect:");
  if (t && t.trim()) {
    try { localStorage.setItem("agentglass_token", t.trim()); } catch { /* private mode */ }
    location.reload();
  }
}

export let WS_URL = withToken(SERVER.replace(/^http/, "ws") + "/stream");

/**
 * Point this client at a (possibly new) server, without reloading the page.
 *
 * Turning remote access on or off, and revoking a link, all restart the sidecar
 * with a different environment: it may come back on another port, and it comes
 * back demanding a token the page did not have when it loaded. The obvious way
 * to deal with that is to reload the window, which is what this replaced — and
 * reloading the whole cockpit because a setting changed is a jarring answer to
 * a small question. Terminals, drafts and scroll positions are not worth a
 * rotated secret.
 *
 * `SERVER`, `TOKEN` and `WS_URL` are live bindings for exactly this reason:
 * every consumer reads them at call time, so the next fetch and the next socket
 * connect go to the right place with the right credential.
 */
export function adoptServer(next: { origin?: string | null; token?: string | null; deskKey?: string | null }): void {
  if (next.origin) SERVER = next.origin.replace(/\/$/, "");
  // A new sidecar has a new desk key, and one the app adopted has the key the
  // app claimed for it, or none while that claim is not held.
  if (next.deskKey !== undefined) DESK_KEY = next.deskKey ?? "";
  if (next.token !== undefined) {
    TOKEN = next.token ?? "";
    // Keep storage in step, so a genuine reload later does not fall back to a
    // secret that has been revoked.
    try {
      if (TOKEN) localStorage.setItem("agentglass_token", TOKEN);
      else localStorage.removeItem("agentglass_token");
    } catch { /* private mode */ }
  }
  WS_URL = withToken(SERVER.replace(/^http/, "ws") + "/stream");
}

/** The private socket every live plugin canvas shares (server/src/plugin-canvas.ts).
 *  Read at call time, like `WS_URL`, so a re-adopted server is the next one dialled. */
export const canvasWsUrl = (): string => withToken(SERVER.replace(/^http/, "ws") + "/plugins/panels/live");

/** WebSocket URL for a real PTY shell in `root` (the in-browser terminal). */
export const ptyWsUrl = (root: string, cols: number, rows: number, view?: string, edit = false, agent?: string,
  /**
   * A shell in `root`, and not the tmux session the desk was last in.
   *
   * The server resumes that session for a plain shell, which is what the
   * terminal view wants and what the phone wants. A console docked inside
   * another view does not: it becomes a second client on the session, showing
   * whichever tab the terminal is on and typing into whatever pane that tab has
   * — an agent's, in the case that was reported.
   */
  fresh = false,
  /**
   * This socket is the docked console.
   *
   * The server gives it the engine whatever the terminal view is set to, in the
   * session's `console` window. Passed rather than inferred from `fresh`: they are
   * different questions — `fresh` says "not the session the desk resumed", and
   * this says "this is the app's shell, and it must outlive the window".
   */
  isConsole = false,
  /** Which line to open the file at — the change you were looking at, not the
   *  top of a nine-hundred-line file. */
  line = 0,
  /**
   * This socket is a tab of the floating bench, and which one.
   *
   * A number, not a name: the server builds the bench window from it, so a tab
   * can be reattached tomorrow and no client can ever point at a window that
   * is not its own. 0 means "not the bench" — see engineBenchArgv.
   */
  bench = 0,
  /** This bench tab is the checkout's note, in Neovim. No path: the server
   *  derives the note's file itself. */
  note = false) =>
  ptyTarget(`root=${encodeURIComponent(root)}&cols=${cols}&rows=${rows}`
    // A single-use ticket for an agent to start in this pane — never the prompt
    // itself, which is kilobytes and has no business in a URL. See
    // api.termAgentTicket and the server's agentticket.ts.
    + (agent ? `&agent=${encodeURIComponent(agent)}` : "")
    // A file to open instead of a shell. A path — the server decides what runs
    // with it, and refuses one outside the open project.
    + (view ? `&view=${encodeURIComponent(view)}` : "")
    // Editable, rather than the read-only default. Asked for explicitly because
    // the two intents are different: a pull request is somebody else's code in
    // a temp copy, a file tree is your checkout. The server refuses this for a
    // temp copy however loudly the client asks.
    + (view && edit ? "&edit=1" : "")
    // A tab of the bench, which is a session of its own on the engine.
    + (bench ? `&bench=${Math.floor(bench)}` : "")
    + (bench && note ? "&note=1" : "")
    + (view && line > 1 ? `&line=${Math.floor(line)}` : "")
    + (fresh ? "&fresh=1" : "")
    + (isConsole ? "&console=1" : ""));

/*
 * The terminal relay's door. When the server runs its terminal bytes in a
 * process of their own (server/src/relay/), the window connects there with a
 * one-use ticket instead of through the main server, whose single event loop a
 * disk or CPU stall freezes for seconds. Tickets are minted ahead of time,
 * a few at a time, so `ptyWsUrl` stays synchronous for its four callers. An
 * empty or stale pool means the old door, which always works: that is also the
 * whole fallback when the relay is down, restarting, or off.
 */
type RelayTicket = { id: string; port: number; gen: number; at: number };
let relayPool: RelayTicket[] = [];
let relayFilling = false;
const RELAY_TICKET_FRESH_MS = 35_000; // the server keeps one for 45 s

let relayOffUntil = 0;
let relayKnown: Promise<boolean | null> | null = null;
/** Only a window on this machine's own loopback: through a tunnel or a LAN
 *  address the relay's 127.0.0.1 port is somebody else's. */
const loopbackServer = (): boolean => { try { return /^(127\.0\.0\.1|localhost)$/.test(new URL(SERVER).hostname); } catch { return false; } };

function refillRelayTickets(): void {
  if (relayFilling || relayPool.length >= 2 || typeof fetch !== "function" || Date.now() < relayOffUntil || !loopbackServer()) return;
  relayFilling = true;
  // Ask whether the server runs a relay before ever POSTing for a ticket: off
  // means one cheap GET per page load and nothing else, ever.
  relayFill = (relayKnown ?? (relayKnown = fetch(`${SERVER}/health`).then((r) => r.json()).then((h) => !!h?.relayEnabled, () => null)))
    .then((on) => { if (on === false) { relayOffUntil = Infinity; return null; } if (on === null) { relayKnown = null; return null; } return post<{ relay?: boolean; port?: number; gen?: number; tickets?: string[] }>("/terminal/relay-ticket?n=4", {}); })
    .then((r) => {
      if (!r) return;
      if (!r?.relay || !r.port || !r.tickets) { relayPool = []; relayOffUntil = Date.now() + 30_000; return; }
      // A new generation is a restarted relay: whatever was pooled is dead.
      if (relayPool.some((t) => t.gen !== r.gen)) relayPool = [];
      const at = Date.now();
      relayPool.push(...r.tickets.map((id) => ({ id, port: r.port!, gen: r.gen ?? 0, at })));
    })
    .catch(() => { /* old door */ })
    .finally(() => { relayFilling = false; });
}

/** The refill in flight, so a first connection can wait for it. */
let relayFill: Promise<void> | null = null;
/** The longest a terminal waits for its first ticket before taking the old door. */
export const RELAY_FIRST_WAIT_MS = 600;

/**
 * Something to wait for before opening a terminal socket, or null when there
 * is nothing to wait for.
 *
 * Tickets are fetched ahead so `ptyWsUrl` can stay synchronous, but the first
 * terminal of a page connects before the first fetch has come back. Measured
 * on the installed app with the relay on: the window's main terminal went
 * through the old door every time (one bridge under the server, none under
 * the relay), so the terminal that matters most never got what the relay is
 * for. A terminal now waits for that first answer, and no longer than
 * RELAY_FIRST_WAIT_MS: with the relay off, down or slow it opens on the old
 * door as before.
 */
export function relayReady(now = Date.now()): Promise<void> | null {
  if (relayPool.some((t) => now - t.at < RELAY_TICKET_FRESH_MS)) return null;
  if (typeof fetch !== "function" || now < relayOffUntil || !loopbackServer()) return null;
  /* After the server is up, never before. On a cold start the page loads while
     the server is still booting: the health read behind the refill was refused,
     which reads as "no relay", and the terminal took the old door for the rest
     of its life. Measured on the installed app after the first version of this
     wait: still one bridge under the server and none under the relay. The
     socket could not have connected before the server either, so waiting for
     it costs the terminal nothing; the cap starts once it is up. */
  return whenServerUp().then(() => {
    refillRelayTickets();
    const fill = relayFill;
    if (!relayFilling || !fill) return;
    return Promise.race([fill, new Promise<void>((r) => setTimeout(r, RELAY_FIRST_WAIT_MS))]);
  });
}

/** How long the old door is used after the relay turned a terminal away. */
export const RELAY_REFUSED_OFF_MS = 60_000;

/**
 * A terminal socket closed: was that the relay turning it away?
 *
 * A browser cannot read why a WebSocket upgrade failed, and the terminal's
 * retry simply asked for the next ticket. So when the relay refused the
 * window (its origin list was wrong), every retry went to the same door and
 * the terminal stayed on "disconnected · reconnecting" for as long as the
 * relay was on: about two minutes on the installed app, until it was switched
 * off by hand. A relay socket that closes before its shell was ever ready now
 * sends the retries to the old door for RELAY_REFUSED_OFF_MS. A terminal that
 * was live and dropped is a restart, not a refusal, and keeps the relay.
 */
/** True for a socket that went through the relay, false for the old door (`/terminal/pty` on the server). */
export const onRelay = (url: string): boolean => /^ws:\/\/127\.0\.0\.1:\d+\/pty\?/.test(url);

/**
 * Whether a relay ticket is in hand, asking for one and waiting up to `ms`.
 *
 * For a terminal that is already live on the old door and may move: the first
 * wait (relayReady) is bounded so a terminal never sits blank, and on a cold
 * start it lost the race twice in a row. Measured on the installed app after
 * both fixes: the relay was up 337 ms after the server, and the one terminal of
 * the window was still on the old door, because it had connected first. A
 * terminal that is already drawing can wait as long as it likes.
 */
export async function relayTicketSoon(ms = 5_000): Promise<boolean> {
  const fresh = () => Date.now() >= relayOffUntil && relayPool.some((t) => Date.now() - t.at < RELAY_TICKET_FRESH_MS);
  if (fresh()) return true;
  if (typeof fetch !== "function" || Date.now() < relayOffUntil || !loopbackServer()) return false;
  refillRelayTickets();
  const fill = relayFill;
  if (relayFilling && fill) await Promise.race([fill, new Promise<void>((r) => setTimeout(r, ms))]);
  return fresh();
}

export function relayTurnedAway(url: string, wasLive: boolean, now = Date.now()): boolean {
  if (wasLive || !onRelay(url)) return false;
  relayPool = [];
  relayOffUntil = Math.max(relayOffUntil, now + RELAY_REFUSED_OFF_MS);
  return true;
}

function ptyTarget(query: string): string {
  const now = Date.now();
  relayPool = relayPool.filter((t) => now - t.at < RELAY_TICKET_FRESH_MS);
  const t = relayPool.shift();
  refillRelayTickets();
  if (t && now >= relayOffUntil) return `ws://127.0.0.1:${t.port}/pty?t=${t.id}&${query}`;
  return withToken(`${SERVER.replace(/^http/, "ws")}/terminal/pty?${query}`);
}

/*
 * The gap between the window appearing and the sidecar listening.
 *
 * `electron/main.js` deliberately does not wait for the server before opening
 * the window — waiting cost 376ms of a 588ms startup warm and up to twelve
 * seconds cold, and a launch that shows nothing reads as an app that failed.
 * The comment there justifies it on one claim: "every panel's fetch has a retry
 * or an honest loading state". This is the half of that claim that was missing.
 *
 * Measured from source on 2026-08-26: the sidecar listens 559ms after spawn and
 * answers /health at 635ms. Every request the renderer fires before then is
 * refused, and a count of the call sites showed 16 of them turn "I could not
 * ask" into "the answer is nothing" — `setRepos([])`, `setAgents([])`,
 * `setEditor({ hasNvim: false })` — which is indistinguishable from a real
 * empty answer and never re-runs. Reported as "the browser often does not
 * start"; one launch's console carried 20 of these.
 *
 * So the gap is closed once, here, rather than in sixteen `.catch`es.
 *
 * A REFUSED CONNECTION is worth asking again; AN ANSWER IS NOT. `fetch` only
 * throws when the request never reached a server, so that is the whole test —
 * a 500 or a 404 arrives as a resolved Response and falls through untouched,
 * because asking a struggling server twice is how a bad minute becomes a bad
 * ten. GET only, and that is not a limitation: it is the verb whose repetition
 * cannot mean anything, and the startup burst is all GETs.
 */
const COLD_START_WAITS = [110, 190, 300, 480] as const;

/*
 * And nothing is asked at all until something is listening.
 *
 * The retry below makes the app RECOVER. Measured in the real app over CDP, it
 * does not make the console quiet — Chromium logs every refused request whether
 * or not the caller asks again, so retrying turned 19 console errors into 31.
 * Recovering and being quiet are different problems and this is the second one.
 *
 * The shell already knows the answer. `ensureServer` polls until /health says
 * "ours" and then calls `reportSidecar(null)`, which arrives here through
 * `onSidecarFailure`. What it cannot do is say "already up" to a page that
 * loaded late — a `null` reads the same whether the sidecar is running or has
 * simply not been decided yet — so one probe answers that, and the wait only
 * happens when the probe says nothing is there.
 *
 * Cost on a cold start: ONE refused request instead of one per caller.
 * Cost on a warm start: one /health that was going to be asked anyway.
 *
 * Desktop shell only, and deliberately: a phone or a browser tab has nothing
 * to subscribe to, so gating them would be a wait with no end in sight. There
 * the retry is the whole net, which is what it was built to be.
 */
let serverUp: Promise<void> | null = null;
export function whenServerUp(): Promise<void> {
  if (!SHELL?.onServerFailed) return Promise.resolve();
  if (serverUp) return serverUp;
  serverUp = (async () => {
    /*
     * ASKED OF THE SHELL, NOT OF THE NETWORK.
     *
     * This used to spend one probeServer() to find out, and in the cold case
     * that probe is a refused request — which Chromium logs as a console error
     * whatever the caller does with it. The shell has known the answer all
     * along (ensureServer polls until /health says "ours"); it just had no way
     * to say "already up" as opposed to "nothing has failed yet". Now it does,
     * and the probe is gone: zero requests to learn something the process next
     * door already knew.
     */
    if (SHELL.sidecarUp?.() === true) return;
    /*
     * A verdict that has ALREADY been reached, before waiting for one to arrive.
     *
     * `onSidecarFailure` only carries what happens after this page loaded. A
     * window that opens once the shell has given up — a reload, a second window
     * — has missed the report, and waiting for it means sitting out the whole
     * six seconds before making the request that shows the banner its error.
     * The shell keeps the last one for exactly this, read synchronously, which
     * is why `sidecarFailure()` exists at all.
     */
    if (SHELL.sidecarFailure) return;
    await new Promise<void>((resolve) => {
      /*
       * `off` is declared before `done` reads it, and that is not style.
       * hook-tdz.test.ts caught the other order: `done` closed over an `off`
       * created ten lines below it, so a subscription that called back
       * synchronously would have hit the temporal dead zone and thrown inside
       * the gate — rejecting the promise every request awaits. That is the
       * shape of the bug that opened this app onto a black screen once already.
       */
      let off: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => { clearTimeout(timer); off?.(); resolve(); };
      // A timeout is not a verdict. Releasing on one sent every boot request,
      // token included, to whatever held the port while the app's own server
      // hung — a server nobody had proved. So the timer only re-asks whether
      // the shell has confirmed ours (a missed report), and otherwise the gate
      // waits for the verdict. That is still bounded: the shell's start poll
      // gives up at twelve seconds and reports a failure, after taking the
      // token back (reportSidecar in electron/main.js). A shell too old to
      // answer sidecarUp keeps the plain timeout.
      const check = () => {
        if (!SHELL.sidecarUp || SHELL.sidecarUp()) done();
        else timer = setTimeout(check, 1000);
      };
      timer = setTimeout(check, 6000);
      // ANY verdict releases the gate, not only the good one. The shell reports
      // a failure down this same channel, and holding the requests back after
      // it has said "there is no server" would spend the probe's 1.5s, then six
      // seconds of waiting, then the retry chain — nearly nine seconds of a
      // screen doing nothing — to arrive at the error the banner already knew
      // about. A dead sidecar has to fail fast, not politely.
      off = onSidecarFailure(() => done());
    });
  })();
  return serverUp;
}

/** A read whose refusal is a sentence, not a status. The Manifest view shows
 *  what the server answered ("that project is not open"), so the body has to
 *  survive a non-2xx answer. */
export interface ManifestRead<T> {
  ok: boolean;
  status: number;
  answer: T | null;
  error: string;
}

async function manifestGet<T>(path: string): Promise<ManifestRead<T>> {
  await whenServerUp();
  let body: unknown = null;
  try {
    const r = await fetch(SERVER + path, { headers: authHeaders(deskGated(path) ? deskHeader() : {}) });
    try { body = await r.json(); } catch { /* an answer that is not JSON says nothing */ }
    const error = typeof (body as { error?: unknown } | null)?.error === "string" ? String((body as { error: string }).error) : "";
    return { ok: r.ok, status: r.status, answer: r.ok ? (body as T) : null, error };
  } catch {
    return { ok: false, status: 0, answer: null, error: "" };
  }
}

/** A caller that can change its mind. Only the ones that ask for it get one —
 *  a request nobody is waiting on any more is the exception, not the rule. */
async function get<T>(path: string, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<T> {
  await whenServerUp();
  let last: unknown;
  for (let i = 0; i <= COLD_START_WAITS.length; i++) {
    // Between the gate and the first attempt, and again between retries, is
    // exactly where a caller gives up — so it is checked here rather than only
    // being handed to fetch.
    if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError");
    try {
      const r = await fetch(SERVER + path, { headers: authHeaders(headers), ...(signal ? { signal } : {}) });
      if (!r.ok) throw new Error(`${path} → ${r.status}`);
      return r.json() as Promise<T>;
    } catch (e) {
      // Only the network-level throw. An HTTP error was built above, and it is
      // an answer, so it leaves immediately. An abort is neither: it is a
      // `DOMException`, not a `TypeError`, so it already leaves here — and it
      // must, or a cancelled request would be retried four more times.
      if (!(e instanceof TypeError)) throw e;
      last = e;
      const wait = COLD_START_WAITS[i];
      if (wait === undefined) break;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  // Bounded on purpose: a sidecar that is never coming has to surface as a
  // rejection the banner can show, not as a promise nobody settles.
  throw last;
}

/** How long callers of `gitRepos` share one answer (remoteStore key `git:repos`):
 *  unchanged from `sharedRead`'s own window, shorter than the server's own 15s
 *  cache behind it. A git write or the server's "git changed" frame drops it
 *  before that, but neither covers a git command run outside agentglass, so
 *  this stays short rather than matching the side pane's own 60s target. */
const REPOS_SHARE_MS = 2_000;

/** A Jira write names its repo in the query, where the server's one account edge reads it. */
const withRepo = (path: string, repo?: string): string => repo ? `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ repo })}` : path;
const repoQuery = (repo?: string): string => (repo ? `?${new URLSearchParams({ repo })}` : "");
/** One live guide grant, as `/browser/guide-grants` lists it. */
export interface GuideGrantRow { id: string; agent: string; site: string; since: string; until: string }
export type GuideGrantsReply = { ok: boolean; grants?: GuideGrantRow[]; error?: string };

async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  // Gated like GET, and only gated: waiting for a listener changes nothing
  // about what a POST means, where asking twice would. Measured in the real
  // app, the two that still shouted after GET was gated were both POSTs —
  // `/theme/sync` on boot and `/browser/ready`, which is the panel the maintainer
  // reported as not starting.
  await whenServerUp();
  // A git write changes what /git/repos says (dirty count, branch): drop the
  // shared copy before AND after, so nothing asks for a stale one meanwhile.
  const git = path.startsWith("/git/");
  if (git) forgetShared("git:repos");
  try {
    const r = await fetch(SERVER + path, { method: "POST", headers: authHeaders({ "content-type": "application/json", ...(deskGated(path) ? deskHeader() : {}), ...headers }), body: JSON.stringify(body) });
    const out = await (r.json() as Promise<T>);
    /* 202 is the settings door taking this save for an agent's (no desk key on
       this window): nothing changed, so it must not read as saved. */
    if (r.status === 202) return { ...(out as object), ok: false, error: "not saved: this window is not the desktop app, so the change waits as a request for the app's Approve" } as T;
    return out;
  } finally {
    if (git) forgetShared("git:repos");
  }
}

/** PUT with a JSON body, gated like POST. The settings routes of Polaris are the one caller. */
async function put<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  await whenServerUp();
  const r = await fetch(SERVER + path, { method: "PUT", headers: authHeaders({ "content-type": "application/json", ...(deskGated(path) ? deskHeader() : {}), ...headers }), body: JSON.stringify(body) });
  const out = await (r.json() as Promise<T>);
  // 202 is the settings door taking this for an agent's: nothing changed.
  if (r.status === 202) return { ...(out as object), ok: false, error: "not saved: this window is not the desktop app" } as T;
  return out;
}

/** DELETE with no body, gated like PUT. The flow is its one caller. */
async function del<T>(path: string, headers: Record<string, string> = {}): Promise<T> {
  await whenServerUp();
  const r = await fetch(SERVER + path, { method: "DELETE", headers: authHeaders({ ...(deskGated(path) ? deskHeader() : {}), ...headers }) });
  return (await r.json()) as T;
}

/** The viewer's IANA zone, or null if the runtime cannot say. Memoized: this
 *  is asked on every stats poll and resolvedOptions() is not free. */
let tzMemo: string | null | undefined;
function viewerTz(): string | null {
  if (tzMemo === undefined) {
    try { tzMemo = Intl.DateTimeFormat().resolvedOptions().timeZone || null; }
    catch { tzMemo = null; }
  }
  return tzMemo;
}

import type { UsageAccount } from "../../../shared/usageAccounts.ts";
export type OwnAccountsRead = { ok: boolean; accounts: UsageAccount[]; sources: Record<string, { id: string; label: string }[] | undefined> };
export type OwnAccountsWrite = { ok: boolean; accounts?: UsageAccount[]; error?: string };
const D = <T,>(v: T) => Promise.resolve(v); // demo helper
const demoPrAction = (): PrActionResult => ({ ok: false, error: "the demo is read-only" });

/** One rule's switch as the evaluator stored it (GET /orchestration/state). */
export interface PolicyRuleState {
  scope: string; ruleId: string; name: string; active: boolean; since: number;
  reading: string; readingAt: number;
  /** "holding: the last usage reading is 47 min old", or empty. */
  holding: string;
}

/** What `/seat` answers: the chair for one project, and what is in it. */
export interface SeatAnswer {
  ok: boolean;
  error?: string;
  root: string;
  live: boolean;
  /** The row: settings and the last line, whether or not anybody is seated. */
  seat: {
    root: string; name: string; model: string; powers: "speak" | "nudge" | "assign";
    startedAt: number; endedAt: number | null; lastLine: string; lastTurnAt: number;
    /** Set when the seat is a session that was already running and adopted the
     *  chair. It holds the machine's credential, so its powers are what it says
     *  it does rather than what the server will refuse. */
    adoptedSession: string; adoptedPane: string;
  } | null;
  /** The agent in the chair right now, when there is one. */
  agent: { name: string; cwd: string; paneId: string; startedAt: number } | null;
  /** Where the project's rules live, and what they say. */
  doctrine: string;
  doctrineText: string;
  /** The project's queue: what it has been asked to see done, and who has it. */
  tasks: SeatTask[];
  /** The other direction: what the SEAT has asked the person for. */
  needs: SeatNeed[];
  /** What this build offers, and what it would seat with if nobody chose.
   *  From the server so the picker and the seating cannot disagree. */
  models: { id: string; label: string }[];
  defaultModel: string;
  /** The agents in THIS project, each with the last hour of what it did. */
  field: SeatFieldRow[];
  /** What it said, newest first, and when it was last woken. */
  lines: { line: string; at: number }[];
  /** What the Agents screen folds into one line: reports past their week and
   *  the rounds that only said "nothing changed". Counts, not the rows. */
  quiet?: { oldReports: number; routine: number };
  wokenAt: number | null;
  floorHours: number;
  /** The seat's own pane, as text, when somebody is in it. */
  screen: string;
  /** The tray: what the agents sent, newest first, and how many the seat has
   *  not drained yet. Read-only here — see the note in seatStatus. */
  reports: SeatReportRow[];
  unread: number;
}

/** One report an agent sent, in the four fields the brief asks for. `raw` is
 *  what it actually wrote, kept because a parse is a reading and the words are
 *  the record. */
export interface SeatReportRow {
  id: number; agent: string; session: string;
  state: string; blocked: string; need: string; cost: string;
  raw: string; at: number; readAt: number | null;
}

/** One agent on the seat's field. `pulse` is twelve five-minute counts of tool
 *  calls, oldest first: what "quiet for an hour" looks like when it is drawn
 *  instead of said. */
export interface SeatFieldRow {
  name: string;
  session?: string;
  paneId?: string;
  state: "working" | "waiting" | "idle";
  needsYou?: { kind: string; why: string; since: number };
  doing?: string;
  saidAt?: number;
  pulse: number[];
  /** No pane this machine can see and quiet for hours: a name, not somebody to
   *  talk to. Folded away rather than drawn beside the ones you can reach. */
  gone?: boolean;
}

/** One line of the seat's queue. `takenBy` is a named agent, never a pane —
 *  tmux recycles pane ids and a row that outlived one would point at somebody
 *  else's work. */
/**
 * What the seat has asked the person for.
 *
 * A report is a worker saying what it needs; this is the seat saying what it
 * needs from the one person who can give it — and it carries what the ask
 * costs, what the seat would do, and what would show it settled, because a
 * decision handed over as a bare sentence is one the person has to research
 * before they can make it.
 */
export interface SeatNeed {
  id: string; root: string; text: string; cost: string; recommend: string; proof: string;
  created: number; doneAt: number | null; outcome: string;
}

export interface SeatTask {
  id: string; root: string; title: string; detail: string; proof: string; weight: number; created: number;
  takenAt: number | null; takenBy: string; doneAt: number | null; outcome: string; attempts: number;
  /** Where the Preflight of the finished task stands; null when none was asked. */
  preflight?: { runId: string; status: "pending" | "checked" | "failed"; openFindings: number } | null;
}

/** What Data & privacy says about where the data is and for how long (server GET /privacy). */
export interface PrivacyFacts {
  db: string; dbBytes: number | null; config: string; configBytes: number | null; credentials: string;
  retentionDays: number; retentionFromEnv: boolean; pairedDevices: number; clickup: boolean; jira: boolean;
}

export type PinState = "open" | "draft" | "merged" | "closed";

type ClickupListAnswer = { ok: boolean; error?: string; name?: string; statuses?: ListStatus[]; fields?: ListField[]; place?: ListPlace };
/** One request per list at a time, and a 4xx stands until it ages out: see finalAnswers.ts. */
const clickupListAsk = finalAnswers((k: string) => {
  const at = k.indexOf("\n");
  const [repo, id] = at < 0 ? [undefined, k] : [k.slice(0, at), k.slice(at + 1)];
  return get<ClickupListAnswer>(`/clickup/list?${new URLSearchParams({ id, ...(repo ? { repo } : null) })}`);
});

const realApi = {
  recent: (limit = 300) => get<WatchEvent[]>(`/events/recent?limit=${limit}`),
  /** Where the machine's agents are sitting, in tmux terms. Asked on demand —
   *  when the bar's panel opens — never polled: nobody reads the answer between
   *  pressing the chip and clicking through it. */
  agentPanes: () => get<PanesResponse>("/terminal/panes"),
  /** Where the agent in the focused pane of this tmux window has been working,
   *  newest first. Directories, not worktrees — the caller matches them against
   *  the worktrees it is already showing. See panewt.ts for why the screen
   *  cannot answer this. */
  paneDirs: (windowId: string) =>
    get<{ ok: boolean; pane: string | null; dirs: string[]; work?: string[]; outside?: string; agent?: string }>(`/terminal/pane-dirs?window=${encodeURIComponent(windowId)}`),
  /** Every pane of the window in one request, so the panel can fill its memory
   *  for a six-pane grid while nobody is waiting — see the route's note. */
  paneDirsAll: (windowId: string) =>
    get<{ ok: boolean; panes: { pane: string; active: boolean; dirs: string[]; work?: string[]; outside?: string; agent?: string }[] }>(
      `/terminal/pane-dirs?all=1&window=${encodeURIComponent(windowId)}`),
  /** Put one in front of whoever is attached to tmux. */
  /** Every resumable agent session for this project, across all its checkouts,
   *  with where each one is running when it is. See agentsessions.ts. */
  agentSessions: (root: string) =>
    get<{ ok: boolean; sessions: AgentSessionRow[] }>(`/agent/sessions?root=${encodeURIComponent(root)}`),
  focusPane: (p: { sessionId: string; windowId: string; paneId: string }) =>
    post<{ ok: boolean; error?: string }>("/terminal/panes/focus", p),
  /** The Manifest: the summary the rail dot reads, one project's rows, and a
   *  verdict. Reads keep the server's refusal sentence so the view can say it. */
  manifestSummary: () => manifestGet<ManifestSummary>("/manifest"),
  manifestProject: (root: string) => manifestGet<ManifestProject>(`/manifest?project=${encodeURIComponent(root)}`),
  manifestSign: (b: { project: string; sha: string; verdict: "tested" | "failed" | "cleared"; note?: string }) =>
    post<ManifestWrite>("/manifest/signoff", b),
  manifestStart: (root: string) => post<ManifestStartWrite>("/manifest/start", { project: root }),
  // --- the pane engine's tmux, driven entirely from the UI ---
  /** Everything the settings panel needs to describe the engine's tmux. */
  tmuxStatus: () => get<{
    ok: boolean;
    bin: { available: boolean; source: string; path: string; version: string | null; reason: string };
    capability: { available: boolean; reason: string };
    confMode: string;
    override: string;
    overrideActive: boolean;
    broken: boolean;
    brokenReason: string;
    restoreEnabled: boolean;
    resumeMode: string;
    /** The engine's prefix key in tmux spelling; "" is tmux's own C-b. */
    prefix: string;
    /** Which tmux the terminal view opens on. */
    terminal: string;
    source: string;
    lastCaptureAt: number | null;
    /** Set when this boot declined to restore because it looked like a crash loop. */
    crashLoop: { at: number; launches: number; file: string } | null;
  }>("/terminal/tmux-status"),
  /** Save the conf override (validated server-side before it lands). */
  tmuxConfSave: (confMode: string, override: string) =>
    post<{ ok: boolean; error?: string; appliedAtNextStart?: boolean; appliedNow?: boolean }>("/terminal/tmux-conf", { confMode, override }),
  /** Save the binary/restore settings. */
  tmuxSettingsSave: (f: { source?: string; path?: string; restore?: boolean; resume?: string; prefix?: string; terminal?: string }) =>
    post<{ ok: boolean; persisted?: boolean; error?: string; appliedNow?: boolean }>("/terminal/tmux-settings", f),
  /** Restore the generated conf, override cleared, our server killed. */
  tmuxReset: () =>
    post<{ ok: boolean; error?: string }>("/terminal/tmux-reset", {}),
  /** capture | restore | clear for the layout persistence. */
  tmuxRestoreAction: (action: "capture" | "restore" | "clear", mode?: "lazy" | "all") =>
    post<{ ok: boolean; error?: string; restored?: number; capturedAt?: number | null }>("/terminal/tmux-restore", { action, mode }),
  /** A session's windows with their panes — the tab strip's data. */
  tmuxWindows: (session: string) =>
    get<{ ok: boolean; windows: Array<{ id: string; index: number; name: string; active: boolean; flags: string; panes: Array<{ id: string; index: number; active: boolean; command: string; path: string }> }> }>(
      `/terminal/tmux/windows?session=${encodeURIComponent(session)}`),
  /** The live window of this exact name in this repository (and checkout, when
   *  `path` is given), or null. */
  tmuxLiveWindow: (root: string, name: string, path?: string) =>
    get<{ ok: boolean; window: { session: string; windowId: string; paneId: string; name: string; path: string; given?: string; card?: string; idle?: true } | null }>(
      `/terminal/tmux/live-window?root=${encodeURIComponent(root)}&name=${encodeURIComponent(name)}${path ? `&path=${encodeURIComponent(path)}` : ""}`),
  /** Tabs/splits/focus/kill/rename/resize on the engine's tmux. */
  tmuxWindowOp: (op: string, body: Record<string, unknown>) =>
    post<{ ok: boolean; stdout?: string; stderr?: string; error?: string }>("/terminal/tmux/windows", { op, ...body }),
  /** Scope + discovered projects. `workspace` is set when this instance was
   *  opened for a single project. */
  /** `workspace` is the first open project; `workspaces` is all of them. */
  projects: () => get<{ projects: { source_app: string; path: string }[]; scanning: boolean; workspace: string | null; workspaces?: string[] }>("/projects"),
  // tz: the heatmap is a weekday × hour grid, and only this end knows which
  // clock those mean. Sent on every call rather than negotiated once, because
  // a laptop can cross a timezone between two polls and the server caches per
  // zone anyway. Resolving it can throw on an exotic runtime; the server falls
  // back to its own clock when it is absent.
  stats: (windowMs: number, provider?: string) =>
    get<StatsSummary>(
      `/stats?window=${windowMs}`
      + (provider ? `&provider=${encodeURIComponent(provider)}` : "")
      + (viewerTz() ? `&tz=${encodeURIComponent(viewerTz()!)}` : ""),
    ),
  // No tz, unlike /stats: these days are UTC because that is the grain the
  // retention fold wrote them at, and re-slicing a day-summary by a viewer's
  // clock would move spend onto a day it was never recorded on.
  usageDaily: (days = 90) => get<UsageHistory>(`/usage/daily?days=${days}`),
  sessions: (limit = 100, provider?: string) =>
    get<SessionRollup[]>(`/sessions?limit=${limit}${provider ? `&provider=${encodeURIComponent(provider)}` : ""}`),
  filterOptions: () =>
    get<{ source_apps: string[]; hook_event_types: string[]; models: string[]; partial?: true }>(
      `/events/filter-options`
    ),
  // `kind`: "events" is the raw rows, bounded by retention; "daily" is the
  // day series, which reads the rollup too and so goes back as far as the
  // fold does rather than as far as the events table happens to.
  exportUrl: (fmt: "csv" | "json", kind: "events" | "daily" = "events") =>
    withToken(`${SERVER}/export?format=${fmt}${kind === "daily" ? "&kind=daily" : ""}`),
  skillsExportUrl: (fmt: "md" | "csv" | "json" = "md") => withToken(`${SERVER}/skills/export?format=${fmt}`),
  providerUsage: () => get<ProviderUsage[]>(`/usage/providers`),
  usageAccounts: () => get<{ ok: boolean; providers: AccountsOut[] }>(`/usage/accounts`),
  /** The local count of what gets opened; the window's own batches go to it from lib/usageOpens.ts. */
  usageOpens: () => get<UsageOpens>(`/usage/opens`),
  accountSwitch: (provider: string, id: string) => post<{ ok: boolean; plugin?: string; error?: string }>(`/usage/accounts/switch`, { provider, id }),
  accountManage: (provider: string) => post<{ ok: boolean; plugin?: string; error?: string }>(`/usage/accounts/manage`, { provider }),
  refreshCodexUsage: () => post<{ ok: boolean; error?: string }>(`/usage/codex/refresh`, {}),
  /** The same press for OpenCode Go. `force` is a person asking now; without it
   *  the server's ten-minute cache answers and no browser tab is opened. */
  refreshOpenCodeUsage: (force = false) => post<ProviderUsage>(`/usage/opencode/refresh${force ? "?force=1" : ""}`, {}),
  /** Per-model spend and days from the local engine's own `stats` (no key, no
   *  network), for the panel's detail. Asked when the detail is unfolded. */
  openCodeDetail: (days = 30) => get<{ ok: boolean; detail?: { models: { model: string; steps: number; costUsd: number; tokens: number }[]; daily: { day: string; tokens: number; costUsd: number }[]; costUsd: number; steps: number } | null }>(`/usage/opencode/detail?days=${days}`),
  /** The console key: whether one is stored (never the key), stored, or cleared. */
  openCodeKey: () => get<{ ok: boolean; set: boolean }>(`/usage/opencode/key`),
  setOpenCodeKey: (key: string) => post<{ ok: boolean; set?: boolean; error?: string }>(`/usage/opencode/key`, { key }),
  clearOpenCodeKey: () => post<{ ok: boolean; set?: boolean; error?: string }>(`/usage/opencode/key`, { clear: true }),
  /** The accounts added per provider: id, label and the NAME of a source, never a credential. */
  ownAccounts: () => get<OwnAccountsRead>(`/usage/own-accounts`),
  ownAccountAdd: (provider: string, label: string, source?: string) => post<OwnAccountsWrite>(`/usage/own-accounts`, { provider, label, ...(source ? { source } : {}) }),
  ownAccountRemove: (provider: string, id: string) => post<OwnAccountsWrite>(`/usage/own-accounts`, { provider, id, remove: true }),
  claimPaceAlerts: (alertAt: number) => post<{ ok: boolean; fired: number }>(`/usage/pace-claim`, { alertAt }),
  // usage_since: the epoch the call counts are known from. They are bounded
  // by AGENTGLASS_RETENTION_DAYS, so a bare count reads as a lifetime total
  // and is not. 0 means pruning is off and it really is all time.
  skills: () => get<{ skills: SkillInfo[]; usage_since?: number; generated_at: number }>(`/skills`),
  changes: (limit = 200) => get<{ changes: FileChange[]; project?: string | null }>(`/changes?limit=${limit}`),
  session: (id: string) => get<SessionDetail>(`/session?id=${encodeURIComponent(id)}`),
  insights: () => get<{ insights: Insight[] }>(`/insights`),
  collisions: () => get<{ collisions: Collision[] }>(`/collisions`),
  gatePending: () => get<{ gates: PendingGate[] }>(`/gate/pending`),
  gateHistory: (limit = 25, opts?: { ruleAllows?: boolean }) =>
    get<{ gates: GateRecord[] }>(`/gate/history?limit=${limit}${opts?.ruleAllows === false ? "&rule_allows=0" : ""}`),
  // Unscoped, unlike every other metric call: "who merged that" is at its most
  // useful when the answer is somewhere you were not looking.
  actions: (limit = 200, before?: number) =>
    get<{ actions: ActionRecord[] }>(`/actions?limit=${limit}${before ? `&before=${before}` : ""}`),
  /** `ok: false` is a 200: the request arrived and something else had already
   *  decided the gate. `error` says what won, and a caller that ignores it
   *  tells somebody their answer took when it did not. */
  gateDecide: (id: string, decision: "allow" | "deny", reason = "") =>
    fetch(SERVER + "/gate/decide", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json", ...deskHeader() }),
      body: JSON.stringify({ id, decision, reason }),
    }).then((r) => r.json() as Promise<{ ok: boolean; error?: string }>),
  gitStatus: (paths: string[]) =>
    fetch(SERVER + "/git/status", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ paths }),
    }).then((r) => r.json() as Promise<GitStatusResponse>),
  gitCommit: (payload: { root: string; files: string[]; title: string; body: string }) =>
    fetch(SERVER + "/git/commit", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(payload),
    }).then((r) => r.json() as Promise<CommitResult>),
  gitAmend: (payload: { root: string; files: string[]; title: string; body: string }) =>
    fetch(SERVER + "/git/amend", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(payload),
    }).then((r) => r.json() as Promise<CommitResult>),
  walkthrough: (files: WalkthroughInputFile[]) =>
    fetch(SERVER + "/walkthrough", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ files }),
    }).then((r) => r.json() as Promise<WalkthroughResult>),
  /** Scope this instance to one project dir (null → whole machine). */
  setWorkspace: (root: string | null) => post<{ ok: boolean; workspace: string | null; persisted: boolean; error?: string; note?: string }>("/workspace", { root }),
  /** Open several projects together. All or nothing on the server. */
  setWorkspaces: (roots: string[]) => post<{ ok: boolean; workspaces: string[]; persisted: boolean; error?: string; note?: string }>("/workspace", { roots }),
  /** Add a folder the picker lists projects from, or forget one. */
  setProjectRoot: (path: string, added: boolean) => post<{ ok: boolean; roots: string[]; persisted: boolean; error?: string; note?: string }>("/projects/roots", { path, added }),
  /** Subdirectories matching a half-typed path — the picker's completion. */
  fsComplete: (prefix: string) => get<FsCompletion>(`/fs/complete?prefix=${encodeURIComponent(prefix)}`),
  /** What adding this folder would bring in — the modal's live check. */
  fsPrecheck: (path: string) => get<FolderPrecheck>(`/projects/precheck?path=${encodeURIComponent(path)}`),
  /** Whether an agent could drive the built-in browser at all: the CLI on PATH,
   *  the skill where agents look, and a window able to answer. See browseruse.ts
   *  for why each of the three is reported separately. */
  browserUseStatus: () => get<BrowserUseStatus>("/browser-use/status"),
  /** Put the skill this build ships where agents look, keeping what was there. */
  browserUseInstall: () => post<{ ok: boolean; path?: string; backup?: string; error?: string }>("/browser-use/install", {}),
  /** Say that this window has a browser panel that can answer an agent's ask —
   *  or that it no longer does. A heartbeat: the server expires it, so a window
   *  that dies without saying goodbye stops being counted. */
  /** The app's own window offering to make lane hosts. Not a panel: it needs none. */
  browserManager: (client: string, on: boolean) => post<{ ok: boolean; lanes?: string[] }>("/browser/ready", { client, on, manager: true }, deskHeader()),
  /** The lanes that are open, for the Browser panel's quiet row. */
  browserLanes: () => get<{ ok: boolean; lanes: LaneRow[] }>("/browser/lanes"),
  browserReady: (client: string, on: boolean, lanes: string[] = []) => post<{ ok: boolean }>("/browser/ready", { client, on, lanes }, deskHeader()),
  /** Report what the built-in browser did with an agent's ask. The server is
   *  holding that agent's request open until this lands — see browserdrive.ts. */
  /** A running `guide run`'s event from the panel: the person's hand on the guided tab, or a card button.
   *  The window's own call (the desk key); the server moves the plan on here. */
  guideEvent: (ev: { tab: string; event: string; visit?: number; url?: string; note?: string }) =>
    post<{ ok: boolean; error?: string }>("/browser/guide/event", ev, deskHeader()),
  browserResult: (r: { client?: string; id: string; ok: boolean; value?: unknown; error?: string; diagnosis?: unknown }) =>
    post<{ ok: boolean; known: boolean }>("/browser/result", r),
  /** Answer a command the server is holding open (POST /control with an `id`, or a
   *  read). Not an agent-facing call: the window makes it, under its own credentials. */
  controlResult: (r: { rid: string } & UiReply) => post<{ ok: boolean; known: boolean }>("/control/result", r),
  /** Stop offering a project in the picker, or offer it again. Nothing on disk
   *  is touched — see config.ts. */
  hideProject: (path: string, hidden: boolean) => post<{ ok: boolean; hidden: string[]; persisted: boolean; error?: string }>("/projects/hidden", { path, hidden }),
  /** Clone a repository into a folder. Answers with where it landed, so the
   *  picker can open it straight away. Slow by nature — a real clone over a
   *  slow line takes minutes and the request is held for all of it. */
  cloneProject: (url: string, parent: string) => post<{ ok: boolean; path?: string; error?: string }>("/projects/clone", { url, parent }),
  /** A new, empty project: a folder with a git repository in it. */
  newProject: (name: string, parent: string) => post<{ ok: boolean; path?: string; error?: string }>("/projects/new", { name, parent }),
  // --- live git panel (lazygit-style) ---
  gitCapability: () => get<GitCapability>("/git/capability"),
  /** A second agentglass.db the server found at startup and does not use,
   *  or null. See DbNoticeBanner. */
  dbNotice: () => get<DbNotice | null>("/db/notice"),
  /** What the server's own error log says: recurring errors, loops, spikes. */
  logDigest: () => get<LogDigest>("/logs/digest"),
  /** Every outside tool the app shells out to, and what this machine has.
   *  `force` is the Recheck button: it re-probes inside the server's cache
   *  window, which is the only case where a stale answer is the wrong one. */
  dependencies: (force = false) => get<DepsResponse>(`/dependencies${force ? "?force=1" : ""}`),
  // `roots` rides along even on this plain (non-`all=1`) call — the server
  // always answers it (index.ts's /git/repos) — so the bell can tell "this
  // window's folders" from a whole-machine sweep. See gitNote.ts's
  // notesWorthyRepos.
  /** One checkout's row, read now — not shared, not cached (see repoPulse.ts). */
  gitRepo: (root: string) => get<{ repo: GitRepoRef | null }>(`/git/repo?root=${encodeURIComponent(root)}`),
  gitRepos: () => remoteLoad("git:repos", () => get<{ repos: GitRepoRef[]; roots?: string[] }>("/git/repos"), REPOS_SHARE_MS),
  /** Put a PNG somewhere an agent can read it, and say where. A tmux window
   *  takes text; a megabyte of base64 in a prompt is not text. */
  /** Everywhere another browser has been, for the address bar. */
  browserPlaces: () => get<{ ok: boolean; places: ImportedPlace[] }>("/browser/places/all"),
  browserPlaceCount: () => get<{ ok: boolean; total: number; bookmarks: number; sources: string[] }>("/browser/places"),
  saveBrowserPlaces: (source: string, places: ImportedPlace[]) =>
    post<{ ok: boolean; saved?: number; total?: number; bookmarks?: number; error?: string }>("/browser/places", { source, places }),
  forgetBrowserPlaces: () => post<{ ok: boolean; total?: number }>("/browser/places/forget", {}),
  /** Remember a page the built-in browser just visited, so the bar suggests your own history back. */
  recordVisit: (url: string, title: string) =>
    post<{ ok: boolean }>("/browser/visit", { url, title }),
  saveScratchImage: (dataUrl: string, name: string) =>
    post<{ ok: boolean; path?: string; error?: string }>("/scratch/image", { dataUrl, name }),
  /** Every repo on the machine — for the project picker, even when scoped. */
  /** Every repo on the machine, plus the paths the picker has been told to
   *  stop offering — sent together so the picker can also show them again. */
  /** The picker's list: what is under the added folders (`roots`). `scan` is
   *  its explicit "look for projects" — everywhere agents have run. */
  gitReposAll: (scan = false) => get<{ repos: GitRepoRef[]; hidden?: string[]; roots?: string[] }>(`/git/repos?all=1${scan ? "&scan=1" : ""}`),
  gitTree: (root: string) => get<WorkingTree>(`/git/tree?root=${encodeURIComponent(root)}`),
  /** What every in-scope worktree changed at once, behind File changes.
   *  "working" = the working tree (uncommitted); "committed" = each checkout's
   *  last commit — so a change is still there after it is committed. */
  /**
   * What every in-scope checkout has changed, in two requests instead of one.
   *
   * The endpoint these replace answered with every file's full diff inside the
   * list — 1.1 MB on this machine, re-fetched every four seconds, to render the
   * diff of the single file the reader had open. So: the list carries no diff
   * text, and the body is fetched for the row that is selected.
   */
  gitChangeRows: (mode: "working" | "committed" = "working") =>
    get<ChangeRowsResult>(`/git/changes-v2?mode=${mode}`),
  /** One file's diff. Answered with an ETag over the content, so re-opening a
   *  file that has not changed costs a 304 and no parsing. */
  gitFileDiff: (root: string, path: string, mode: "working" | "committed" = "working", from = "") =>
    get<FileDiff>(`/git/file-diff?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&mode=${mode}${from ? `&from=${encodeURIComponent(from)}` : ""}`),
  gitStage: (root: string, paths: string[]) => post<GitActionResult>("/git/stage", { root, paths }),
  gitUnstage: (root: string, paths: string[]) => post<GitActionResult>("/git/unstage", { root, paths }),
  gitStageAll: (root: string) => post<GitActionResult>("/git/stage-all", { root }),
  gitUnstageAll: (root: string) => post<GitActionResult>("/git/unstage-all", { root }),
  gitDiscard: (root: string, paths: string[]) => post<GitActionResult>("/git/discard", { root, paths }),
  gitScanStaged: (root: string, paths: string[]) => post<SecretScanReport>("/git/scan-staged", { root, paths }),
  gitCommitStaged: (root: string, title: string, body: string) => post<GitActionResult>("/git/commit-staged", { root, title, body }),
  gitPush: (root: string, opts?: { force?: boolean }) => post<GitActionResult>("/git/push", { root, force: opts?.force === true }),
  gitPull: (root: string) => post<GitActionResult>("/git/pull", { root }),
  gitReflogEnable: (root: string) => post<GitActionResult>("/git/reflog-enable", { root }),
  gitFetch: (root: string, remote?: string) => post<GitActionResult>("/git/fetch", { root, remote }),
  gitBranches: (root: string) => get<{ current: string; branches: GitBranch[]; trunk?: string | null; checking?: boolean }>(`/git/branches?root=${encodeURIComponent(root)}`),
  /** Commits only this branch holds (no other branch, not origin); null when git cannot say. */
  gitBranchOnlyHere: (root: string, name: string) => get<{ count: number; shared?: number; commits: { shortHash: string; subject: string }[] } | null>(`/git/branch-only-here?root=${encodeURIComponent(root)}&name=${encodeURIComponent(name)}`),
  gitLog: (root: string, limit = 100) => get<{ commits: GitCommit[] }>(`/git/log?root=${encodeURIComponent(root)}&limit=${limit}`),
  gitCommitDiff: (root: string, hash: string) => get<{ changes: GitFileChange[] }>(`/git/commit-diff?root=${encodeURIComponent(root)}&hash=${encodeURIComponent(hash)}`),
  gitRefs: (root: string) => get<{ ok: boolean; refs?: string[]; error?: string }>(`/git/refs?root=${encodeURIComponent(root)}`),
  gitSnapshots: (root: string) => get<{ ok: boolean; snapshots?: { sha: string; ref: string; time: string; label: string }[]; error?: string }>(`/git/snapshots?root=${encodeURIComponent(root)}`),
  gitSnapshotCreate: (root: string, label?: string) => post<GitActionResult & { sha?: string; ref?: string }>("/git/snapshot-create", { root, label }),
  gitSnapshotRestore: (root: string, sha: string) => post<GitActionResult>("/git/snapshot-restore", { root, sha }),
  gitSnapshotDelete: (root: string, sha: string) => post<GitActionResult>("/git/snapshot-delete", { root, sha }),
  gitProtectedBranches: (root: string) => post<{ ok: boolean; branches?: string[]; error?: string }>("/git/protected-branches", { root }),
  gitProtectedBranchesSet: (root: string, names: string[]) => post<GitActionResult>("/git/protected-branches-set", { root, names }),
  gitStashes: (root: string) => get<{ stashes: GitStash[] }>(`/git/stashes?root=${encodeURIComponent(root)}`),
  gitTidy: (root: string) => get<TidyReport>(`/git/tidy?root=${encodeURIComponent(root)}`),
  gitRemotes: (root: string) => get<{ remotes: GitRemote[] }>(`/git/remotes?root=${encodeURIComponent(root)}`),
  /** Every branch on one remote, as the last fetch left them — the whole list,
   *  filtered and rendered progressively on this side. */
  gitRemoteBranches: (root: string, remote: string) => get<{ ok: boolean; remote: string; branches: GitRemoteBranch[]; error?: string }>(`/git/remote-branches?root=${encodeURIComponent(root)}&remote=${encodeURIComponent(remote)}`),
  /** Create a local branch tracking `ref` ("origin/WEB-1042"). `switch` also
   *  moves this checkout onto it. */
  gitTrackRemote: (root: string, ref: string, switchTo: boolean) => post<GitActionResult>("/git/track-remote", { root, ref, switch: switchTo }),
  gitTags: (root: string) => get<{ tags: GitTag[] }>(`/git/tags?root=${encodeURIComponent(root)}`),
  gitTagsOrigin: (root: string) => get<{ tags: GitTagOrigin[] }>(`/git/tags-origin?root=${encodeURIComponent(root)}`),
  gitStashFiles: (root: string, hash: string) => get<{ files: GitStashFile[] }>(`/git/stash-files?root=${encodeURIComponent(root)}&hash=${encodeURIComponent(hash)}`),
  gitReflog: (root: string) => get<{ entries: GitReflogEntry[]; reflogOff?: boolean }>(`/git/reflog?root=${encodeURIComponent(root)}`),
  gitRepoStats: (root: string, days?: number) => get<RepoStats>(`/git/stats?root=${encodeURIComponent(root)}&days=${days ?? 30}`),
  gitLastFetch: (root: string) => get<{ lastFetch: GitLastFetch | null }>(`/git/lastfetch?root=${encodeURIComponent(root)}`).then((r) => r.lastFetch),
  gitRangeCounts: (root: string) => get<GitRangeCounts>(`/git/rangecounts?root=${encodeURIComponent(root)}`),
  gitChangelog: (root: string, from?: string, to?: string) => get<Changelog>(`/git/changelog?root=${encodeURIComponent(root)}&from=${encodeURIComponent(from ?? "")}&to=${encodeURIComponent(to ?? "")}`),
  gitSubmodules: (root: string) => get<{ submodules: GitSubmodule[] }>(`/git/submodules?root=${encodeURIComponent(root)}`),
  gitSubmoduleAdd: (root: string, url: string, path: string) => post<GitActionResult>("/git/submodule-add", { root, url, path }),
  gitSubmoduleUpdate: (root: string, path?: string) => post<GitActionResult>("/git/submodule-update", { root, path }),
  gitSubmoduleSync: (root: string, path?: string) => post<GitActionResult>("/git/submodule-sync", { root, path }),
  gitSubmoduleDeinit: (root: string, path: string) => post<GitActionResult>("/git/submodule-deinit", { root, path }),
  gitSubmoduleRemove: (root: string, path: string) => post<GitActionResult>("/git/submodule-remove", { root, path }),
  gitBlame: (root: string, path: string, ref?: string) => get<{ ok: boolean; lines?: BlameLine[]; error?: string }>(`/git/blame?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref ?? "")}`),
  gitFileHistory: (root: string, path: string) => get<{ ok: boolean; entries?: FileHistoryEntry[]; error?: string }>(`/git/file-history?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  gitBisectStatus: (root: string) => get<GitBisectStatus>(`/git/bisect-status?root=${encodeURIComponent(root)}`),
  gitBisectStart: (root: string, bad: string, good: string) => post<GitActionResult>("/git/bisect-start", { root, bad, good }),
  gitBisectMark: (root: string, mark: "good" | "bad") => post<GitActionResult>("/git/bisect-mark", { root, mark }),
  gitBisectReset: (root: string) => post<GitActionResult>("/git/bisect-reset", { root }),
  gitTagCreate: (root: string, name: string, opts: { annotated?: boolean; message?: string; signed?: boolean; target?: string }) => post<GitActionResult>("/git/tag-create", { root, name, ...opts }),
  gitTagDelete: (root: string, name: string) => post<GitActionResult>("/git/tag-delete", { root, name }),
  gitTagPush: (root: string, name: string, remote?: string) => post<GitActionResult>("/git/tag-push", { root, name, remote }),
  gitTagDeleteRemote: (root: string, name: string, remote?: string) => post<GitActionResult>("/git/tag-delete-remote", { root, name, remote }),
  gitCommandLog: (since = 0) => get<{ entries: GitLogEntry[] }>(`/git/commandlog?since=${since}`),
  /** Is a running nvim reachable for this file? Lets the key be labelled
   *  honestly before it's pressed. */
  editorCapability: () => get<{ hasNvim: boolean; editor: string | null }>("/editor/capability"),
  editorTarget: (path: string) => get<{ running: boolean; hasNvim: boolean }>(`/editor/target?path=${encodeURIComponent(path)}`),
  /** How long a file is — for the strip of the whole file down the editor pane.
   *  One number, so it is not `filesRead` with the body thrown away. */
  filesMeasure: (path: string) =>
    get<{ ok: boolean; lines?: number; error?: string }>(`/files/measure?path=${encodeURIComponent(path)}`),
  /** Where the cursor is in an editor this app started. The id comes back in
   *  the pty's `ready` frame; every failure means "no idea", and the rail is
   *  built to work without it. */
  editorWhere: (id: string) =>
    get<{ ok: boolean; line?: number }>(`/editor/where?id=${encodeURIComponent(id)}`),
  editorOpen: (path: string, line: number) =>
    post<{ ok: boolean; how?: "remote" | "spawn"; command?: string; otherCwds?: string[]; stuck?: number; error?: string;
      /** Set when the file went to an nvim rooted in a *sibling* checkout of the
       *  same project — a worktree of the repo you are looking at. */
      viaFamily?: string }>("/editor/open", { path, line }),
  gitCheckout: (root: string, name: string) => post<GitActionResult>("/git/checkout", { root, name }),
  gitBranchCreate: (root: string, name: string, from?: string) => post<GitActionResult>("/git/branch-create", { root, name, from }),
  gitBranchDelete: (root: string, name: string, force: boolean) => post<GitActionResult>("/git/branch-delete", { root, name, force }),
  gitStashPush: (root: string, message: string) => post<GitActionResult>("/git/stash-push", { root, message }),
  gitStashApply: (root: string, index: number) => post<GitActionResult>("/git/stash-apply", { root, index }),
  gitStashPop: (root: string, index: number) => post<GitActionResult>("/git/stash-pop", { root, index }),
  gitStashDrop: (root: string, index: number) => post<GitActionResult>("/git/stash-drop", { root, index }),
  gitStashRename: (root: string, index: number, message: string) => post<GitActionResult>("/git/stash-rename", { root, index, message }),
  gitStashToBranch: (root: string, index: number, branch: string) => post<GitActionResult>("/git/stash-to-branch", { root, index, branch }),
  gitStashPartial: (root: string, paths: string[], keepIndex?: boolean) => post<GitActionResult>("/git/stash-partial", { root, paths, keepIndex: keepIndex === true }),
  gitStashApplyOverwrite: (root: string, index: number) => post<GitActionResult>("/git/stash-apply-overwrite", { root, index }),
  gitStashPutBack: (root: string) => post<GitActionResult>("/git/stash-put-back", { root }),
  gitApplyHunk: (root: string, path: string, staged: boolean, action: "stage" | "unstage" | "discard", hunk: DiffHunk) => post<GitActionResult>("/git/apply-hunk", { root, path, staged, action, hunk }),
  gitConflictBlocks: (root: string, path: string) => get<{ ok: boolean; blocks: ConflictBlock[]; error?: string }>(`/git/conflict-blocks?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  gitResolveBlocks: (root: string, path: string, choices: BlockChoice[], stamp?: string) => post<GitActionResult>("/git/resolve-blocks", { root, path, choices, stamp }),
  /** What this stop conflicted, including the files already resolved — git
   *  forgets the set the moment one is staged, so the server keeps it. */
  gitMergeSession: (root: string) => get<MergeSessionView>(`/git/merge-session?root=${encodeURIComponent(root)}`),
  /** Put a resolved file back to how git left it. Refuses without `confirm`,
   *  because `git checkout --merge` destroys a hand resolution silently. */
  gitReopenConflict: (root: string, path: string, confirm: boolean) => post<GitActionResult>("/git/reopen-conflict", { root, path, confirm }),
  /** The whole conflicted file — text and conflicts together — plus the stamp
   *  that says which parse the choices were made against. */
  gitConflictFile: (root: string, path: string) => get<ConflictFile>(`/git/conflict-file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  /** Which two sides git has stopped between, read from `.git` rather than
   *  deduced from the checkout's base — see MergeInfo. */
  gitMergeInfo: (root: string) => get<MergeInfo>(`/git/merge-info?root=${encodeURIComponent(root)}`),
  /** `scope` is whose history: this checkout's own by default, the whole repo
   *  on request. See logGraph() — the default used to be everything, which put
   *  other people's branches at the top of your own log. */
  gitGraph: (root: string, limit = 400, scope: "head" | "all" = "head") => get<{ lines: GitGraphLine[]; scope: "head" | "all"; branch: string }>(`/git/graph?root=${encodeURIComponent(root)}&limit=${limit}&scope=${scope}`),
  gitWorktrees: (root: string) => get<{ worktrees: GitWorktree[] }>(`/git/worktrees?root=${encodeURIComponent(root)}`),
  gitMerge: (root: string, name: string) => post<GitActionResult>("/git/merge", { root, name }),
  gitRebase: (root: string, name: string) => post<GitActionResult>("/git/rebase", { root, name }),
  gitBranchRename: (root: string, name: string, to: string) => post<GitActionResult>("/git/branch-rename", { root, name, to }),
  gitReset: (root: string, ref: string, mode: "soft" | "mixed" | "hard", force?: boolean) => post<GitActionResult>("/git/reset", { root, ref, mode, force }),
  /** `startPoint` is what the new branch is cut from — a remote branch when the
   *  Remotes tab asks; HEAD when omitted. */
  gitWorktreeAdd: (root: string, path: string, branch: string, newBranch: boolean, startPoint?: string) => post<GitActionResult>("/git/worktree-add", { root, path, branch, newBranch, startPoint }),
  gitWorktreeRemove: (root: string, path: string, force: boolean) => post<GitActionResult>("/git/worktree-remove", { root, path, force }),
  gitWorktreeUnlock: (root: string, path: string) => post<GitActionResult>("/git/worktree-unlock", { root, path }),
  /** What removing these worktrees would delete that git wouldn't warn about —
   *  ask before offering the removal. One request for the whole batch. */
  /** Copy chosen leftovers into the main checkout. Never overwrites — anything
   *  already there comes back in `skipped` with the reason. */
  gitWorktreeRescue: (root: string, path: string, paths: string[]) =>
    post<GitActionResult & { copied?: string[]; skipped?: { path: string; why: string }[] }>("/git/worktree-rescue", { root, path, paths }),
  /** Hand a worktree's root-owned files back, via the desktop's own auth
   *  dialog. chown only — the removal still runs as you. */
  gitWorktreeChown: (root: string, path: string) => post<GitActionResult>("/git/worktree-chown", { root, path }),
  gitWorktreeLeftovers: (root: string, paths: string[]) =>
    get<{ leftovers: WorktreeLeftovers[] }>(`/git/worktree-leftovers?root=${encodeURIComponent(root)}${paths.map((p) => `&path=${encodeURIComponent(p)}`).join("")}`),
  /** Merge a checkout's base branch into it — "update from base". `root` is the
   *  checkout doing the updating, since the merge runs where the branch is. */
  gitSyncBase: (root: string, base?: string) => post<GitActionResult>("/git/sync-base", { root, base }),
  /** Remember which branch this one was cut from. Written to the repo's own
   *  config, so it survives restarts and is readable with plain `git config`. */
  gitSetBase: (root: string, branch: string, base: string | null) => post<GitActionResult>("/git/set-base", { root, branch, base }),
  gitBaseCandidates: (root: string) => get<{ ok: boolean; refs: { name: string; remote: boolean }[] }>(`/git/base-candidates?root=${encodeURIComponent(root)}`),
  gitConflicts: (root: string) => get<{ ok: boolean; state: string; files: string[]; error?: string }>(`/git/conflicts?root=${encodeURIComponent(root)}`),
  gitResolve: (root: string, paths: string[], side: "ours" | "theirs") => post<GitActionResult>("/git/resolve", { root, paths, side }),
  gitMergeAbort: (root: string) => post<GitActionResult>("/git/merge-abort", { root }),
  gitUndoMerge: (root: string) => post<GitActionResult>("/git/undo-merge", { root }),
  gitMergeContinue: (root: string, anyway?: boolean) => post<GitActionResult>("/git/merge-continue", { root, anyway }),
  /** One sequencer run for the whole set — a conflict pauses the series, not
   *  each commit. Order is the caller's, oldest-first. */
  gitCherryPick: (root: string, hashes: string[], noCommit?: boolean) => post<GitActionResult>("/git/cherry-pick", { root, hashes, noCommit }),
  gitCherryPickContinue: (root: string) => post<GitActionResult>("/git/cherry-pick-continue", { root }),
  gitCherryPickAbort: (root: string) => post<GitActionResult>("/git/cherry-pick-abort", { root }),
  /** A new commit undoing the picked one, `--no-edit` so nothing opens. */
  gitRevert: (root: string, hash: string) => post<GitActionResult>("/git/revert", { root, hash }),
  /** Fold the staged changes into the previous commit. */
  /** Fold the staged changes into the previous commit — the Source Control
   *  composer's variant, which amends the index as it stands. */
  gitAmendStaged: (root: string, title: string, body: string) => post<GitActionResult>("/git/amend-staged", { root, title, body }),
  /** The tip's message to prefill the amend box, or the sentence that says why it cannot be amended. */
  gitAmendInfo: (root: string) => post<GitActionResult & { hash?: string; title?: string; body?: string; refusal?: string }>("/git/amend-info", { root }),
  /** Fold a contiguous tip-span into one commit; ORIG_HEAD is the undo point. */
  gitSquash: (root: string, oldest: string, newest: string) => post<GitActionResult>("/git/squash", { root, oldest, newest }),
  /** The commits `base..HEAD`, oldest first, for the rebase editor. */
  gitRebaseSteps: (root: string, base: string) => post<GitActionResult & { steps?: { action: string; hash: string; subject: string }[]; unpushed?: number }>("/git/rebase-steps", { root, base }),
  /** Run the edited plan as one interactive rebase. */
  gitRebaseRun: (root: string, base: string, steps: { action: string; hash: string; subject: string; newMessage?: string }[]) => post<GitActionResult>("/git/rebase-run", { root, base, steps }),
  /** Compare two refs: how far ahead/behind each is, and the diff between them. */
  gitCompare: (root: string, base: string, other: string) => post<GitActionResult & { ahead?: GitCommit[]; behind?: GitCommit[]; diff?: GitFileChange[] }>("/git/compare", { root, base, other }),
  // --- live docker panel (lazydocker-style) ---
  /** Installed / daemon-down / OK — so the panel can show install guidance for a
   *  missing binary instead of the overview's daemon message. Mirrors gitCapability. */
  dockerCapability: () => get<DockerCapability>("/docker/capability"),
  /** `fresh` asks past the server's cache: the Refresh button, not the poll. */
  dockerOverview: (fresh = false) => get<DockerOverview>(`/docker/overview${fresh ? "?fresh=1" : ""}`),
  dockerStats: () => get<{ stats: DockerStat[] }>("/docker/stats"),
  /** Where the live feed is (EventSource cannot send a header, so the token rides in the URL). */
  dockerLiveUrl: (): string | null => withToken(`${SERVER}/docker/live`),
  /* --- the finder: browsing a place and looking at a file ----------------
     One pair for both worlds, because the finder's tabs should not behave
     differently depending on which backend answers them. */
  browse: (path: string, hidden = false) => get<BrowseReport>(`/browse?path=${encodeURIComponent(path)}${hidden ? "&hidden=1" : ""}`),
  browseList: (path: string, cursor = 0, hidden = false, signal?: AbortSignal, limit?: number) =>
    get<BrowsePage>(`/browse/list?path=${encodeURIComponent(path)}&cursor=${cursor}${limit ? `&limit=${limit}` : ""}${hidden ? "&hidden=1" : ""}`, signal),
  /** One file operation (server/src/fsroute.ts); a refusal comes back as ok:false with the sentence. */
  fsOp: (body: FsBody) => post<FsAnswer>("/fs/op", body).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as FsAnswer)),
  fsJobs: () => get<{ jobs: FsJob[] }>("/fs/jobs"),
  /** The applications that can open these files, and starting one (the desk key's job, see server/src/openwith.ts). */
  openWithList: (paths: string[]) => get<OpenWithList>(`/finder/openwith?${paths.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as OpenWithList)),
  openWithLaunch: (id: string, paths: string[], always?: { mime: string }) =>
    post<{ ok: boolean; error?: string; note?: string }>("/finder/openwith/launch", { id, paths, ...(always ? { always: true, mime: always.mime } : {}) }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; note?: string })),
  fsJobCancel: (id: string) => post<{ ok: boolean }>("/fs/jobs/cancel", { id }),
  fsJobsClear: () => post<{ ok: boolean }>("/fs/jobs/clear", {}),
  /** The sidebar's pinned places: GTK's bookmarks file, read freely, changed with the desk key (server/src/bookmarks.ts). */
  bookmarks: () => get<{ ok: boolean; bookmarks: PinnedPlace[] }>("/finder/bookmarks").catch(() => ({ ok: false, bookmarks: [] as PinnedPlace[] })),
  bookmarkToggle: (path: string) => post<{ ok: boolean; error?: string; bookmarks?: PinnedPlace[] }>("/finder/bookmarks", { path }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; bookmarks?: PinnedPlace[] })),
  bookmarkRemove: (uri: string) => post<{ ok: boolean; error?: string; bookmarks?: PinnedPlace[] }>("/finder/bookmarks", { uri }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; bookmarks?: PinnedPlace[] })),
  /** The person's own finder actions: matching and listing are reads; saving, deleting and running are the desk key's (server/src/finderactions.ts). */
  actionsMatch: (paths: string[], source: "selection" | "background") => get<{ ok: boolean; actions: FinderAction[] }>(`/finder/actions/match?source=${source}&${paths.map((p) => `path=${encodeURIComponent(p)}`).join("&")}`).catch(() => ({ ok: false, actions: [] as FinderAction[] })),
  actionsList: () => get<FinderActionList>("/finder/actions").catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e), actions: [], problems: [] } as FinderActionList)),
  actionRead: (id: string) => get<{ ok: boolean; error?: string; action?: FinderAction }>(`/finder/actions/read?id=${encodeURIComponent(id)}`).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; action?: FinderAction })),
  actionSave: (manifest: FinderAction, script: string | undefined, create: boolean) => post<{ ok: boolean; error?: string; id?: string }>("/finder/actions/save", { manifest, ...(script !== undefined ? { script } : {}), create }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; id?: string })),
  actionDelete: (id: string) => post<{ ok: boolean; error?: string }>("/finder/actions/delete", { id }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string })),
  actionRun: (id: string, paths: string[], source: "selection" | "background", confirmed?: boolean) => post<{ ok: boolean; error?: string; confirm?: boolean; job?: FsJob }>("/finder/actions/run", { id, paths, source, ...(confirmed ? { confirmed: true } : {}) }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; confirm?: boolean; job?: FsJob })),
  fsTrash: () => get<{ ok: boolean; entries: FsTrashRow[] }>("/fs/trash"),
  fsProps: (path: string) => get<{ ok: boolean; error?: string; props?: FsProps }>(`/fs/props?path=${encodeURIComponent(path)}`),
  previewFacts: (path: string, signal?: AbortSignal) => get<FileFacts>(`/preview/facts?path=${encodeURIComponent(path)}`, signal),
  /** Status, +/-, branch and last commit of one file, for the info rail. */
  previewGit: (path: string) => get<FileGitFacts>(`/preview/git?path=${encodeURIComponent(path)}`),
  /**
   * The bytes of a file, as a blob URL the browser can draw.
   *
   * Fetched rather than pointed at with an `<img src>`: the engine wants the
   * app's token on every request and an `<img>` cannot carry a header. The
   * caller owns the URL and must revoke it — see Preview.tsx, which does.
   */
  /** The text of a file up to `cap` bytes, from the slice route: `size` is the
   *  whole file and `truncated` says whether the cap cut it. */
  previewText: async (path: string, cap: number, signal?: AbortSignal): Promise<{ ok: true; text: string; size: number; truncated: boolean } | { ok: false; error: string }> => {
    try {
      const r = await fetch(`${SERVER}/preview/file?path=${encodeURIComponent(path)}&cap=${cap}`, { headers: authHeaders(), signal });
      if (!r.ok) {
        const why = await r.json().catch(() => null) as { error?: string } | null;
        return { ok: false, error: why?.error ?? `the engine refused it (${r.status})` };
      }
      return { ok: true, text: await r.text(), size: Number(r.headers.get("x-agx-size") ?? 0), truncated: r.headers.get("x-agx-truncated") === "1" };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },
  /** A file's own URL for an element that can carry no header — <img>, <audio>,
   *  <video>, a frame — so the browser can ask for ranges itself. */
  previewUrl: (path: string): string => withToken(`${SERVER}/preview/file?path=${encodeURIComponent(path)}`),
  previewMedia: (path: string) => get<MediaFacts>(`/preview/media?path=${encodeURIComponent(path)}`),
  frameUrl: (path: string): string => withToken(`${SERVER}/preview/poster?path=${encodeURIComponent(path)}`),
  previewBlob: async (path: string): Promise<{ ok: true; url: string; mime: string } | { ok: false; error: string }> => {
    try {
      const r = await fetch(`${SERVER}/preview/raw?path=${encodeURIComponent(path)}`, { headers: authHeaders() });
      if (!r.ok) {
        const why = await r.json().catch(() => null) as { error?: string } | null;
        return { ok: false, error: why?.error ?? `the engine refused it (${r.status})` };
      }
      const blob = await r.blob();
      return { ok: true, url: URL.createObjectURL(blob), mime: blob.type };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },
  /** What documents SAY, outside the checkout. */
  /** Hand a file to the desktop's own viewer — a picture belongs to the picture
   *  viewer, not to the editor the text files open in. */
  previewOpen: (path: string) => post<{ ok: boolean; with?: string; error?: string }>("/preview/open", { path }),
  /** The address a browser tab opens a file at: a one-file ticket, never the token (server auth.ts pageTicket). Relative to SERVER. */
  previewPageLink: (path: string, scripts = false) => get<{ path: string }>(`/preview/pagelink?path=${encodeURIComponent(path)}${scripts ? "&scripts=1" : ""}`),
  finderEditState: (root: string) => get<{ ok: boolean; live: boolean; modified: boolean; error?: string }>(`/bench/finder-edit?root=${encodeURIComponent(root)}`),
  finderEditEnd: (root: string) => post<{ ok: boolean; ended?: boolean; error?: string }>("/bench/finder-edit/end", { root }),
  finderEditSave: (root: string) => post<{ ok: boolean; live: boolean; modified: boolean; error?: string }>("/bench/finder-edit/save", { root }),
  previewReveal: (path: string) => post<{ ok: boolean; with?: string; error?: string }>("/preview/reveal", { path }),
  /** Fuzzy names across Home from the server's incremental index. */
  diskIndexSearch: (q: string, signal?: AbortSignal, limit?: number) =>
    get<{ ok: boolean; hits: { path: string; dir: boolean; score: number }[]; building: boolean; ms: number; error?: string }>(`/disk/index/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ""}`, signal),
  diskGrep: (root: string, q: string) => get<GrepReport>(`/disk/grep?root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}`),

  dockerLogs: (id: string, tail = 400) => get<{ ok: boolean; text: string; error?: string }>(`/docker/logs?id=${encodeURIComponent(id)}&tail=${tail}`),
  /* The slow lane. Each of these makes the daemon do real work, so they are
     called when a section is opened — never on the poll. */
  dockerDisk: (force = false) => get<DockerDisk & { error?: string }>(`/docker/disk${force ? "?force=1" : ""}`),
  dockerPeek: (name: string, path = "") => get<DockerPeek>(`/docker/volume/peek?name=${encodeURIComponent(name)}&path=${encodeURIComponent(path)}`),
  /** Build cache older than `hours`. The safe reclaim: it costs one slower
   *  build, and nothing else. */
  dockerPruneCache: (bytes = 60_000_000_000) => post<DockerActionResult>("/docker/prune/cache", { bytes }),
  /** Remove images by tag or id, one at a time on the server so a single
   *  refusal does not abandon the rest. */
  dockerRemoveImages: (refs: string[]) => post<DockerActionResult>("/docker/images/rm", { refs }),
  dockerLeftovers: (force = false) => get<{ repos: DockerRepoLeftovers[] }>(`/docker/leftovers${force ? "?force=1" : ""}`),
  dockerRemoveOrphans: (repo: string, images: string[], volumes: string[]) => post<DockerActionResult>("/docker/orphans/remove", { repo, images, volumes }),
  dockerRemoveNetwork: (name: string) => post<DockerActionResult>("/docker/networks/rm", { name }),
  dockerRemoveVolume: (name: string) => post<DockerActionResult>("/docker/volumes/rm", { name }),
  /** Why does yours start and mine not. The values of anything
   *  credential-shaped are compared on the server and never sent. */
  dockerEnvDiff: (a: string, b: string) => get<{ ok: boolean; rows?: DockerEnvRow[]; error?: string }>(`/docker/env-diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
  /**
   * The same log, followed.
   *
   * Returns the byte stream itself rather than lines: whoever holds it decides
   * where a chunk boundary falls and how much to keep (see dockerLogFeed.ts).
   * A refusal comes back as a reason, not a throw — "too many streams are open"
   * is something the viewer should say, not something it should crash on.
   */
  dockerLogStream: async (id: string, tail: number, signal: AbortSignal): Promise<ReadableStream<Uint8Array> | { error: string }> => {
    try {
      const r = await fetch(`${SERVER}/docker/logs/stream?id=${encodeURIComponent(id)}&tail=${tail}`, { headers: authHeaders(), signal });
      if (!r.ok) {
        const why = await r.json().catch(() => null) as { error?: string } | null;
        return { error: why?.error ?? `the engine refused the stream (${r.status})` };
      }
      return r.body ?? { error: "the engine sent no stream" };
    } catch (e) {
      // An abort is the tab closing; anything else is worth showing.
      return { error: (e as Error)?.name === "AbortError" ? "closed" : String(e) };
    }
  },

  // --- local tasks ---
  tasksList: (force = false) => get<TasksListResponse>(`/tasks/list${force ? "?force=1" : ""}`),
  taskAdd: (input: string, fingerprint?: string) => post<TaskWriteResponse>("/tasks/write/add", { input, fingerprint }),
  taskDone: (uuid: string, fingerprint?: string) => post<TaskWriteResponse>("/tasks/write/done", { uuid, fingerprint }),
  taskReopen: (uuid: string, fingerprint?: string) => post<TaskWriteResponse>("/tasks/write/reopen", { uuid, fingerprint }),
  taskDelete: (uuid: string, fingerprint?: string) => post<TaskWriteResponse>("/tasks/write/delete", { uuid, fingerprint }),
  taskPriority: (uuid: string, current: "H" | "M" | "L" | null, fingerprint?: string) =>
    post<TaskWriteResponse>("/tasks/write/priority", { uuid, current, fingerprint }),
  taskEdit: (uuid: string, input: string, previousTags: string[], fingerprint?: string) =>
    post<TaskWriteResponse>("/tasks/write/edit", { uuid, input, previousTags, fingerprint }),
  taskTags: (uuid: string, tags: string[], fingerprint?: string) =>
    post<TaskWriteResponse>("/tasks/write/tags", { uuid, tags, fingerprint }),
  taskNote: (uuid: string, oldText: string, newText: string, fingerprint?: string) =>
    post<TaskWriteResponse>("/tasks/write/note", { uuid, oldText, newText, fingerprint }),
  /** The same change to a run of tasks. `applied` comes back because a run can
   *  stop part-way, and the message on screen has to say how far it got. */
  taskBulk: (uuids: string[], action: "done" | "priority" | "tag" | "delete", value: string | null, fingerprint?: string) =>
    post<TaskWriteResponse & { applied?: number }>("/tasks/write/bulk", { uuids, action, value, fingerprint }),

  /* Integrations. `connect` is the only call in this file that sends a secret,
     and nothing here ever receives one back — the responses carry a status. */
  providers: () => get<ProvidersResponse>("/providers"),
  /** Where this app keeps things, and for how long. Paths, never contents. */
  privacy: () => get<PrivacyFacts>("/privacy"),
  privacyRetention: (days: number) => post<{ ok: boolean; error?: string; retentionDays?: number }>("/privacy/retention", { days }),
  privacyErase: () => post<{ ok: boolean; error?: string; events?: number; sessions?: number; days?: number }>("/privacy/erase-history", { confirm: "erase" }),
  /** The keyring option: on or off, usable now or not, and how many secrets it holds. Counts, never values. */
  keyring: () => get<KeyringState>("/keyring"),
  keyringToggle: (enabled: boolean) => post<{ ok: boolean; error?: string }>("/keyring/toggle", { enabled }),
  keyringRehydrate: () => post<{ ok: boolean; error?: string } & Partial<KeyringState>>("/keyring/rehydrate", {}),
  /** What is left of GitHub's hourly budget — this app is made of `gh` calls. */
  ghRateLimit: () => get<{ ok: boolean; error?: string; budgets?: { id: string; label: string; limit: number; remaining: number; reset: number }[] }>("/prs/rate-limit"),
  providerConnect: (id: string, token: string, accountKey?: string) =>
    post<{ ok: boolean; error?: string; status?: ProviderStatus }>("/providers/connect", accountKey ? { id, token, accountKey } : { id, token }),
  providerDisconnect: (id: string, o: { forgetBoards?: boolean; accountKey?: string } = {}) =>
    post<{ ok: boolean; error?: string; status?: ProviderStatus }>("/providers/disconnect", { id, ...(o.forgetBoards ? { forgetBoards: true } : null), ...(o.accountKey ? { accountKey: o.accountKey } : null) }),
  /** The accounts stored for a provider: who each is, never a token. */
  providerAccounts: (id: string) => get<{ ok: boolean; error?: string; accounts?: AccountRow[] }>(`/providers/accounts?id=${encodeURIComponent(id)}`),
  providerSetDefault: (id: string, accountKey: string) =>
    post<{ ok: boolean; error?: string; accounts?: AccountRow[] }>("/providers/default", { id, accountKey }),
  /** Which account each repo uses, per provider. Absent is the default account. */
  trackerAccounts: () => get<{ ok: boolean; accounts?: RepoAccounts }>("/tracker/accounts"),
  setTrackerAccount: (repo: string, provider: string, accountKey: string | null) =>
    post<{ ok: boolean; error?: string; accounts?: RepoAccounts }>("/tracker/accounts", { repo, provider, accountKey }),
  providerWorkspaces: (id: string) =>
    get<{ ok: boolean; workspaces?: { id: string; name: string }[]; error?: string }>(`/providers/workspaces?id=${encodeURIComponent(id)}`),
  providerWorkspace: (id: string, workspaceId: string, name: string) =>
    post<{ ok: boolean; error?: string; status?: ProviderStatus }>("/providers/workspace", { id, workspaceId, name }),
  /* Jira's own door, because it needs three fields where the others need one.
     Like `providerConnect` it sends a secret and receives none back. */
  jiraConnect: (email: string, site: string, token: string, accountKey?: string) =>
    post<JiraConnectResult>("/jira/connect", { email, site, token, ...(accountKey ? { accountKey } : null) }),
  jiraStatus: () => get<JiraStatus>("/jira/status"),
  jiraWrites: (on: boolean) => post<{ ok: boolean; error?: string; writes?: boolean }>("/jira/writes", { on }),
  jiraWriteKind: (kind: "move" | "comment" | "link" | "assign", on: boolean) => post<{ ok: boolean; error?: string; writeKinds?: Record<"move" | "comment" | "link" | "assign", boolean> }>("/jira/write-kinds", { kind, on }),
  /** The pull requests that name a Jira card, by its key. Same answer as `clickupPrs`. */
  jiraPrs: (key: string, root = "", repo?: string) =>
    get<{ ok: boolean; prs: CardPr[]; error?: string }>(withRepo(`/jira/prs?${new URLSearchParams({ key, root })}`, repo)),
  /** The pull requests a card is linked to on the Jira site: one request, read when the card is opened. */
  jiraLinks: (key: string, repo?: string) =>
    get<{ ok: boolean; links: { url: string; number: number; title: string; resolved: boolean }[]; web?: CardWebLink[]; error?: string }>(withRepo(`/jira/links?${new URLSearchParams({ key })}`, repo)),
  /** What the site's development tool holds for a card, by its numeric id: `dev` is null when there is nothing to show. */
  jiraDev: (id: string, repo?: string) => get<{ ok: boolean; dev: CardDev | null }>(withRepo(`/jira/dev?${new URLSearchParams({ id })}`, repo)),
  /** Put a pull request on a card as a remote link. Refused by the server unless Jira writes are switched on. */
  jiraLink: (key: string, url: string, title = "", repo?: string) =>
    post<{ ok: boolean; linked?: boolean; url?: string; error?: string }>(withRepo("/jira/link", repo), { key, url, title }),
  /** Every pull request that names a card of one project, from ONE search: card key to its pull requests. */
  jiraProjectPrs: (project: string, root = "", repo?: string) =>
    get<{ ok: boolean; byCard: Record<string, CardPr[]>; truncated?: boolean; error?: string }>(withRepo(`/jira/prs?${new URLSearchParams({ project, root })}`, repo)),
  /** Which tracker each repository's cards live in, keyed by lower-case `owner/name`. Absent is auto. */
  trackerProjects: (withRepos = false) =>
    get<{ ok: boolean; projects?: Record<string, Exclude<TrackerChoice, "auto">>; clickupWrites?: Record<string, true>; repos?: string[] }>(`/tracker/projects${withRepos ? "?repos=1" : ""}`),
  setTrackerProject: (repo: string, tracker: TrackerChoice) =>
    post<{ ok: boolean; error?: string; projects?: Record<string, Exclude<TrackerChoice, "auto">> }>("/tracker/projects", { repo, tracker }),
  /** The repository's ClickUp-writes switch: the fallback tracker is read-only
   *  until this is turned on. */
  setClickupWrites: (repo: string, on: boolean) =>
    post<{ ok: boolean; error?: string; writes?: Record<string, true> }>("/tracker/projects", { repo, clickupWrites: on }),
  /** One Jira card by its key or numeric id. */
  jiraTask: (id: string, repo?: string) => get<{ ok: boolean; error?: string; task?: ProviderTask }>(withRepo(`/jira/task?id=${encodeURIComponent(id)}`, repo)),
  /** A card from what was typed: `ORBIT-1042`, or a bare number tried against the site's projects. */
  jiraFind: (q: string, signal?: AbortSignal, repo?: string) => get<{ ok: boolean; error?: string; task?: ProviderTask; asked?: string }>(`/jira/find?${new URLSearchParams({ q, ...(repo ? { repo } : null) })}`, signal),
  /** What is assigned to you and not done. `truncated` when the page cap cut it short. */
  jiraJql: (q: string, signal?: AbortSignal, full?: boolean, view?: { id: string; quick?: readonly string[]; cross?: boolean }, narrow?: readonly string[], fresh?: boolean) => get<{ ok: boolean; error?: string; tasks?: ProviderTask[]; truncated?: boolean; matching?: number; throttled?: boolean }>(`/jira/jql?q=${encodeURIComponent(q)}${full ? "&full=1" : ""}${fresh ? "&fresh=1" : ""}${narrow?.length ? `&narrow=${narrow.join(",")}` : ""}${view ? `&view=${encodeURIComponent(view.id)}${view.quick?.length ? `&filters=${encodeURIComponent(view.quick.join(","))}` : ""}${view.cross ? "&cross=1" : ""}` : ""}`, signal),
  jiraViewCount: (id: string, signal?: AbortSignal) => get<{ ok: boolean; error?: string; count?: number; more?: boolean }>(`/jira/view-count?id=${encodeURIComponent(id)}`, signal),
  jiraJqlCount: (q: string, signal?: AbortSignal) => get<{ ok: boolean; error?: string; count?: number }>(`/jira/jql-count?q=${encodeURIComponent(q)}`, signal),
  jiraFilter: (id: string) => get<{ ok: boolean; error?: string; filter?: { id: string; name: string; jql: string } }>(`/jira/filter?id=${encodeURIComponent(id)}`),
  jiraWriteFilter: (id: string, jql: string) => post<{ ok: boolean; error?: string; filter?: { id: string; name: string; jql: string } }>("/jira/filter", { id, jql }),
  jiraUser: (accountId: string, signal?: AbortSignal, repo?: string) => get<{ ok: boolean; error?: string; name?: string }>(withRepo(`/jira/user?accountId=${encodeURIComponent(accountId)}`, repo), signal),
  jiraSearch: (q: string, signal?: AbortSignal, repo?: string) => get<{ ok: boolean; error?: string; tasks?: ProviderTask[]; truncated?: boolean; throttled?: boolean }>(withRepo(`/jira/search?q=${encodeURIComponent(q)}`, repo), signal),
  /** The moves a Jira card has from where it is. An empty list carries `cannot`, the sentence for it. */
  jiraTransitions: (key: string, repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean } & Partial<JiraMoves>>(`/jira/transitions?${new URLSearchParams({ key, ...(repo ? { repo } : null) })}`),
  /** One move, with the `updated` the person saw; the server refuses it as a conflict if the card has moved since. */
  jiraTransition: (key: string, transitionId: string, updated: number, fields?: Record<string, string | string[]>, repo?: string) =>
    post<ClickUpWrite>(`/jira/transition${repoQuery(repo)}`, { key, transitionId, updated, ...(fields ? { fields } : null) }),
  /** Who the card can be given to, by what was typed. A short answer is not "that is everybody": Jira scans part of its directory. */
  jiraAssignable: (key: string, q: string, transition = "", repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; people?: JiraPerson[] }>(`/jira/assignable?${new URLSearchParams({ key, q, ...(transition ? { transition } : {}), ...(repo ? { repo } : {}) })}`),
  /** Everybody assignable to the project, not just those on a loaded card. Asked once per project and kept by the server. */
  jiraMembers: (project: string, repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; people?: JiraPerson[] }>(`/jira/members?${new URLSearchParams({ project, ...(repo ? { repo } : {}) })}`),
  /** Give the card to `to` (a person's `key`), or to nobody with null. */
  jiraSetAssignee: (key: string, to: string | null, updated: number, repo?: string) =>
    post<JiraWrite>(`/jira/assignee${repoQuery(repo)}`, { key, to, updated }),
  /** The hand-off, in one request; `to`/`clear` absent is the project's setting. */
  jiraHandOff: (key: string, updated: number, choice: { to?: string; clear?: boolean } = {}, repo?: string) =>
    post<JiraWrite>(withRepo("/jira/handoff", repo), { key, updated, ...choice }),
  jiraSettings: () => get<{ ok: boolean } & JiraSettings>("/jira/settings"),
  /** One project's hand-off, or null to drop it. */
  setJiraHandoff: (project: string, rule: JiraHandoffRule | null) =>
    post<{ ok: boolean; error?: string } & Partial<JiraSettings>>("/jira/settings", { project, rule }),
  /** The steps in effect, global to the site and by status name; `overrides` are projects whose older hand-off rule still wins. */
  jiraSteps: () => get<{ ok: boolean; error?: string } & Partial<JiraStepsRead>>("/jira/steps"),
  setJiraSteps: (steps: Partial<Record<keyof JiraSteps, Partial<JiraStep>>>) => post<{ ok: boolean; error?: string } & Partial<JiraStepsRead>>("/jira/steps", { steps }),
  /** The GitHub-login → Jira-account pairs this machine learned, and the two ways it changes. */
  jiraPairs: () => get<{ ok: boolean; error?: string; pairs?: JiraPair[] }>("/jira/pairs"),
  jiraLearnPairs: (pairs: { login: string; accountId: string; name: string; email?: string }[]) =>
    post<{ ok: boolean; error?: string; pairs?: JiraPair[] }>("/jira/pairs", { pairs }),
  jiraForgetPair: (login: string) => post<{ ok: boolean; error?: string; pairs?: JiraPair[] }>("/jira/pairs/forget", { login }),
  /** Run one step on a card, as one request. Behind the write switch. */
  jiraRunStep: (key: string, updated: number, trigger: JiraStepKey, choice: JiraStepChoice = {}, pr?: JiraStepPr, repo?: string) =>
    post<JiraWrite>(`/jira/step${repoQuery(repo)}`, { key, updated, trigger, choice, ...(pr ? { pr } : null) }),
  /** The projects the workflow map is drawn from, with their statuses; `fresh` goes past the server's held answer. */
  jiraStatusUnits: (fresh = false) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; counted?: string[] } & Partial<JiraUnits>>(`/jira/status-units${fresh ? "?fresh=1" : ""}`),
  setJiraCounted: (counted: string[]) => post<{ ok: boolean; error?: string; counted?: string[] }>("/jira/status-units", { counted }),
  jiraProjectStatuses: (project: string) =>
    get<{ ok: boolean; error?: string; statuses?: { id: string; name: string; kind: "open" | "done" | "other" }[] }>(`/jira/project-statuses?project=${encodeURIComponent(project)}`),
  /** The Jira spaces the person added, in order: local, no request to Jira. */
  jiraSpaces: () => get<JiraSpacesOut>("/jira/spaces"),
  editJiraSpaces: (edit: JiraSpacesEdit) => post<JiraSpacesOut | { ok: false; error: string }>("/jira/spaces", edit),
  /** Every project of the site, or the one a typed key names. */
  jiraSpacePicker: (q = "") => get<JiraSpacePickerOut | { ok: false; error: string; throttled?: boolean }>(`/jira/space-picker${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  /** One space's tree, read live; `fresh` goes past the server's held answer. */
  jiraSpaceTree: (space: string, o: { fresh?: boolean; showDone?: boolean } = {}) =>
    get<JiraSpaceTreeOut>(`/jira/space-tree?space=${encodeURIComponent(space)}${o.fresh ? "&fresh=1" : ""}${o.showDone ? "&showDone=1" : ""}`),
  jiraEpicCards: (epic: string) => get<JiraEpicCardsOut>(`/jira/epic-cards?epic=${encodeURIComponent(epic)}`),
  /** A space's own "Column order from board" pick: `boardId` undefined (or "") goes back to Automatic. */
  jiraSetSpaceColumnBoard: (key: string, boardId: string | undefined) =>
    post<JiraSpacesOut | { ok: false; error: string }>("/jira/spaces/column-board", { key, boardId: boardId ?? "" }),
  /** A project's own boards, for the picker. Ten minutes held server side; does not add the project anywhere. */
  jiraProjectBoards: (key: string) => get<{ ok: boolean; error?: string; boards?: JiraProjectBoard[] }>(`/jira/project-boards?key=${encodeURIComponent(key)}`),
  /** The saved Jira views and folders: local, no request to Jira. */
  jiraViews: () => get<JiraViews>("/jira/views"),
  /** One saved view's cards. `cached` answers from disk only; `force` skips the server's held answer. */
  jiraView: (id: string, o?: { force?: boolean; cached?: boolean; filters?: readonly string[] }) =>
    get<JiraViewRead>(`/jira/view?${new URLSearchParams({ id, ...(o?.force ? { force: "1" } : {}), ...(o?.cached ? { cached: "1" } : {}), ...(o?.filters?.length ? { filters: o.filters.join(",") } : {}) })}`),
  /** The quick filters, the active sprint and the epics around a board's cards (server/src/jiraBoardContext.ts). */
  jiraBoardContext: (id: string) => get<JiraBoardContext>(`/jira/board-context?id=${encodeURIComponent(id)}`),
  /** Put a card before or after another on its board; nothing is read back. */
  /** The cards under the board's epics, one read kept ten minutes (server/src/jiraboards.ts `readBoardAreas`). */
  jiraBoardAreas: (id: string) => get<JiraBoardAreas>(`/jira/board-areas?id=${encodeURIComponent(id)}`),
  jiraRank: (key: string, ask: { before?: string; after?: string }, repo?: string) => post<ClickUpWrite>(withRepo("/jira/rank", repo), { key, ...ask }),
  /** Put cards in a sprint (Jira Software agile API); behind the Jira write switch. */
  jiraSprintMove: (sprint: string, keys: string[], repo?: string) => post<ClickUpWrite>(withRepo("/jira/sprint-move", repo), { sprint, keys }),
  jiraClone: (key: string, repo?: string) => post<ClickUpWrite & { created?: string }>(withRepo("/jira/clone", repo), { key }),
  jiraBacklogMove: (keys: string[], repo?: string) => post<ClickUpWrite>(withRepo("/jira/backlog-move", repo), { keys }),
  /** One change to several cards; person-only on the server. The answer says what happened to each card. */
  jiraBulk: (keys: string[], change: { kind: string; value?: unknown; add?: string[]; remove?: string[] }, repo?: string) =>
    post<{ ok: boolean; error?: string; results: Array<{ key: string; ok: boolean; error?: string }> }>(withRepo("/jira/bulk", repo), { keys, change }),
  /** What a bulk change offers on a board: the active and future sprints, and the site priorities. */
  jiraBulkOptions: (board: string, repo?: string) =>
    get<{ ok: boolean; error?: string; active: { id: string; name: string } | null; future: Array<{ id: string; name: string }>; next: string; priorities: Array<{ id: string; name: string }> }>(withRepo(`/jira/bulk/sprints?board=${encodeURIComponent(board)}`, repo)),
  /** Boards and favourite filters the add-a-view list offers. */
  jiraViewChoices: (q = "") =>
    get<{ ok: boolean; error?: string; boards: JiraViewChoice[]; filters: JiraViewChoice[]; truncated?: boolean }>(`/jira/view-choices?q=${encodeURIComponent(q)}`),
  jiraProjectChoices: () => get<{ ok: boolean; error?: string; projects: JiraProjectChoice[] }>("/jira/project-choices"),
  jiraAddView: (input: { url: string } | { kind: "board" | "filter"; id: string }) =>
    post<{ ok: boolean; error?: string; view?: SavedView; alternatives?: JiraAddChoice[] }>("/jira/views/add", input),
  jiraRemoveView: (id: string) => post<{ ok: boolean; error?: string }>("/jira/views/remove", { id }),
  /** The person's favourite filters on the site (read only). */
  jiraFavourites: (signal?: AbortSignal) => get<{ ok: boolean; filters?: { id: string; name: string; jql: string }[]; error?: string }>("/jira/favourites", signal),
  /** Rename, share with the team, or change the search of a saved query. Local only: nothing is written to Jira. */
  jiraEditView: (id: string, patch: { name?: string; team?: boolean; tab?: boolean; jql?: string }) =>
    post<{ ok: boolean; error?: string; view?: SavedView }>("/jira/views/edit", { id, ...patch }),
  jiraDuplicateView: (id: string) => post<{ ok: boolean; error?: string; view?: SavedView }>("/jira/views/duplicate", { id }),
  /** Keep a search as a local saved query, named if a name is given. */
  jiraSaveJql: (jql: string, name?: string) => post<{ ok: boolean; error?: string; view?: SavedView }>("/jira/views/save-jql", { jql, ...(name ? { name } : null) }),
  jiraAddFolder: (key: string) => post<{ ok: boolean; error?: string; folder?: SavedFolder }>("/jira/folders/add", { key }),
  jiraRemoveFolder: (id: string) => post<{ ok: boolean }>("/jira/folders/remove", { id }),
  /** A Jira card with its description and comments as Markdown; `more` is how many comments the read left out. */
  jiraDetail: (key: string, repo?: string, signal?: AbortSignal) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; detail?: TaskDetail; more?: number }>(withRepo(`/jira/detail?key=${encodeURIComponent(key)}`, repo), signal),
  /** A parent's sub-tasks as the board's own rows: one search per opened parent (server/src/jira.ts `childCards`). */
  jiraChildCards: (key: string, repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; tasks?: ProviderTask[]; truncated?: boolean }>(withRepo(`/jira/child-cards?key=${encodeURIComponent(key)}`, repo)),
  /** One page of what happened on a card: its history, the rest of its work log, or the comments the card read left out. `next` is where the following page starts. */
  jiraActivity: (key: string, kind: "history" | "worklog" | "comments", startAt = 0, repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; events?: CardEvent[]; comments?: TaskDetail["comments"]; total?: number; next?: number }>(withRepo(`/jira/activity?${new URLSearchParams({ key, kind, startAt: String(startAt) })}`, repo)),
  /** Who a comment on this card may mention, for what was typed after `@`. `key` is the id a mention carries. */
  jiraPeople: (key: string, q: string, repo?: string) =>
    get<{ ok: boolean; error?: string; throttled?: boolean; people?: { key: string; name: string; initials: string; avatar?: string }[] }>(withRepo(`/jira/people?${new URLSearchParams({ key, q })}`, repo)),
  /** One comment, Markdown; `mentions` are the people named in it, by the id `jiraPeople` gave. */
  jiraComment: (key: string, text: string, mentions: { id: string; name: string }[] = [], replyTo?: string, repo?: string) =>
    post<ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string }>(withRepo("/jira/comment", repo), { key, text, mentions, ...(replyTo ? { replyTo } : {}) }),
  /** Your own comment, changed (the answer is the comment as it now stands) or deleted. The card's stamp moved with either: read the card again. */
  jiraCommentEdit: (key: string, id: string, text: string, mentions: { id: string; name: string }[] = [], repo?: string) =>
    post<ClickUpWrite & { comment?: TaskDetail["comments"][number]; partial?: string }>(withRepo("/jira/comment/edit", repo), { key, id, text, mentions }),
  jiraCommentDelete: (key: string, id: string, repo?: string) =>
    post<ClickUpWrite & { removed?: boolean }>(withRepo("/jira/comment/delete", repo), { key, id }),
  /** One field of a card's Details. `updated` is the stamp the person saw; the answer is the card, its Details and what it still lets them change. */
  jiraEdit: (key: string, ask: JiraEditAsk, updated: number, repo?: string) =>
    post<ClickUpWrite & { facts?: CardFact[]; edit?: CardEdit; /** Set when the description was the field: it as it now stands, in Markdown. */ description?: string }>(withRepo("/jira/edit", repo), { key, ...ask, updated }),
  /** What a card is joined to (server/src/jiraRelate.ts). The answer of a sub-task or a link is the card again; of an address, the card's whole list of them. */
  jiraLinkTypes: (repo?: string) => get<{ ok: boolean; error?: string; throttled?: boolean; kinds?: JiraLinkKind[] }>(withRepo("/jira/link-types", repo)),
  jiraSubtask: (key: string, title: string, repo?: string) =>
    post<ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string; created?: string }>(withRepo("/jira/subtask", repo), { key, title }),
  jiraRelate: (key: string, other: string, typeId: string, outward: boolean, repo?: string) =>
    post<ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string; already?: boolean }>(withRepo("/jira/relate", repo), { key, other, typeId, outward }),
  jiraUnrelate: (key: string, id: string, repo?: string) =>
    post<ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string }>(withRepo("/jira/relate/remove", repo), { key, id }),
  jiraWebLink: (key: string, url: string, title: string, repo?: string) =>
    post<ClickUpWrite & { web?: CardWebLink[]; already?: boolean }>(withRepo("/jira/weblink", repo), { key, url, title }),
  jiraWebUnlink: (key: string, id: string, repo?: string) =>
    post<ClickUpWrite & { web?: CardWebLink[] }>(withRepo("/jira/weblink/remove", repo), { key, id }),
  /**
   * Time logged on a card (server/src/jiraWorklog.ts). `updated` is the stamp the person saw; the answer is the card again, with the
   * remaining estimate before and after the write and, for an add, the id of the entry made.
   */
  jiraWorklog: (key: string, send: WorkSend, updated: number, repo?: string) =>
    post<JiraWorkWrite>(withRepo("/jira/worklog", repo), { key, ...send, updated }),
  jiraWorklogEdit: (key: string, id: string, send: WorkSend, updated: number, repo?: string) =>
    post<JiraWorkWrite>(withRepo("/jira/worklog/edit", repo), { key, id, ...send, updated }),
  jiraWorklogDelete: (key: string, id: string, send: Pick<WorkSend, "adjust">, updated: number, repo?: string) =>
    post<JiraWorkWrite>(withRepo("/jira/worklog/delete", repo), { key, id, ...send, updated }),
  /** The connected account's own mark on a card: `on` puts it on or takes it off, one request and no stamp (server/src/jiraFollow.ts). */
  jiraWatch: (key: string, on: boolean, repo?: string) => post<JiraFollowWrite>(withRepo("/jira/watch", repo), { key, on }),
  jiraVote: (key: string, on: boolean, repo?: string) => post<JiraFollowWrite>(withRepo("/jira/vote", repo), { key, on }),
  /** One file onto a card: a multipart form, the file under `file`. The answer is the card again. */
  jiraAttach: async (key: string, file: File, repo?: string) => {
    await whenServerUp();
    const form = new FormData();
    form.append("key", key);
    form.append("file", file, file.name);
    // No content type: the boundary in it is the browser's to write.
    const r = await fetch(SERVER + withRepo("/jira/attach", repo), { method: "POST", headers: authHeaders(), body: form });
    return (await r.json()) as ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string; added?: string };
  },
  jiraUnattach: (key: string, id: string, repo?: string) =>
    post<ClickUpWrite & { detail?: TaskDetail; more?: number; partial?: string }>(withRepo("/jira/attach/remove", repo), { key, id }),
  /** Labels the site knows that start with what was typed. */
  jiraLabels: (q: string, repo?: string) => get<{ ok: boolean; error?: string; throttled?: boolean; labels?: string[] }>(withRepo(`/jira/labels?q=${encodeURIComponent(q)}`, repo)),
  /** The site's custom fields, by name, for a step's "Set a field" block. */
  jiraFields: () => get<{ ok: boolean; error?: string; unauthorised?: boolean; fields?: { name: string; type: string }[] }>("/jira/fields"),
  /** The JQL box's vocabulary: every field (its operators and types) and every function. Kept ten minutes server side. */
  jiraJqlAutocomplete: () => get<{
    ok: boolean; error?: string;
    fields?: { value: string; displayName: string; operators: string[]; types: string[] }[];
    functions?: { value: string; displayName: string; isList: boolean; types: string[] }[];
  }>("/jira/jql-autocomplete"),
  /** One field's values, or people, as typed - already the quoted text (an accountId for a user field) JQL wants inserted. */
  jiraJqlSuggest: (field: string, value: string, signal?: AbortSignal) =>
    get<{ ok: boolean; error?: string; results?: { value: string; display: string }[] }>(`/jira/jql-suggest?${new URLSearchParams({ field, value })}`, signal),
  providerTasks: (force = false) =>
    get<ProviderTasksResponse>(`/tasks/provider${force ? "?force=1" : ""}`),

  /* ClickUp boards. `clickupWrite*` are the only calls in this file that change
     anything in a shared team workspace; each one carries the
     `date_updated` the client was looking at, so a card that moved underneath
     is refused rather than overwritten. */
  /* Recipes — saved commands. `recipesRender` shows what WILL run and never
     runs it; that separation is the whole safety story on the client side. */
  recipes: (root?: string) =>
    get<RecipesResponse>(`/recipes${root ? `?root=${encodeURIComponent(root)}` : ""}`),
  recipeSave: (r: Recipe) => post<{ ok: boolean; error?: string; recipe?: Recipe }>("/recipes/save", r as unknown as Record<string, unknown>),
  recipeRemove: (id: string) => post<{ ok: boolean }>("/recipes/remove", { id }),
  recipeRender: (id: string, values: Record<string, string>) =>
    get<{ ok: boolean; error?: string; steps?: string[]; confirm?: boolean; missing?: string[] }>(
      `/recipes/render?id=${encodeURIComponent(id)}&values=${encodeURIComponent(JSON.stringify(values))}`),
  /** Who is working on what: what each agent said, joined with the panes,
   *  worktrees and deputy runs this app already reads. */
  agentBoard: () => get<{ ok: boolean; agents?: import("../components/LanternView.tsx").LanternRow[]; chairs?: import("../components/LanternView.tsx").LanternChair[]; watch?: import("../components/LanternView.tsx").LanternWatch; cacheTtlMinutes?: number }>("/agents/board"),
  /** What one project has spent today, from the stored events and the rollup:
   *  the same answer before and after a restart, unlike the board's rows. */
  spendToday: (root: string) =>
    get<{ ok: boolean; day?: string; usd?: number }>(`/spend/today${root ? `?root=${encodeURIComponent(root)}` : ""}`),
  /** Take a status line off the board, whoever posted it — a person's call,
   *  which is why it is not the tokenless `done` an agent sends for itself. */
  agentForget: (name: string) => post<{ ok: boolean; cleared?: boolean; error?: string }>("/agents/forget", { name }),
  /** The orchestrator's seat for a project: who is in it, what it last said,
   *  and the doctrine it was seated with. */
  seat: (root = "") => get<SeatAnswer>(`/seat${root ? `?root=${encodeURIComponent(root)}` : ""}`),
  /** The models an engine offers, for a worker role's picker. Empty when it offers none. */
  engineModels: (engine: string) => get<{ ok: boolean; models: { id: string; label: string }[] }>(`/engine-models?engine=${encodeURIComponent(engine)}`),
  seatOpen: (root: string, powers?: string, model?: string) =>
    post<{ ok: boolean; already?: boolean; error?: string }>("/seat/open", { root, powers, model }),
  seatClose: (root: string) => post<{ ok: boolean; was?: boolean }>("/seat/close", { root }),
  /** Stand the chair down and seat the engine the policy names. Refused until the hand-off is written. */
  seatChange: (root: string) => post<{ ok: boolean; error?: string }>("/seat/change", { root }),
  /** The server's own answer for one command: the same check a worker's tool call meets. No worker named = a new worker at this project's default level. */
  seatCan: (root: string, command: string, worker = "") =>
    post<{ ok: boolean; error?: string; answer?: string; layer?: string; rule?: string; text?: string }>("/seat/can", { root, command, worker }),
  seatSettingsSave: (root: string, f: { powers?: string; model?: string }) =>
    post<{ ok: boolean; error?: string }>("/seat/settings", { root, ...f }),
  seatDoctrineSave: (root: string, text: string) =>
    post<{ ok: boolean; path?: string; error?: string }>("/seat/doctrine", { root, text }),
  /** The floor under the seat's waking, in hours — read and written with the
   *  Lantern's settings because it rides the same look. */
  seatTaskAdd: (root: string, title: string, proof = "", detail = "", weight = 0) =>
    post<{ ok: boolean; error?: string }>("/seat/task", { root, title, proof, detail, weight }),
  seatTaskDrop: (root: string, id: string) => post<{ ok: boolean; error?: string }>("/seat/task/drop", { root, id }),
  /** A decision the seat asked for has been taken, or no longer matters. */
  seatNeedSettled: (root: string, id: string, outcome = "") =>
    post<{ ok: boolean; error?: string }>("/seat/need/finish", { root, id, outcome }),
  /** Make a session that is already running the project's coordinator. */
  seatAdopt: (root: string, session: string, pane: string, powers?: string) =>
    post<{ ok: boolean; already?: boolean; error?: string }>("/seat/adopt", { root, session, pane, powers }),
  /** Clear blockers nobody can answer any more; the words stay in the record. */
  seatReportDismiss: (root: string, ids: number[]) =>
    post<{ ok: boolean; dismissed?: number; error?: string }>("/seat/report/dismiss", { root, ids }),
  /** One project's rules, and the base set every project shares. */
  agentRules: (root: string) =>
    get<{ ok: boolean; error?: string } & Partial<import("../../../shared/agentRules.ts").AgentRulesView>>(`/agent-rules?root=${encodeURIComponent(root)}`),
  /** A person's rule: stricter and looser both apply at once for them. `remove` takes one out. */
  agentRuleSet: (f: import("../../../shared/agentRules.ts").RuleRequest | import("../../../shared/agentRules.ts").RuleRemoveRequest) =>
    post<{ ok: boolean; error?: string; applied?: boolean; waitsForPerson?: boolean }>("/agent-rules", f),
  /** A suggestion made a rule (`setting`) or put away for good (`dismiss`): only the person answers. */
  agentRuleAnswer: (id: string, a: { setting: import("../../../shared/agentRules.ts").RuleSetting } | { dismiss: true }) =>
    post<{ ok: boolean; error?: string }>(`/agent-rules/${encodeURIComponent(id)}/answer`, a),
  /** One message, every live agent — or the named ones. Every outcome comes
   *  back: a partial send read as a success leaves somebody waiting for an
   *  instruction that never arrived. */
  agentsBroadcast: (text: string, names: string[] = []) =>
    post<{ ok: boolean; error?: string; result?: { sent: { name: string; outcome: string }[]; missing: string[]; asked: number } }>(
      "/agents/named/broadcast", { text, names }),
  /** Every named agent, newest first. `all` keeps the ones that ended, whose
   *  tabs are still on screen — a worker's tab is read after its turn. `pane`
   *  asks about one window, which is a row read rather than a board sweep. */
  namedAgents: (all = false, pane = "") => {
    const q = new URLSearchParams();
    if (all) q.set("all", "1");
    if (pane) q.set("pane", pane);
    const query = q.toString();
    return get<{ ok: boolean; error?: string; result?: { agents: NamedAgentRow[] } }>(`/agents/named${query ? `?${query}` : ""}`);
  },
  /** The tab a named agent runs in, as its own reader draws it (the same answer
   *  `agentglass-agent read` gets). A headless worker fires no hooks, so this is
   *  the only live reading of its steps. */
  agentRead: (name: string, lines = 300) =>
    post<{ ok: boolean; error?: string; result?: { name: string; state: string; text: string; exitCode?: number; exitLine?: string } }>(
      "/agents/named/read", { name, lines }),
  /** The stop the CLI gives: it ends the turn and closes the tab. A tab the app
   *  did not open is let go instead, and the answer says which happened. */
  agentStop: (name: string) =>
    post<{ ok: boolean; error?: string; result?: { name: string; killed: boolean; letGo: boolean } }>(
      "/agents/named/stop", { name }),
  seatWake: () => get<{ ok: boolean; hours: number }>("/seat/wake"),
  seatWakeSave: (hours: number) => post<{ ok: boolean; error?: string }>("/seat/wake", { hours }),
  /** Which CLI and model each worker role runs on (shared/workerRoles.ts). */
  workerRoles: () => get<{ ok: boolean; error?: string; roles: Record<string, { provider: string; model: string }>;
    providers?: { id: string; title: string; installed: boolean }[] }>("/agents/roles"),
  workerRoleSave: (role: string, provider: string, model: string) =>
    post<{ ok: boolean; error?: string; roles: Record<string, { provider: string; model: string }>;
    providers?: { id: string; title: string; installed: boolean }[] }>("/agents/roles", { role, provider, model }),
  /** The orchestration policy in force for a project, or the global one. */
  orchestration: (root?: string) =>
    get<{ ok: boolean; error?: string; scope: "project" | "global"; root?: string; overrides: string[]; policy: Policy }>(
      `/orchestration${root ? `?root=${encodeURIComponent(root)}` : ""}`),
  /** Store a whole policy (null removes a project's own). Refused for anything
   *  but the person's own window or a paired device; where the app started the
   *  server, the window proves it with the desk key, which the machine token
   *  every agent holds does not replace. */
  orchestrationSave: (policy: Policy | null, root?: string) =>
    post<{ ok: boolean; error?: string; scope?: "project" | "global"; root?: string; overrides?: string[]; policy?: Policy }>(
      "/orchestration", { root, policy }, deskHeader()),
  /** The flow in force for a project: the one it saved, or the template. */
  getFlow: (root: string) =>
    get<{ ok: boolean; error?: string; scope: "project" | "template"; root: string; flow: Flow; undo: { who: string; at: number } | null }>(`/flow?root=${encodeURIComponent(root)}`),
  /** The closed sets a flow edit is checked against, from the server that validates it. */
  flowOptions: (root: string) =>
    get<{ ok: boolean; error?: string; icons?: string[]; hues?: string[]; policyRoles?: string[]; stages?: { id: string; label: string }[] }>(`/flow/options?root=${encodeURIComponent(root)}`),
  /** Store a whole flow. The person's own window, or the project's seat when `flow.agentEdit` is on. */
  putFlow: (root: string, flow: Flow) =>
    put<{ ok: boolean; error?: string; scope?: "project" | "template"; root?: string; flow?: Flow; undo?: { who: string; at: number } | null }>(`/flow?root=${encodeURIComponent(root)}`, flow, deskHeader()),
  /** Remove a saved flow, so the project falls back to the template. */
  deleteFlow: (root: string) =>
    del<{ ok: boolean; error?: string; scope?: "project" | "template"; root?: string; flow?: Flow; undo?: { who: string; at: number } | null }>(`/flow?root=${encodeURIComponent(root)}`, deskHeader()),
  /** Put back the flow from before the last write. The person's own window only. */
  undoFlow: (root: string) =>
    post<{ ok: boolean; error?: string; scope?: "project" | "template"; root?: string; flow?: Flow; undo?: { who: string; at: number } | null; undone?: string }>(`/flow/undo?root=${encodeURIComponent(root)}`, {}, deskHeader()),
  /** Polaris: the settings in force for a project (or the global ones) and the layer each door came from. */
  polarisSettings: (root?: string) => get<SettingsAnswer | { ok: false; error: string }>(`/polaris/settings${root ? `?root=${encodeURIComponent(root)}` : ""}`),
  /** Choose a preset, flip the switch, or store a whole layer. The person's own window only. */
  polarisSettingsSave: (change: SettingsChange, root?: string) =>
    put<SettingsAnswer | { ok: false; error: string }>("/polaris/settings", { ...change, ...(root ? { root } : {}) }, deskHeader()),
  /** A verdict for each open pull request of a project; reading only. */
  polarisGithub: (root: string) => get<GithubAnswer | { ok: false; error: string }>(`/polaris/github?root=${encodeURIComponent(root)}`),
  polarisItems: (root: string) => get<ItemsAnswer | { ok: false; error: string }>(`/polaris/items?root=${encodeURIComponent(root)}`),
  /** A click on one pull request: write a beacon, dock it, ignore it, or propose a course or cleanup. */
  polarisAct: (root: string, number: number, body: ActionBody) =>
    post<ActionAnswer>(`/polaris/items/${number}/action`, { root, ...body }, deskHeader()),
  /** Type the drafted beacon into a session: the click is the send. Without a paneId the server uses the matched session when the match door says use. */
  polarisBeaconSend: (root: string, number: number, body: { reason?: string; paneId?: string } = {}) =>
    post<ActionAnswer>(`/polaris/items/${number}/beacon/send`, { root, ...body }, deskHeader()),
  /** Polaris: change the text of a draft, or throw it away. Neither sends anything. */
  polarisBeaconEdit: (root: string, number: number, body: { reason?: string; text: string }) =>
    post<ActionAnswer>(`/polaris/items/${number}/beacon/edit`, { root, ...body }, deskHeader()),
  polarisBeaconDiscard: (root: string, number: number, body: { reason?: string } = {}) =>
    post<ActionAnswer>(`/polaris/items/${number}/beacon/discard`, { root, ...body }, deskHeader()),
  /** Which rules are on and why a reading did not change one. Read when the
   *  page opens and after a save: the server settles it on events, not on a clock. */
  orchestrationState: () => get<{ ok: boolean; rules: PolicyRuleState[] }>("/orchestration/state"),
  /** Whether hooked sessions get asked what they are working on, and how
   *  often — the Lantern's one setting. */
  lanternSettings: () => get<{ ok: boolean; nudge: boolean; minutes: number; watch: boolean; watchMinutes: number; cacheTtlMinutes: number; min: number; max: number }>("/lantern/settings"),
  lanternSettingsSave: (f: { nudge?: boolean; minutes?: number; watch?: boolean; watchMinutes?: number; cacheTtlMinutes?: number }) =>
    post<{ ok: boolean; persisted?: boolean; error?: string; nudge?: boolean; minutes?: number; watch?: boolean; watchMinutes?: number; cacheTtlMinutes?: number }>("/lantern/settings", f),
  /** A ticket for the Lantern's chat — its first message composed on the
   *  server from the field as it is now — and the checkout it will run in. */
  lanternTicket: (cwd = "") =>
    post<{ ok: boolean; ticket?: string; cwd?: string; needs?: number; error?: string }>("/lantern/ticket", { cwd }),
  /** What each tmux window is being used for, by window id — the label under
   *  the strip's stable `AI0N` names. */
  clickupViews: () => get<ClickUpBoards>("/clickup/views"),
  /** Which card a mirrored ClickUp desktop notification is about, by its title.
   *  Answered from the watcher's own file, so it costs no ClickUp call. */
  clickupCardForNote: (title: string) =>
    get<{ card: { id: string; label: string } | null }>(`/clickup/card-for-note?title=${encodeURIComponent(title)}`),
  /** File a mirrored ClickUp notification against its card, so it shows in
   *  that card's activity. Idempotent by the notification's own id. */
  clickupFileNote: (n: { id: string; cardId: string; label: string; text: string; at: number }) =>
    post<{ ok: boolean }>("/clickup/card-note", n).catch(() => ({ ok: false })),
  clickupSetWrites: (on: boolean) => post<{ ok: boolean }>("/clickup/writes", { on }),
  /** How this workspace uses ClickUp (hand-off, review, field names, patterns). */
  clickupBudget: () => get<{ ok: boolean; limit: number; used: number; resetsInSec: number; known: boolean }>("/clickup/budget"),
  clickupPrefs: () => get<{ ok: boolean; prefs?: ClickUpPrefs }>("/clickup/prefs"),
  /** A partial update; a refusal comes back as `error`, with nothing saved. */
  clickupSetPrefs: (patch: DeepPartial<ClickUpPrefs>) =>
    post<{ ok: boolean; error?: string; prefs?: ClickUpPrefs }>("/clickup/prefs", patch),
  /** The board's saved filter views of one repository (`owner/name`); `saved` false = the server has never held a list for it. */
  prViews: (repo: string) => get<{ ok: boolean; views?: PrView[]; saved?: boolean }>(`/prs/views?repo=${encodeURIComponent(repo)}`),
  /** Replace the whole list; a refusal comes back as `error`, with nothing saved. */
  prSetViews: (repo: string, views: PrView[]) =>
    post<{ ok: boolean; views?: PrView[]; error?: string }>(`/prs/views?repo=${encodeURIComponent(repo)}`, { views }),
  clickupView: (id?: string, force = false, signal?: AbortSignal) =>
    get<ViewTasksResponse>(`/clickup/view?${new URLSearchParams({ ...(id ? { id } : {}), ...(force ? { force: "1" } : {}) })}`, signal),
  clickupAddView: (url: string) =>
    post<{ ok: boolean; error?: string; view?: SavedView }>("/clickup/views/add", { url }),
  clickupRemoveView: (id: string) => post<{ ok: boolean }>("/clickup/views/remove", { id }),
  /** The folder picker: the workspace's spaces, then one space's folders — the
   *  second answer already carries the lists inside each folder. */
  clickupSpaces: (fresh = false) => get<{ ok: boolean; error?: string; throttled?: boolean; unauthorised?: boolean; spaces?: ClickUpSpace[] }>(fresh ? "/clickup/spaces?fresh=1" : "/clickup/spaces"),
  /** The settings picker's spaces: this person's own first (see shared/statusSpaces.ts). */
  clickupStatusSpaces: (fresh = false) => get<{ ok: boolean; error?: string; throttled?: boolean; unauthorised?: boolean; spaces?: ClickUpSpace[]; source?: "chosen" | "tasks" | "pending" | "spaces"; note?: string }>(fresh ? "/clickup/status-spaces?fresh=1" : "/clickup/status-spaces"),
  clickupFolders: (spaceId: string) =>
    /* `folderless` marks the one entry that is not a folder: the lists sitting
       directly in the space, gathered under a single heading so this shape
       stays one shape. See clickupFolders in server/src/clickup.ts. */
    get<{ ok: boolean; error?: string; folders?: { id: string; name: string; lists: { id: string; name: string }[]; folderless?: boolean }[] }>(
      `/clickup/folders?space=${encodeURIComponent(spaceId)}`),
  /** Add a folder whole. `spaceName` is only the heading to file it under —
   *  ClickUp's folder endpoint does not repeat it and a call to learn it would
   *  buy nothing. */
  clickupAddFolder: (id: string, spaceName: string) =>
    post<{ ok: boolean; error?: string; folder?: SavedFolder }>("/clickup/folders/add", { id, spaceName }),
  clickupRemoveFolder: (id: string) => post<{ ok: boolean }>("/clickup/folders/remove", { id }),
  /** The other tabs a list has in ClickUp — its saved list views. */
  clickupListViews: (listId: string) =>
    get<{
      ok: boolean; error?: string;
      views?: { id: string; name: string }[];
      /** The ones this app cannot draw — Gantt, dashboard — as links out. */
      links?: { id: string; name: string; type: string }[];
    }>(`/clickup/list-views?list=${encodeURIComponent(listId)}`),
  /** Point a saved board at a different address. Resolves the new one before it
   *  drops the old — see replaceViewUrl. */
  clickupReplaceView: (id: string, url: string) =>
    post<{ ok: boolean; error?: string; view?: SavedView }>("/clickup/views/replace", { id, url }),
  /** One list's own statuses and fields, for a card that came from somewhere
   *  other than the board on screen. */
  clickupList: (id: string, repo?: string): Promise<ClickupListAnswer> =>
    // Not a ClickUp list id (another tracker's task carries its own in the same field): answered here, nothing sent.
    clickupListIdShape(id) ? clickupListAsk(repo ? `${repo}\n${id}` : id) : Promise.resolve({ ok: false, error: "That card's list is not a ClickUp list" }),
  /** Who can be put on a card, from the list it lives in. */
  clickupMembers: (list: string, workspace = false) =>
    get<{ ok: boolean; error?: string; members?: ListMember[] }>(workspace ? "/clickup/members?workspace=1" : `/clickup/members?list=${encodeURIComponent(list)}`),
  clickupPrs: (card: string, field: string, root: string, task = "") =>
    get<{ ok: boolean; prs: CardPr[]; error?: string }>(
      `/clickup/prs?${new URLSearchParams({ card, field, root, task })}`),
  /** Ask the server to read the search's expensive half now. Fire and forget:
   *  it answers at once and does the work behind the answer. */
  clickupWarm: (root = "") => get<{ ok: boolean }>(`/clickup/warm${root ? `?${new URLSearchParams({ root })}` : ""}`).catch(() => ({ ok: false })),
  /** `repo` names the repository the card is asked for, so the account that repo chose answers. */
  clickupFind: (q: string, repo?: string) =>
    get<{ ok: boolean; error?: string; task?: ProviderTask; asked?: string }>(`/clickup/find?${new URLSearchParams({ q, ...(repo ? { repo } : null) })}`),
  /** Merge the base into the pull request's branch in a worktree of its own, so
   *  the conflict exists somewhere it can be resolved. Writes — see the route. */
  prConflict: (root: string, number: number) =>
    post<{ ok: boolean; root?: string; conflicts?: string[]; clean?: boolean; error?: string }>("/prs/conflict", { root, number }),
  /** WHICH files would conflict, without merging anything — GitHub only ever
   *  says that a pull request conflicts, never where. Read-only: the merge
   *  happens in git's object database and the checkout is untouched. */
  prConflictFiles: (root: string, number: number, sha?: string) =>
    get<{ ok: boolean; conflicts: string[]; clean: boolean; stale?: boolean;
      /** You merged the base in here and have not pushed it — see gitwork.ts. */
      resolvedLocally?: { branch: string; ahead: number };
      /** The head the merge was tried against; GitHub's when `sha` was given. */
      headSha?: string;
      error?: string }>(
      `/prs/conflict-files?root=${encodeURIComponent(root)}&number=${number}${sha ? `&sha=${encodeURIComponent(sha)}` : ""}`),
  /** One conflicted file of that preview with its markers, read from git's
   *  object database. `noMarkers`: a modify/delete conflict has none. */
  prConflictFile: (root: string, number: number, path: string) =>
    get<ConflictFile & { noMarkers?: boolean }>(
      `/prs/conflict-file?root=${encodeURIComponent(root)}&number=${number}&path=${encodeURIComponent(path)}`),
  /** How far behind its base a pull request's branch is. Its own call: it costs
   *  about 600ms, and the detail should not wait on an offer. */
  /** The pull requests on a branch: one out of it, any number into it. By
   *  branch rather than by author — see prsForBranch. */
  prsForBranch: (root: string, branch: string) =>
    get<{ ok: boolean; repo?: string; from?: PrBranchSummary; into: PrBranchSummary[]; needsAuth?: boolean; error?: string }>(
      `/prs/for-branch?${new URLSearchParams({ root, branch })}`),
  /** The pull request that came FROM a branch, in any state: a stacked pull
   *  request's base when the board's list does not hold it. One cached `gh`
   *  call on the server; see prForHead. */
  prForHead: (root: string, branch: string) =>
    get<{ ok: boolean; pr?: { number: number; state: "OPEN" | "CLOSED" | "MERGED"; isDraft: boolean; headRefName: string; baseRefName: string; url: string } | null; needsAuth?: boolean; error?: string }>(
      `/prs/for-head?${new URLSearchParams({ root, branch })}`),
  /** Just the local half — whether your checkout is dirty, ahead, or can be
   *  fast-forwarded. Git only, no network, so it can be asked again while a
   *  pull request is open; `prBehind` holds the slow half. */
  prLocalHead: (root: string, branch: string) =>
    get<{ ok: boolean; local?: PrLocalHead }>(
      `/prs/local-head?${new URLSearchParams({ root, branch })}`),
  /** The latest run per check name for ONE pull request — the list's rollup
   *  counts a re-run's old attempt beside the new one. See prRollupStore. */
  prRollup: (root: string, number: number, force = false) =>
    get<{ ok: boolean; checks?: PrCheckRollup; all?: import("../../../shared/types.ts").PrCheck[]; sha?: string; error?: string }>(
      `/prs/rollup?${new URLSearchParams({ root, number: String(number), ...(force ? { force: "1" } : {}) })}`),
  /** One person's open pull requests: what they opened and what they were asked to review. */
  prPerson: (root: string, login: string, force = false) =>
    get<{ ok: boolean; login?: string; authored?: PrSummary[]; asked?: PrSummary[]; more?: boolean; error?: string }>(
      `/prs/person?${new URLSearchParams({ root, login, ...(force ? { force: "1" } : {}) })}`),
  /** The pull requests whose branch name carries a card key: git ls-remote on the server, one batched read. */
  prRefBranches: (root: string, key: string) =>
    get<{ ok: boolean; key?: string; branches?: string[]; rows?: PrSummary[]; error?: string }>(
      `/prs/ref-branches?${new URLSearchParams({ root, key })}`),
  /** State of the pinned pull requests (`owner/name#n`), one request for all of them. */
  prPinStates: (pins: string[]) =>
    get<{ ok: boolean; states: Record<string, PinState> }>(
      `/prs/pin-states?${new URLSearchParams({ pins: pins.join(",") })}`),
  /** The second pass (checks, size, review) for up to 24 pull requests in one request. */
  prRowDetails: (root: string, numbers: number[], finished: number[] = []) =>
    get<{ ok: boolean; rows: Record<number, Partial<PrSummary>>; error?: string }>(
      `/prs/row-details?${new URLSearchParams({ root, numbers: numbers.join(","), ...(finished.length ? { finished: finished.join(",") } : null) })}`),
  /** `force` skips the server's 60 s copy: after "Update branch", or when the
   *  person pressed Refresh. The panel's own 30 s tick does not need it. */
  /** GitHub's own status, only worth asking once a pull request has been stuck
   *  at UNKNOWN for a while. The server caches it for ten minutes. */
  prGithubStatus: () => get<{ ok: boolean; problem: GithubProblem | null }>("/prs/github-status"),
  /** One fresh read of a pull request for Unstick; `full` adds the gate's facts. */
  prUnstickLook: (root: string, number: number, full = false) =>
    get<Look>(`/prs/unstick-look?${new URLSearchParams({ root, number: String(number), ...(full ? { full: "1" } : {}) })}`),
  prBehind: (root: string, number: number, force = false) =>
    get<{ ok: boolean; behind?: number; ahead?: number; local?: PrLocalHead; refSha?: string; error?: string }>(
      `/prs/behind?${new URLSearchParams({ root, number: String(number), ...(force ? { force: "1" } : {}) })}`),
  /** Which saved board already holds this card. Local — the server answers from
   *  its cache, so this can be asked before every lookup. */
  clickupWhere: (id: string) =>
    get<{ ok: boolean; viewId?: string; task?: ProviderTask }>(`/clickup/where?id=${encodeURIComponent(id)}`),
  /** Text search across the workspace. Slow the first time by nature — see the
   *  server's own note — so the caller is expected to say so. */
  /** The one call in this file worth cancelling: it sweeps hundreds of cards
   *  and was measured at sixteen seconds on a real workspace, which is long
   *  enough to change your mind in. */
  /**
   * The same search, read as it arrives.
   *
   * One JSON object per line: `{tasks}` for each batch the server has matched,
   * then `{done, scanned}`. The whole-answer version below still exists for
   * callers that want one value; this is the one the list uses, because a
   * sweep of a real workspace takes tens of seconds and a reader should be
   * looking at the first matches long before the last page lands.
   */
  clickupSearchStream: async (
    q: string, force: boolean,
    onSome: (tasks: ProviderTask[]) => void,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; scanned?: number; error?: string; partial?: boolean; since?: number; capped?: boolean }> => {
    try {
      const r = await fetch(`${SERVER}/clickup/search/stream?q=${encodeURIComponent(q)}${force ? "&force=1" : ""}`,
        { headers: authHeaders(), signal });
      /* Cancelled by the caller — a new query while this one was in the air.
         Reporting that as a failure put "That search could not run" on screen
         while the search that replaced it was still running. */
      if (signal?.aborted) return { ok: true };
      if (!r.ok || !r.body) return { ok: false, error: `search failed (${r.status})` };
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let end: { ok: boolean; scanned?: number; error?: string; partial?: boolean; since?: number; capped?: boolean } = { ok: true };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        /* Lines, because a chunk can split one in half — and the last piece of
           `buf` is kept for the next chunk rather than parsed as if complete. */
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          try {
            const o = JSON.parse(l) as { tasks?: ProviderTask[]; done?: boolean; scanned?: number; error?: string; partial?: boolean; since?: number; capped?: boolean };
            if (o.tasks?.length) onSome(o.tasks);
            if (o.done) end = o.error ? { ok: false, error: o.error } : { ok: true, scanned: o.scanned, partial: o.partial === true, since: o.since, capped: o.capped === true };
          } catch { /* a line we cannot read is not a reason to stop reading */ }
        }
      }
      return end;
    } catch (e) {
      /* An abort is the caller's own doing; anything else is a failure. The
         signal is checked as well as the name, because what a torn-down stream
         throws differs between the browser, Bun and the packaged shell. */
      if (signal?.aborted || (e as { name?: string })?.name === "AbortError") return { ok: true };
      return { ok: false, error: "That search could not run" };
    }
  },
  clickupSearch: (q: string, force = false, signal?: AbortSignal) =>
    get<{ ok: boolean; tasks?: ProviderTask[]; scanned?: number; at?: number; error?: string; refs?: number; partial?: boolean; since?: number; capped?: boolean; more?: boolean }>(
      `/clickup/search?q=${encodeURIComponent(q)}${force ? "&force=1" : ""}`, signal),
  clickupTask: (id: string, signal?: AbortSignal) =>
    get<{ ok: boolean; error?: string } & Partial<TaskDetail>>(`/clickup/task?id=${encodeURIComponent(id)}`, signal),
  /** `user` puts somebody ELSE on the card; without it, you. */
  clickupAssign: (id: string, on: boolean, updated?: number, user?: number) =>
    post<ClickUpWrite>("/clickup/assign", { id, on, updated, ...(user != null ? { user } : null) }),
  clickupStatus: (id: string, status: string, updated?: number, repo?: string) =>
    post<ClickUpWrite>("/clickup/status", { id, status, updated, ...(repo ? { repo } : null) }),
  /**
   * Several changes to one card, as one write.
   *
   * Not three calls in a row: `updated` is the precondition, the first write
   * moves it, and the second and third were refused as "somebody changed this
   * card while you had it open" — by us.
   */
  clickupCard: (id: string, changes: { add?: number[]; rem?: number[]; status?: string; addMe?: boolean }, updated?: number, repo?: string) =>
    post<ClickUpWrite>("/clickup/card", { id, updated, ...changes, ...(repo ? { repo } : null) }),
  /** ClickUp's own flag. `null` takes it off, which is a value the picker offers. */
  clickupPriority: (id: string, priority: string | null, updated?: number) =>
    post<ClickUpWrite>("/clickup/priority", { id, priority, updated }),
  /** `kind` is the field's own type: a date's value is milliseconds and ClickUp
   *  refuses it as a string, so the caller says which it means. */
  clickupField: (id: string, field: string, value: string, kind?: string) =>
    post<ClickUpWrite>("/clickup/field", { id, field, value, kind }),
  /** Empty a custom field. Not `clickupField(id, f, "")`: a drop-down set to the
   *  empty string is a 400, and taking a choice back is its own verb. */
  clickupFieldClear: (id: string, field: string) =>
    post<ClickUpWrite>("/clickup/field/clear", { id, field }),
  /**
   * The card's own fields, in one write.
   *
   * Absent means "leave it alone" and `null` means "clear it" — the two are
   * different edits and the panel needs both, because a due date set by mistake
   * has to come off. Sprint points are `points`, which is a native field
   * (measured) rather than one of the custom ones.
   */
  clickupEdit: (
    id: string,
    patch: { name?: string; description?: string; due?: number | null; start?: number | null; points?: number | null; estimate?: number | null; archived?: boolean },
    updated?: number,
  ) => post<ClickUpWrite>("/clickup/task", { id, updated, ...patch }),
  /** A tag, by name — ClickUp has no id for them. */
  clickupTag: (id: string, tag: string, on: boolean) =>
    post<ClickUpWrite>("/clickup/tag", { id, tag, on }),
  /** Every tag the card's space has, not only the ones its board happens to
   *  use. Asked when the picker opens, and answered from the server's cache
   *  after the first card — a space is shared by every list under it. */
  clickupTags: (id: string) =>
    get<{ ok: boolean; tags?: string[]; error?: string }>(`/clickup/tags?id=${encodeURIComponent(id)}`),
  /** The sprints this card could move to, and the one it is in. Asked when the
   *  picker opens: it costs two calls and a board is read far more often than a
   *  card changes sprint. */
  /** GitHub's notification inbox. `force` skips the server's own 45s cache —
   *  what the Refresh button sends, never the poll. */
  prsInbox: (force = false) =>
    get<{ ok: boolean; items: InboxItem[]; at: number; error?: string }>(`/prs/inbox${force ? "?force=1" : ""}`),
  /** Read, unsubscribe, or mark a whole repository read. The id is the THREAD's
   *  — see ghinbox.ts — and `repo` only for the last one. */
  prsInboxAct: (body: { act: "read" | "unsubscribe" | "repo-read"; id?: string; repo?: string }) =>
    post<{ ok: boolean; error?: string }>("/prs/inbox/act", body),
  clickupSprints: (id: string) =>
    get<{ ok: boolean; error?: string; lists?: { id: string; name: string }[]; current?: { id: string; name: string } | null }>(`/clickup/sprints?id=${encodeURIComponent(id)}`),
  /** Move a card to another list. A sprint IS a list, so this is how a card
   *  changes sprint; `from` is the list it leaves, and without it the card ends
   *  up in both. */
  clickupMove: (id: string, list: string, from?: string) =>
    post<ClickUpWrite>("/clickup/move", { id, list, ...(from ? { from } : null) }),
  clickupCreate: (list: string, card: { name: string; description?: string; assignees?: number[]; priority?: string | null; points?: number | null; due?: number | null; status?: string }) =>
    post<{ ok: boolean; error?: string; unauthorised?: boolean; data?: { id: string; url: string } }>("/clickup/create", { list, ...card }),
  clickupChecklistAdd: (id: string, name: string) =>
    post<ClickUpWrite>("/clickup/checklist", { id, name }),
  clickupChecklistItemAdd: (checklist: string, name: string) =>
    post<ClickUpWrite>("/clickup/checklist/item", { checklist, name }),
  clickupChecklistCheck: (checklist: string, item: string, done: boolean) =>
    post<ClickUpWrite>("/clickup/checklist/check", { checklist, item, done }),
  /** These four take the COMMENT's id, not the card's. */
  clickupCommentEdit: (id: string, text: string) =>
    post<ClickUpWrite>("/clickup/comment/edit", { id, text }),
  clickupCommentReplies: (id: string) =>
    get<{ ok: true; data: { replies: TaskReply[] } } | { ok: false; error: string }>(`/clickup/comment/replies?id=${encodeURIComponent(id)}`),
  clickupCommentReply: (id: string, text: string) =>
    post<ClickUpWrite>("/clickup/comment/reply", { id, text }),
  clickupCommentResolve: (id: string, on: boolean) =>
    post<ClickUpWrite>("/clickup/comment/resolve", { id, on }),
  clickupCommentDelete: (id: string) =>
    post<ClickUpWrite>("/clickup/comment/delete", { id }),
  reminders: (window: "live" | "upcoming" | "history" = "live") =>
    get<RemindersResponse>(`/tasks/reminders?window=${window}`),
  remind: (body: { taskUuid?: string | null; title: string; civil: string; zone?: string; root?: string | null }) =>
    post<{ ok: boolean; reminder?: Reminder; error?: string }>("/tasks/remind", body),
  reminderAck: (id: string) => post<{ ok: boolean }>("/tasks/reminder/ack", { id }),
  reminderCancel: (id: string) => post<{ ok: boolean }>("/tasks/reminder/cancel", { id }),
  reminderSnooze: (id: string, minutes: number) => post<{ ok: boolean }>("/tasks/reminder/snooze", { id, minutes }),

  // --- github issues ---
  issuesList: (root: string, state = "open", q = "", assignee = "", signal?: AbortSignal) =>
    get<IssuesReport>(`/issues/list?root=${encodeURIComponent(root)}&state=${state}`
      + `&q=${encodeURIComponent(q)}&assignee=${encodeURIComponent(assignee)}`, signal),
  issueDetail: (root: string, number: number) =>
    get<{ ok: boolean; issue?: IssueDetail; error?: string }>(`/issues/detail?root=${encodeURIComponent(root)}&number=${number}`),
  /** The pull requests that close or mention an issue. Its own call rather than
   *  part of the detail: it is a second round trip, and the description should
   *  be on screen before it finishes. */
  issuePrs: (root: string, number: number) =>
    get<IssuePrsReport>(`/issues/prs?root=${encodeURIComponent(root)}&number=${number}`),
  /** A pasted picture, saved where a pane can be pointed at it: the answer is its path. */
  terminalImage: (data: string) => post<{ ok: boolean; file?: string; error?: string }>("/terminal/image", { data }),
  /** Hand the server a prompt and get a ticket to open a pane with. The way a
   *  terminal with no tmux starts an agent — see server/src/agentticket.ts. */
  termAgentTicket: (cwd: string, prompt: string, yolo: boolean, title: string, kind?: string) =>
    post<{ ok: boolean; ticket?: string; error?: string }>("/terminal/agent", { cwd, prompt, yolo, title, ...(kind ? { kind } : {}) }),
  /** A shell in a project the caller names, for a first terminal whose picked
   *  agent is not installed (server/src/index.ts, /terminal/open-shell). */
  openShell: (root: string) =>
    post<{ ok: boolean; pane?: string; window?: string; cwd?: string; error?: string }>("/terminal/open-shell", { root }),
  /** Flight plan: plans, their Preflight runs and the person's answers (server/src/index.ts, /flight-plan/*). */
  flightPlans: (root = "", state = "") =>
    get<{ ok: boolean; enabled?: boolean; budget?: import("./flightPilot.ts").BudgetWire; plans?: Record<string, unknown>[]; error?: string }>(`/flight-plan/plans?${new URLSearchParams({ ...(root ? { root } : {}), ...(state ? { state } : {}) })}`),
  flightPlan: (id: string) =>
    get<{ ok: boolean; plan?: Record<string, unknown>; version?: number; run?: import("./flightPlan.ts").Run | null; error?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}`),
  /** An earlier plan text: n is 1 for the first one the plan had. */
  flightPlanRevision: (id: string, n: number) =>
    get<{ ok: boolean; revision?: { n: number; planMd: string; createdAt: number; by: string }; error?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}/revisions/${n}`),
  /** A mockup the plan lists, as an address an <img> or an iframe can load. */
  flightMockupUrl: (id: string, n: number) => withToken(`${SERVER}/flight-plan/plans/${encodeURIComponent(id)}/mockups/${n}`),
  flightPlanNew: (b: { root: string; title: string; request: string; visual: boolean; size?: string; taskId?: string; as?: string }) =>
    post<{ ok: boolean; plan?: Record<string, unknown>; ticket?: string; error?: string }>("/flight-plan/plans", b),
  /** capUsd: the person's higher cap for this one run (above 0, up to 5). */
  flightPlanPreflight: (id: string, capUsd?: number) =>
    post<{ ok: boolean; run?: { id: string; state: string }; error?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}/preflight`, capUsd === undefined ? {} : { capUsd }),
  /** model: the model this Go asks for; absent means the plan's own pick. */
  flightPlanGo: (id: string, model?: string) => post<{ ok: boolean; error?: string; queued?: boolean; launchError?: string; window?: string; worktree?: string; branch?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}/go`, model ? { model } : {}),
  flightPlanNoGo: (id: string, reason: string) => post<{ ok: boolean; error?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}/no-go`, { reason }),
  flightPlanLaunch: (id: string, model?: string) =>
    post<{ ok: boolean; window?: string; worktree?: string; branch?: string; error?: string }>(`/flight-plan/plans/${encodeURIComponent(id)}/launch`, model ? { model } : {}),
  flightRuns: (root = "") => get<{ ok: boolean; runs?: import("./flightPlan.ts").Run[]; error?: string }>(`/flight-plan/runs?${new URLSearchParams(root ? { root } : {})}`),
  /** What a Preflight will run on in this project: the server resolves it from that project's Reviewer chain. */
  flightPreflightTarget: (root: string) =>
    get<{ ok: boolean; target?: PreflightTarget; error?: string }>(`/flight-plan/preflight/target?${new URLSearchParams({ root })}`),
  flightRunGo: (id: string) => post<{ ok: boolean; error?: string }>(`/flight-plan/runs/${encodeURIComponent(id)}/go`, {}),
  flightFinding: (runId: string, fid: string, action: string | null, note: string) =>
    post<{ ok: boolean; error?: string }>(`/flight-plan/runs/${encodeURIComponent(runId)}/findings/${encodeURIComponent(fid)}`, { action, note }),
  /*
   * Flight plan, who flies. The mode and hold are settings (settingAt); the budget rides on flightPlans; a question
   * lives on its plan and is answered with the words (an engine choice is its text); Hold and Resume answer
   * { ok, held }. There is no route to take a plan over: the web keeps that for the open view.
   */
  flightHold: (root: string) => post<{ ok: boolean; held?: boolean; told?: number; error?: string }>("/flight-plan/hold", { root }),
  flightResume: (root: string) => post<{ ok: boolean; held?: boolean; error?: string }>("/flight-plan/resume", { root }),
  /** A higher cap until the day (midnight) or the week (Monday) turns over; the base cap is untouched. */
  flightRaiseBudget: (usd: number, scope: "day" | "week") =>
    post<{ ok: boolean; capUsd?: number; until?: number; budget?: import("./flightPilot.ts").BudgetWire; error?: string }>("/flight-plan/budget/raise", { usd, scope }),
  flightAnswer: (planId: string, answer: string) => post<{ ok: boolean; error?: string }>(`/flight-plan/plans/${encodeURIComponent(planId)}/answer`, { answer }),
  /** One setting of the settings door at a project; a machine-wide one takes "" and ignores it. */
  settingAt: (id: string, root: string) =>
    get<{ ok: boolean; value?: unknown; scopedSet?: boolean; env?: { name: string; value: string } | null; error?: string }>(`/settings/door?id=${encodeURIComponent(id)}&root=${encodeURIComponent(root)}`),
  settingAtGlobal: (id: string) => get<{ ok: boolean; value?: unknown; flowRoles?: FlowRoleRow[]; env?: { name: string; value: string } | null; error?: string }>(`/settings/door?id=${encodeURIComponent(id)}`),
  settingAtSet: (id: string, value: unknown, root: string) =>
    post<{ ok: boolean; applied?: boolean; error?: string }>("/settings/door", { id, value, root }),
  /** Everything with a worktree still on disk, so the list can say what is in
   *  progress without asking per row. */
  issuesWork: (repo = "") => get<{ work: IssueWork[] }>(`/issues/work?repo=${encodeURIComponent(repo)}`),
  issueStart: (root: string, number: number, mode: StartMode) =>
    post<IssueStartResult>("/issues/start", { root, number, mode }),
  /** Put the worktree away. Refused while it is dirty unless `force`. */
  issueFinish: (root: string, number: number, force = false) =>
    post<IssueActionResult>("/issues/finish", { root, number, force }),
  issueClaim: (root: string, number: number, comment?: string) =>
    post<IssueActionResult>("/issues/claim", { root, number, comment }),
  issueComment: (root: string, number: number, body: string) =>
    post<IssueActionResult>("/issues/comment", { root, number, body }),
  issueState: (root: string, number: number, close: boolean) =>
    post<IssueActionResult>("/issues/state", { root, number, close }),

  // --- what this machine is doing: ports, processes, disk ---
  /** Every listening TCP socket, with the process behind the ones we own. */
  machinePorts: () => get<PortsReport>("/machine/ports"),
  /** Every process this user owns, with the ones descended from this server
   *  marked. `limit` caps only the rest of the machine — ours all come back. */
  machineResources: (limit = 40) => get<ResourceReport>(`/machine/resources?limit=${limit}`),
  /** Processes left behind, each with the origin read from its own paths:
   *  a checkout, a scratchpad or a temp wrapper. Cached server-side (sampled
   *  every few minutes); `fresh` lets the open panel ask for a newer sample. */
  machineOrphans: (fresh = false) => get<OrphanReport>(`/machine/orphans${fresh ? "?fresh=1" : ""}`),
  /** Stop ONE left-behind pid; refused unless it is flagged right now. */
  machineOrphanStop: (pid: number) => post<OrphanStopResult>("/machine/orphans/stop", { pid }),
  /** What is eating the disk and what a clean would remove (the `safe` lines).
   *  Read-only and cached; `fresh` may rescan, never faster than every 30 s. */
  machineDiskClean: (fresh = false) => get<DiskCleanReport>(`/machine/disk-clean${fresh ? "?fresh=1" : ""}`),
  /** The last scan the server kept, or null. Never starts a scan: this is what the panel asks on open. */
  machineDiskCleanKept: () => get<{ report: DiskCleanReport | null; scanning?: boolean; reading?: string | null; space?: DiskSpace | null }>("/machine/disk-clean?peek=1"),
  /** Remove the safe lines named by `ids` (all of them when omitted). Only a
   *  person's click is accepted; `dryRun` lists what would go and removes nothing.
   *  `at` is the scan on screen: the server refuses if that is not the plan it would clean. */
  machineDiskCleanRun: (ids?: string[], at?: number, dryRun = false) => post<DiskCleanRunResult>("/machine/disk-clean/run", { ids, dryRun, at }),
  /** Start the report about the kept scan (a background turn; poll the kept scan for it). Writes words only, deletes nothing. */
  machineDiskExplain: () => post<{ ok: boolean; error?: string }>("/machine/disk-clean/explain", {}),
  machineDiskExplainCancel: () => post<{ ok: boolean }>("/machine/disk-clean/explain/cancel", {}),
  /** Whether the app's memory reserve is honoured at every systemd level above it. */
  memoryReserve: () => get<MemoryReserveReport>("/machine/memory-reserve"),
  /** The person's press: set the reserve on the levels above the app (one password prompt), or take it off. */
  setMemoryReserve: (action: "apply" | "undo") => post<MemoryReserveResult>("/machine/memory-reserve", { action }),
  /** Where a checkout's disk went, one level down. A `du` walk: seconds on a
   *  repository with a node_modules, so it is asked for, never polled. */
  machineSpace: (root: string) => get<SpaceReport>(`/machine/space?root=${encodeURIComponent(root)}`),
  /** SIGTERM a process we started. Refused for anything this user does not own. */
  machineKill: (pid: number) => post<{ ok: boolean; error?: string; detail?: string }>("/machine/kill", { pid }),
  machineLocks: () => get<GitLocksReport>("/machine/locks"),
  machineProcess: (pid: number) => get<ProcDetail>(`/machine/process?pid=${pid}`),
  /** Desktop only — the server refuses this from a paired device on purpose. */
  machineEnv: (pid: number, key: string) => post<{ ok: boolean; value?: string; error?: string }>("/machine/env", { pid, key }),
  machineUnlock: (path: string) => post<{ ok: boolean; error?: string; detail?: string }>("/machine/unlock", { path }),

  // --- browsing and searching a checkout ---
  /** One file as text, for the markdown viewer. Refuses a binary rather than
   *  handing back a screenful of replacement characters — see files.ts. */
  filesRead: (root: string, rel: string, ref?: string) =>
    get<{ ok: boolean; rel: string; text: string; bytes: number; truncated?: boolean; error?: string }>(
      `/files/read?root=${encodeURIComponent(root)}&rel=${encodeURIComponent(rel)}${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`),
  /** That ref's copy of a file, written out so the editor can open it. For
   *  everything the viewer does not render — which is everything but markdown. */
  filesTemp: (root: string, rel: string, ref: string) =>
    get<{ ok: boolean; file?: string; ref?: string; error?: string }>(
      `/files/temp?root=${encodeURIComponent(root)}&rel=${encodeURIComponent(rel)}&ref=${encodeURIComponent(ref)}`),
  /** Which of these paths the working tree still has — see filesExist. */
  filesExist: (root: string, rels: string[]) =>
    get<{ ok: boolean; here: string[]; error?: string }>(
      `/files/exist?root=${encodeURIComponent(root)}${rels.map((r) => `&rel=${encodeURIComponent(r)}`).join("")}`),
  /** Every branch this repository can be searched at — local and remote.
   *  Selecting one reads the object store; nothing is ever checked out. */
  filesRefs: (root: string) =>
    get<{ ok: boolean; local: string[]; remote: string[]; head?: string; error?: string }>(
      `/files/refs?root=${encodeURIComponent(root)}`),

  // --- and searching the machine, which is not a checkout ---
  /** Where a machine search may be rooted, and a menu of places to start. */
  diskPlaces: () => get<DiskPlaces>("/disk/places"),
  /** The finder's DEVICES list, and one thing done to one of its volumes. The passphrase of an unlock is the one secret: it travels in this body and is kept nowhere. */
  volumes: () => get<VolumeList>("/finder/devices"),
  /** The Network row, and one step of connecting to a server. Credentials travel in these bodies and are kept nowhere. */
  network: () => get<NetworkList>("/finder/network"),
  remoteConnect: (uri: string) => post<RemoteStep>("/finder/remotes/connect", { uri }),
  remoteAnswer: (session: string, answer: { answers?: Record<string, string>; choice?: number }) => post<RemoteStep>("/finder/remotes/answer", { session, ...answer }),
  remoteCancel: (session: string) => post<RemoteStep>("/finder/remotes/cancel", { session }),
  volumeAct: (act: "mount" | "unmount" | "eject" | "unlock" | "lock", id: string, passphrase?: string) => post<{ ok: boolean; error?: string; mountPoint?: string }>(`/finder/devices/${act}`, passphrase === undefined ? { id } : { id, passphrase }),
  /** Files and folders under `root` whose path contains `q`. Bounded by
   *  disk.ts, not by the open project — that is the whole point of it. */
  diskFind: (root: string, q: string) =>
    get<FindReport>(`/disk/find?root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}`),

  // --- the floating bench ---
  /** This checkout's note. Empty is the normal state, not an error. */
  benchNote: (root: string) =>
    get<{ ok: boolean; text: string; at?: number; error?: string; nvim?: boolean }>(`/bench/note?root=${encodeURIComponent(root)}`),
  benchNoteSave: (root: string, text: string) =>
    post<{ ok: boolean; text: string; at?: number; error?: string }>("/bench/note", { root, text }),
  /** Which of this checkout's bench tabs still have a session on the engine. */
  /** End a bench slot's tmux session — the Lantern's tab on close. */
  benchEnd: (root: string, slot: number) => post<{ ok: boolean; ended?: boolean; error?: string }>("/bench/end", { root, slot }),
  benchLive: (root: string) =>
    get<{ ok: boolean; slots: number[]; error?: string }>(`/bench/live?root=${encodeURIComponent(root)}`),
  /** Put a file in front of you in this checkout's bench editor. `live: false`
   *  means there is no editor yet — connect the tab and one starts with it. */
  benchEdit: (root: string, path: string, line = 0, readonly = false) =>
    post<{ ok: boolean; live: boolean; error?: string }>("/bench/edit", { root, path, line, readonly }),
  /** Where this server is reachable from another device, whether one has
   *  arrived, and which firewall is the likely reason if none has. */
  remoteStatus: (fresh = false) => get<RemoteStatus>(fresh ? "/remote/status?fresh=1" : "/remote/status"),
  /** Run `tailscale serve --bg` for the person; failures carry their one fix. */
  remoteServe: () => post<ServeResult & { status: RemoteStatus }>("/remote/serve", {}),
  /** Cut one device off (or let it back in). Closes the sockets it is holding
   *  as well as refusing what it sends next; only this machine may call it. */
  remoteDevice: (address: string, blocked: boolean) =>
    post<{ ok: boolean; address?: string; blocked?: boolean; closed?: number; error?: string }>("/remote/device", { address, blocked }),

  // --- plugins. See server/src/plugins.ts and docs/PLUGINS.md. ---
  plugins: () => get<PluginsStatus>("/plugins"),
  pluginMaster: (enabled: boolean) =>
    post<{ ok: boolean; master?: boolean; error?: string }>("/plugins/master", { enabled }),
  /** A local path or a pasted git URL. No plugin code runs here — only its
   *  manifest is read. */
  pluginInstall: (source: string) =>
    post<{ ok: true; plugin: PublicPlugin } | { ok: false; error: string }>("/plugins/install", { source }),
  /** Refuses unless what is on disk now is what this call is about to
   *  approve — the caller must have shown the CURRENT manifest first. */
  pluginEnable: (name: string) =>
    post<{ ok: boolean; error?: string }>("/plugins/enable", { name }),
  pluginDisable: (name: string) =>
    post<{ ok: boolean; error?: string }>("/plugins/disable", { name }),
  /** Consent, or its revocation, to run this plugin without its box on a host
   *  that cannot build one. Revoking stops it if that consent is why it runs. */
  pluginAllowUnboxed: (name: string, allow: boolean) =>
    post<{ ok: boolean; error?: string }>("/plugins/allow-unboxed", { name, allow }),
  /** Its settings are kept for a reinstall unless `dropSettings`. */
  pluginRemove: (name: string, dropSettings = false) =>
    post<{ ok: boolean }>("/plugins/remove", { name, dropSettings }),
  /** What every enabled plugin has drawn in the panels it declared. */
  pluginPanels: (plugin?: string, panel?: string) => get<{ ok: boolean; panels: PluginPanel[] }>(
    plugin && panel ? `/plugins/panels?plugin=${encodeURIComponent(plugin)}&panel=${encodeURIComponent(panel)}` : "/plugins/panels"),
  /** A click or a submitted form, sent back to the plugin that drew it. */
  pluginAction: (plugin: string, panel: string | undefined, action: UiAction, values?: Record<string, unknown>) =>
    post<{ ok: boolean; error?: string }>("/plugins/action", { plugin, panel, action, values }),
  /** The notification diet — which kinds may notify, and on which channels.
   *  See shared/notifyPrefs.ts. */
  notifyPrefs: () => get<{ ok: boolean; prefs: NotifyPrefs }>("/notify/prefs"),
  /** The desktop's own Do Not Disturb; `supported: false` off Omarchy. */
  desktopDnd: () => get<{ ok: boolean; supported: boolean; on: boolean }>("/notify/dnd"),
  setDesktopDnd: (on: boolean) => post<{ ok: boolean; supported: boolean; on: boolean }>("/notify/dnd", { on }),
  setNotifyPrefs: (prefs: NotifyPrefs) => post<{ ok: boolean; prefs: NotifyPrefs }>("/notify/prefs", prefs),
  /** Which repositories a review plugin may read the authoring session of
   *  (`plugins.sessionReads.repos`), and the ones the app has a checkout of to pick from. */
  sessionReads: () => get<{ ok: boolean; repos: string[]; known: string[] }>("/plugins/session-reads"),
  setSessionReads: (repos: string[]) => post<{ ok: boolean; repos: string[] }>("/plugins/session-reads", { repos }),
  /** Read marks every device on this server shares. See marksSync.ts. */
  getMarks: (kind?: MarkKind, since?: number) => {
    const q = new URLSearchParams();
    if (kind) q.set("kind", kind);
    if (since) q.set("since", String(since));
    const qs = q.toString();
    return get<{ marks: MarkRow[]; now: number }>(qs ? `/marks?${qs}` : "/marks");
  },
  postMarks: (ops: MarkOp[]) => post<{ ok: boolean; changed?: MarkRow[]; error?: string; needs?: string }>("/marks", { ops }),
  pluginSettings: (name: string) =>
    get<{ ok: boolean; fields: Field[]; values: Record<string, unknown>; set?: string[]; error?: string }>(`/plugins/settings?name=${encodeURIComponent(name)}`),
  pluginSettingsSave: (name: string, values: Record<string, unknown>) =>
    post<{ ok: boolean; values?: Record<string, unknown>; set?: string[]; error?: string }>("/plugins/settings", { name, values }),
  /** Runs and notes plugins wrote on one pull request. Local only. */
  pluginPrNotes: (repo: string, number: number) =>
    get<PluginPrNotes>(`/plugins/pr-notes?repo=${encodeURIComponent(repo)}&number=${number}`),
  /** What each pull request's notes add up to: one read for a whole board.
   *  `heads` is the list's own head per pull request, so `stale` is answered here. */
  pluginPrNotesSummary: (repo: string, heads: Record<number, string>) =>
    get<{ ok: boolean; prs: PrNotesSummary[] }>(`/plugins/pr-notes/summary?repo=${encodeURIComponent(repo)}${Object.keys(heads).length ? `&heads=${Object.entries(heads).map(([n, h]) => `${n}:${h}`).join(",")}` : ""}`),
  pluginNoteStatus: (plugin: string, id: string, status: NoteStatus) =>
    post<{ ok: boolean; error?: string }>("/plugins/pr-notes/status", { plugin, id, status }),
  /** Answer a finding: a reply, a status, or both in one request. A reply stays on this machine. */
  pluginNoteReply: (plugin: string, id: string, body: { status?: NoteStatus; reply: { text: string } }) =>
    post<{ ok: boolean; error?: string; status?: NoteStatus; replies?: NoteReply[] }>("/plugins/pr-notes/status", { plugin, id, ...body }),
  /** Publish review: read-only. Builds the comment and finds the one it would edit. */
  pluginPublishPreview: (body: PublishBody) => post<PublishPreview>("/plugins/pr-notes/publish-preview", body),
  /** Publish review: the person's click. One plain comment, created or edited. */
  pluginPublish: (body: PublishBody) => post<{ ok: boolean; error?: string; url?: string; edited?: boolean }>("/plugins/pr-notes/publish", body),
  /** Approve run / Skip on a run that waits for the person's OK. */
  pluginRunDecision: (plugin: string, id: string, decision: "approve" | "skip") =>
    post<{ ok: boolean; error?: string }>("/plugins/pr-run-decision", { plugin, id, decision }),
  /** A button the plugin declared on its findings. */
  pluginNoteAction: (plugin: string, id: string, noteId: string) =>
    post<{ ok: boolean; error?: string }>("/plugins/pr-note-action", { plugin, id, noteId }),
  pluginPrOpen: (repo: string, number: number) =>
    post<{ ok: boolean }>("/plugins/pr-open", { repo, number }),
  pluginPrAction: (plugin: string, id: string, repo: string, number: number) =>
    post<{ ok: boolean; error?: string }>("/plugins/pr-action", { plugin, id, repo, number }),
  /** Updates an install from where it came from: a git install re-clones its
   *  ref, a market install re-reads the catalogue and installs what it lists
   *  now. Same review gate as a fresh install: an update that changes the
   *  declaration loses its approval rather than re-enabling itself. `update`
   *  says what happened, including "already at the listed version". */
  pluginUpdate: (name: string) =>
    post<{ ok: true; plugin: PublicPlugin; update: PluginUpdateReport } | { ok: false; error: string }>("/plugins/update", { name }),
  /** Fetched fresh, never cached — a stale list read as live is the one
   *  thing this must not do. `ok: false` covers an unreachable or malformed
   *  catalogue equally; the caller shows the error either way. */
  pluginCatalogueFetch: (url: string, signal?: AbortSignal) =>
    get<{ ok: true; catalogue: Catalogue } | { ok: false; error: string }>(`/plugins/catalogue?url=${encodeURIComponent(url)}`, signal),
  pluginInstallFromCatalogue: (catalogueUrl: string, pluginId: string) =>
    post<{ ok: true; plugin: PublicPlugin } | { ok: false; error: string }>(
      "/plugins/install-from-catalogue", { catalogueUrl, pluginId }),

  // --- pairing a device: the machine's half. See server/src/pairing.ts.
  //
  // Every one of these is refused unless it comes from loopback *and* carries
  // the machine's token, because the three things they do — start an
  // invitation, read the code, accept a request — are the three that have to
  // happen where the user is sitting.

  /** Start an invitation: a ticket for the QR and a code for the screen. */
  pairTicket: () => post<{ ok: boolean; id?: string; code?: string; expiresAt?: number; error?: string }>("/pair/ticket", {}),
  /** Close one early — when the pane is shut, or a fresh code is asked for. */
  pairCancel: (ticket: string) => post<{ ok: boolean }>("/pair/cancel", { ticket }),
  /** The live invitation, the requests waiting on a decision, and what is
   *  already paired — one poll, because the pane shows all three at once. */
  pairState: (ticket: string) => get<PairState>(`/pair/state?ticket=${encodeURIComponent(ticket)}`),
  pairAccept: (ticket: string, scope: DeviceScope) =>
    post<{ ok: boolean; device?: PairedDevice; error?: string }>("/pair/accept", { ticket, scope }, deskHeader()),
  pairReject: (ticket: string) => post<{ ok: boolean }>("/pair/reject", { ticket }),
  /** Revoke one device's credential and close what it is holding. */
  pairForget: (id: string) => post<{ ok: boolean; closed?: number; error?: string }>("/pair/forget", { id }),

  /** Which agent CLIs are on this machine, and whether any is reporting. */
  agents: () => get<{ agents: AgentProbe[] }>("/agents"),
  /** What this machine has of each engine. `fresh` is Recheck: true skips the server's cache, an id rechecks that engine only. */
  engines: (fresh: boolean | string = false) => get<EnginesReport>(fresh === true ? "/engines?fresh=1" : fresh ? `/engines?fresh=${encodeURIComponent(fresh)}` : "/engines"),
  /** The first run's facts: whether it is finished, what this machine already has. */
  setupState: () => get<SetupState>("/setup/state"),
  /** Step 4's folder read: every repository in it, with the branch each is on. */
  setupRepos: (path: string) => get<SetupRepos>(`/setup/repos?path=${encodeURIComponent(path)}`),
  /** One search for the Finder: start it, poll it, or stop it. */
  setupScanStart: () => post<SetupScan>("/setup/scan", {}),
  setupScan: (id: string) => get<SetupScan>(`/setup/scan?id=${encodeURIComponent(id)}`),
  setupScanStop: (id: string) => post<SetupScan>("/setup/scan/stop", { id }),
  /** The one-line test: a real turn, so only ever on a click. */
  testEngine: (engine: string) => post<{ ok: boolean; ms: number; error?: string }>("/engines/test", { engine }),
  /** Wire one — and only the one asked for. */
  agentConnect: (id: string, undo = false) =>
    post<{ ok: boolean; detail?: string; error?: string; agents?: AgentProbe[] }>("/agents/connect", { id, undo }),

  /** Spending limits, and where each stands right now. */
  budgets: () => get<{ budgets: Budget[]; status: BudgetStatus[]; models: string[] }>("/budgets"),
  /** Replace the whole set — a budget row has no identity to address a partial
   *  update at, since two can differ only by a limit being typed. */
  budgetsSet: (budgets: Budget[]) =>
    post<{ ok: boolean; persisted?: boolean; error?: string; budgets?: Budget[]; status?: BudgetStatus[] }>(
      "/budgets/set", { budgets }),

  updateStatus: () => get<UpdateStatus>("/update/status"),
  // The tag is optional because the automatic modal wants "whatever this build
  // came from", while About asks for a named release — the update it is about
  // to install, say, which is not the one running.
  updateNotes: (tag?: string) => get<ReleaseNotes>(`/update/notes${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`),
  updateRun: () => post<{ ok: boolean; error?: string }>("/update/run", {}),
  updateLog: () => get<{ ok: boolean; text: string; steps?: string }>("/update/log"),
  reportRaw: () => get<Record<string, string>>("/update/report-raw"),
  // Claude Code hook wiring (#187): read state, and turn it on/off by writing
  // ~/.claude/settings.json server-side (idempotent, backed up first).
  hooksStatus: () => get<HookSetupStatus>("/hooks/status"),
  hooksInstall: () => post<HookSetupResult>("/hooks/install", {}),
  /** The gate hook — held tool calls — on or off. A switch of its own: the
   *  forwarder above may never stop a tool call, and this one exists to. */
  hooksGate: (on: boolean) => post<HookSetupResult>("/hooks/gate", { on }),
  hooksUninstall: () => post<HookSetupResult>("/hooks/uninstall", {}),
  dockerInspect: (id: string) => get<{ ok: boolean; env: string[]; config: string; error?: string }>(`/docker/inspect?id=${encodeURIComponent(id)}`),
  dockerTop: (id: string) => get<{ ok: boolean; text: string; error?: string }>(`/docker/top?id=${encodeURIComponent(id)}`),
  // --- pull requests (gh-backed) ---
  prCapability: (force = false) => get<{ available: boolean; authed: boolean; login?: string; reason?: string }>(`/prs/capability${force ? "?force=1" : ""}`),
  /** Emoji on anything: the body, a comment, a review, a line comment. `nodeId`
   *  is the GraphQL id, and `on:false` takes the reaction back off. */
  prReactTo: (root: string, nodeId: string, content: string, on: boolean) =>
    post<PrActionResult>("/prs/react", { root, nodeId, content, on }),
  /** Which files moved between two commits of this pull request, asked of the LOCAL
   *  clone — see filesSince for why GitHub's compare endpoint is not the source. */
  prFilesSince: (root: string, from: string, to: string) =>
    get<{ ok: boolean; paths?: string[]; missing?: string; error?: string }>(
      `/prs/files-since?${new URLSearchParams({ root, from, to })}`),
  /** The repository's CODEOWNERS, read from the checkout rather than from GitHub —
   *  so it answers on a branch that changed it before that change is merged. */
  /** The sentences you write over and over on other people's pull requests. */
  savedReplies: () => get<{ ok: boolean; replies?: { id: string; title: string; text: string }[] }>("/saved-replies"),
  saveReply: (r: { id?: string; title: string; text: string }) =>
    post<{ ok: boolean; error?: string; replies?: { id: string; title: string; text: string }[] }>("/saved-replies/save", r),
  removeReply: (id: string) =>
    post<{ ok: boolean; replies?: { id: string; title: string; text: string }[] }>("/saved-replies/remove", { id }),
  prCodeowners: (root: string, signal?: AbortSignal) =>
    get<{ ok: boolean; path?: string; rules?: { pattern: string; owners: string[] }[]; error?: string }>(
      `/prs/codeowners?${new URLSearchParams({ root })}`, signal),
  prEditComment: (root: string, nodeId: string, body: string, kind: "issue" | "review" = "issue") =>
    post<PrActionResult>("/prs/comment-edit", { root, nodeId, body, kind }),
  /** Fold a comment away, or put it back. Not a delete: GitHub keeps it, records the
   *  reason, and anybody can unfold it — see hideComment. */
  prHideComment: (root: string, nodeId: string, on: boolean, reason = "OUTDATED") =>
    post<PrActionResult>("/prs/comment-hide", { root, nodeId, on, reason }),
  prDeleteComment: (root: string, nodeId: string, kind: "issue" | "review" = "issue") =>
    post<PrActionResult>("/prs/comment-delete", { root, nodeId, kind }),
  /** GitHub's own viewed tick, so it survives leaving the panel. */
  prFileViewed: (root: string, prNodeId: string, path: string, viewed: boolean) =>
    post<PrActionResult>("/prs/file-viewed", { root, prNodeId, path, viewed }),
  prAssignees: (root: string, number: number, add: string[], remove: string[]) =>
    post<PrActionResult>("/prs/assignees", { root, number, add, remove }),
  prMilestone: (root: string, number: number, title: string) =>
    post<PrActionResult>("/prs/milestone", { root, number, title }),
  prList: (root: string, filter: "mine" | "review" | "all", state: "open" | "closed" | "all" = "open", force = false, after?: string, q?: string) =>
    get<PrListResponse>(`/prs/list?root=${encodeURIComponent(root)}&filter=${filter}&state=${state}${force ? "&force=1" : ""}${after ? `&after=${encodeURIComponent(after)}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`).then((r) => { publishListChecks(r.repo, r.prs); return r; }),
  /** Apply a suggested change: reads the file, splices the lines, commits. */
  prApplySuggestion: (root: string, number: number, a: { path: string; startLine?: number; line: number; suggestion: string; author?: string }) =>
    post<PrActionResult>("/prs/apply-suggestion", { root, number, ...a }),
  /** A slice of a file at one side — for expanding diff context, and for the
   *  bytes of a binary the diff cannot carry. */
  prFileSlice: (root: string, number: number, path: string, side: "LEFT" | "RIGHT", from?: number, to?: number) =>
    get<{ ok: boolean; lines?: string[]; start?: number; total?: number; binary?: boolean; url?: string; error?: string }>(
      `/prs/file-slice?root=${encodeURIComponent(root)}&number=${number}&path=${encodeURIComponent(path)}&side=${side}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`),
  /** What the facet menus can offer — from the repository, not the page. */
  prFacets: (root: string, projects: string[] = [], signal?: AbortSignal) =>
    get<{ ok: boolean; data?: { authors: string[]; assignees: string[]; labels: { name: string; color: string }[]; milestones: string[]; bases: string[] }; error?: string }>(
      `/prs/facets?root=${encodeURIComponent(root)}${projects.length ? `&projects=${encodeURIComponent(projects.join(","))}` : ""}`, signal),
  /** Who `@` can complete to, and which issues `#` can. */
  prMentions: (root: string, signal?: AbortSignal) =>
    get<{ ok: boolean; data?: { users: string[]; issues: { number: number; title: string }[] }; error?: string }>(
      `/prs/mentions?root=${encodeURIComponent(root)}`, signal),
  /** One line comment, posted on its own — no review, no verdict. */
  prLineComment: (root: string, number: number, c: { path: string; line: number; startLine?: number; side?: "LEFT" | "RIGHT"; body: string }) =>
    post<PrActionResult>("/prs/line-comment", { root, number, ...c }),
  /** One CI job's log, read in the app instead of sending you to a browser. */
  prJobLog: (root: string, job: string) =>
    get<{ ok: boolean; text?: string; truncated?: boolean; error?: string }>(
      `/prs/job-log?root=${encodeURIComponent(root)}&job=${encodeURIComponent(job)}`),
  prCheckJobs: (root: string, number: number) =>
    get<{ ok: boolean; jobs?: PrCheckJob[]; error?: string }>(
      `/prs/check-jobs?root=${encodeURIComponent(root)}&number=${number}`),
  /** The failing part of one failed check: tests, excerpts, or why there are none. Lazy: only when a check is opened. */
  prCheckFailures: (root: string, job: string, hints: { attempt?: number; step?: string } = {}, force = false) =>
    get<CheckFailures>(
      `/prs/check-failures?root=${encodeURIComponent(root)}&job=${encodeURIComponent(job)}${hints.attempt ? `&attempt=${hints.attempt}` : ""}${hints.step ? `&step=${encodeURIComponent(hints.step)}` : ""}${force ? "&force=1" : ""}`),
  /** The CI view's failing tests. Without `refresh` a table read; with it a capped backfill that reads failed runs from GitHub. */
  prFailingTests: (root: string, refresh = false) =>
    get<FailingTests | { ok: false; error: string }>(`/prs/failing-tests?root=${encodeURIComponent(root)}${refresh ? "&refresh=1" : ""}`),
  /** What was already read of these jobs' failures. The cache only: no request to GitHub. */
  prCheckFailuresCached: (root: string, jobs: string[]) =>
    get<{ ok: boolean; summaries?: Record<string, CheckFailureSummary>; error?: string }>(
      `/prs/check-failures-cached?root=${encodeURIComponent(root)}&jobs=${encodeURIComponent(jobs.join(","))}`),
  /** "Check on base": which two commits, whether both are here, and how the command would be boxed. Reads only. */
  prCheckOnBasePlan: (root: string, number: number) =>
    get<CheckOnBasePlan | { ok: false; error: string }>(`/prs/check-on-base/plan?root=${encodeURIComponent(root)}&number=${number}`),
  /** Run the command the person confirmed on the two commits and the sandbox they were shown; the server refuses anything else. */
  prCheckOnBaseStart: (root: string, number: number, command: string, plan: CheckOnBasePlan, allowNoSandbox: boolean) =>
    post<{ ok: true; id: string } | { ok: false; error: string }>("/prs/check-on-base", { root, number, command, baseSha: plan.base.sha, headSha: plan.head.sha, sandbox: plan.sandbox, allowNoSandbox }),
  prCheckOnBaseStatus: (id: string) => get<CheckOnBaseStatus>(`/prs/check-on-base/status?id=${encodeURIComponent(id)}`),
  prCheckOnBaseCancel: (id: string) => post<{ ok: boolean }>("/prs/check-on-base/cancel", { id }),
  /** Re-run everything, only the failures, or a single job. */
  prRerunJobs: (root: string, what: "all" | "failed" | "job", id: string) =>
    post<PrActionResult>("/prs/rerun-jobs", { root, what, id }),
  /** Exact totals for every saved view, in one request. */
  prCounts: (root: string, state: "open" | "closed" | "all") =>
    get<{ ok: boolean; counts?: { review: number; mine: number; failing: number; ready: number; all: number }; error?: string }>(
      `/prs/counts?root=${encodeURIComponent(root)}&state=${state}`),
  /** What this project's agents have spent, by branch and by checkout. One
   *  request for the whole repository — the board looks each row up in it. */
  prSpend: (root: string) => get<RepoSpend>(`/prs/spend?root=${encodeURIComponent(root)}`),
  /** Every check of this repository against its own history — local, no GitHub call. */
  prCheckMetrics: (root: string) =>
    get<{ ok: boolean; repo?: string; checks?: CheckMetric[]; error?: string }>(`/prs/check-metrics?root=${encodeURIComponent(root)}`),
  /** Which checkout on this machine is `owner/name` — so a link to a pull
   *  request in another project opens instead of landing nowhere. */
  prLocate: (repo: string) =>
    get<{ ok: boolean; root?: string; error?: string }>(`/prs/locate?repo=${encodeURIComponent(repo)}`),
  /** A GitHub repository with no checkout: found, or why not. Cached 60 s on the server; `fresh` skips that. */
  ghRepoLookup: (repo: string, fresh = false) =>
    get<LookupAnswer>(`/gh/repo-lookup?repo=${encodeURIComponent(repo)}${fresh ? "&fresh=1" : ""}`),
  prDetail: (root: string, number: number, force = false) =>
    get<{ ok: boolean; detail?: PrDetail; error?: string; stale?: boolean }>(`/prs/detail?root=${encodeURIComponent(root)}&number=${number}${force ? "&force=1" : ""}`),
  prReviewComment: (root: string, id: number) =>
    get<{ ok: boolean; comment?: { path: string; line: number | null; originalLine: number | null; inReplyToId: number | null }; error?: string }>(`/prs/review-comment?root=${encodeURIComponent(root)}&id=${id}`),
  prDiff: (root: string, number: number, force = false) =>
    get<{ ok: boolean; text?: string; error?: string }>(`/prs/diff?root=${encodeURIComponent(root)}&number=${number}${force ? "&force=1" : ""}`),
  /** Images in a PR body go through the server, which attaches the gh token —
   *  GitHub's own attachment URLs 404 without it. This is an `<img src>`, a
   *  navigation the browser can't put an auth header on, so the shared secret
   *  rides as ?token= (see withToken) — omit it and every avatar 401s when a
   *  token is configured. */
  prAssetUrl: (raw: string) => withToken(`${SERVER}/prs/asset?url=${encodeURIComponent(raw)}`),
  /** Which agent CLIs this machine has — for a choice of successor. */
  agentKinds: () => get<{ ok: boolean; agents: { id: string; title: string; installed: boolean }[] }>("/terminal/agents"),
  /** A session's conversation, summarised into a brief and seated as another agent's first message. */
  agentHandoff: (session: string, kind: string, cwd?: string) =>
    post<{ ok: boolean; ticket?: string; cwd?: string; kind?: string; title?: string; error?: string }>("/agents/handoff", { session, kind, cwd }),
  /** Scheduled agent starts — see server/src/agentschedule.ts. */
  agentSchedules: () => get<{ ok: boolean; result?: { schedules: import("../components/LanternSchedule.tsx").AgentSchedule[] } }>("/agents/schedule"),
  agentSchedule: (f: { name: string; cwd: string; when: string; prompt?: string; yolo?: boolean; kind?: string }) =>
    post<{ ok: boolean; error?: string; result?: { schedule: import("../components/LanternSchedule.tsx").AgentSchedule } }>("/agents/schedule", f),
  agentUnschedule: (id: string) => post<{ ok: boolean; error?: string }>("/agents/schedule/cancel", { id }),
  /** The checkouts the open project allows an agent to be seated in. */
  agentCheckouts: () => get<{ allowed?: string[] }>("/understudy/work/ask"),
  /** The nudge line for a pull request; `send` posts it down the alerts' webhook too. */
  prNudge: (root: string, number: number, send: boolean) =>
    post<{ ok: boolean; text?: string; channel?: boolean; sent?: boolean; error?: string }>("/prs/nudge", { root, number, send }),
  prReview: (root: string, number: number, verb: "approve" | "request_changes" | "comment", body: string) =>
    post<PrActionResult>("/prs/review", { root, number, verb, body }),
  /** A verdict plus every line comment queued while reading the diff, in one
   *  request — GitHub's "pending review", which arrives as one notification
   *  instead of a scatter. */
  prReviewWith: (root: string, number: number, verb: "approve" | "request_changes" | "comment", body: string,
    comments: { path: string; line: number; startLine?: number; side?: "LEFT" | "RIGHT"; startSide?: "LEFT" | "RIGHT"; body: string }[]) =>
    post<PrActionResult>("/prs/review-with", { root, number, verb, body, comments }),
  prComment: (root: string, number: number, body: string) => post<PrActionResult>("/prs/comment", { root, number, body }),
  prReply: (root: string, number: number, commentId: number, body: string) => post<PrActionResult>("/prs/reply", { root, number, commentId, body }),
  prSetThreadResolved: (root: string, threadId: string, resolved: boolean) => post<PrActionResult>("/prs/thread-resolved", { root, threadId, resolved }),
  prReact: (root: string, commentId: number, content = "+1") => post<PrActionResult>("/prs/react", { root, commentId, content }),
  prEdit: (root: string, number: number, patch: { title?: string; body?: string; base?: string }) => post<PrActionResult>("/prs/edit", { root, number, ...patch }),
  prLabels: (root: string, number: number, add: string[], remove: string[]) => post<PrActionResult>("/prs/labels", { root, number, add, remove }),
  /** A pull request's version of a file, written to a temp copy so it can be
   *  opened. The working tree holds whatever branch you have out, which for
   *  somebody else's pull request is a different file wearing the same path. */
  prFileTemp: (root: string, number: number, path: string) =>
    post<{ ok: boolean; file?: string; sha?: string; error?: string }>("/prs/file-temp", { root, number, path }),
  prReviewers: (root: string, number: number, add: string[], remove: string[]) => post<PrActionResult>("/prs/reviewers", { root, number, add, remove }),
  prDraft: (root: string, number: number, draft: boolean) => post<PrActionResult>("/prs/draft", { root, number, draft }),
  /** `syncLocal` asks the server to fast-forward this machine's copy of the
   *  branch afterwards, when that is safe — see PrLocalHead. */
  prUpdateBranch: (root: string, number: number, syncLocal = false) =>
    post<PrActionResult>("/prs/update-branch", { root, number, syncLocal }),
  prRerun: (root: string, number: number) => post<PrActionResult>("/prs/rerun", { root, number }),
  /** Workflow runs GitHub holds for a maintainer's approval (shared/heldRuns.ts). */
  prHeldRuns: (root: string, number: number) =>
    get<{ ok: boolean; runs: { id: number; name: string }[]; error?: string }>(`/prs/held-runs?${new URLSearchParams({ root, number: String(number) })}`),
  /** "Approve workflows to run". The server takes only a person's click, and only on the head the panel showed. */
  prApproveRuns: (root: string, number: number, headSha: string) => post<PrActionResult>("/prs/approve-runs", { root, number, headSha }),
  /** "Tell me when this PR's CI does X" — the rules live on the server, see
   *  server/src/prNotifyWatch.ts. */
  prWatches: () => get<PrWatchState & { ok: boolean }>("/prs/notify-watch"),
  prWatchAdd: (root: string, number: number, title: string, rule: PrWatchRule) =>
    post<{ ok: boolean; error?: string }>("/prs/notify-watch/add", { root, number, title, rule }),
  /** Fires decided while no client was connected, oldest first; acknowledge each once shown. */
  prWatchPending: () => get<{ ok: boolean; fires: PrWatchFire[] }>("/prs/notify-watch/pending"),
  prWatchAck: (seq: number) => post<{ ok: boolean }>("/prs/notify-watch/ack", { seq }),
  prWatchRemove: (id: string) => post<{ ok: boolean }>("/prs/notify-watch/remove", { id }),
  /** The board's bulk "Tell me when…": each PR ends with exactly its `rules` card rules; `prev` sent back is the Undo. */
  prWatchSetMany: (root: string, items: PrWatchSetItem[]) =>
    post<{ ok: boolean; prev: PrWatchSetItem[]; skipped?: number[]; failed?: number[]; error?: string }>("/prs/notify-watch/set-many", { root, items }),
  /** The notifications the person asked for: the ones still waiting, and the last few for the audit. */
  askedAlerts: () => get<{ ok: boolean; open: AskedAlert[] }>("/alerts/asked"),
  askedAudit: () => get<{ ok: boolean; audit: AskedAlert[] }>("/alerts/asked/audit"),
  askedSeen: (id: string) => post<{ ok: boolean }>("/alerts/asked/seen", { id }),
  askedClose: (id: string, acted: boolean) => post<{ ok: boolean }>("/alerts/asked/close", { id, acted }),
  askedOsFailed: (id: string, reason: string) => post<{ ok: boolean }>("/alerts/asked/os-failed", { id, reason }),
  prWatchApply: (root: string, number: number, title: string) =>
    post<{ ok: boolean; applied: number; error?: string }>("/prs/notify-watch/apply", { root, number, title }),
  prWatchPreset: (root: string, rules: PrWatchRule[], auto: boolean) =>
    post<{ ok: boolean; error?: string }>("/prs/notify-watch/default", { root, rules, auto }),
  prMerge: (root: string, number: number, method: "squash" | "merge" | "rebase", opts: { deleteBranch?: boolean; auto?: boolean; headSha?: string; subject?: string; body?: string; disableAuto?: boolean }) =>
    post<PrActionResult>("/prs/merge", { root, number, method, ...opts }),
  prClose: (root: string, number: number, reopen = false) => post<PrActionResult>("/prs/close", { root, number, reopen }),
  /** The person's merge lock (shared/mergeLock.ts). Reads are open; the writes are refused to agents by the server. */
  mergeLocks: (root: string) => get<{ ok: boolean; locks?: MergeLockRow[]; error?: string }>(`/prs/merge-locks?root=${encodeURIComponent(root)}`),
  mergeLock: (root: string, number: number) =>
    get<{ ok: boolean; lock: MergeLock | null; state: MergeLockState | null; log: { verb: string; detail: string; who: string; at: number }[]; error?: string }>(`/prs/merge-lock?root=${encodeURIComponent(root)}&number=${number}`),
  mergeLockSet: (root: string, number: number, lock: { until: number | null; items: { id?: string; text: string; done: boolean }[]; note: string; afterPr: number | null }) =>
    post<MergeLockWrite>("/prs/merge-lock", { root, number, ...lock }),
  mergeLockTick: (root: string, number: number, itemId: string, done: boolean) => post<MergeLockWrite>("/prs/merge-lock/tick", { root, number, itemId, done }),
  mergeLockUnlock: (root: string, number: number, confirm: string) => post<MergeLockWrite>("/prs/merge-lock/unlock", { root, number, confirm }),
  /** Unstick's two writes. The server re-checks each against a fresh read. */
  prUnstickClose: (root: string, number: number) => post<PrActionResult>("/prs/unstick-close", { root, number }),
  prUnstickReopen: (root: string, number: number) => post<PrActionResult>("/prs/unstick-reopen", { root, number }),
  /** The prompt to review a PR with Claude, and the directory to run it in.
   *  Reads only: no fetch, no checkout, nothing left behind. */
  /** The line comments GitHub is holding in your unsubmitted review, so the
   *  Review tab can show a review you started in the browser instead of
   *  claiming nothing is queued. */
  /** A note on a ClickUp card's activity. `assignee` is what makes it arrive:
   *  an `@Name` inside the text is plain text and notifies nobody. */
  clickupComment: (id: string, text: string, assignee?: number, repo?: string) =>
    post<{ ok: boolean; error?: string; unauthorised?: boolean }>("/clickup/comment", { id, text, ...(assignee != null ? { assignee } : null), ...(repo ? { repo } : null) }),
  /** Whether the agent on this machine can post to Slack — see slackreach.ts. */
  notifyReach: () => get<{ ok: boolean; slack: boolean }>("/notify/reach"),
  prPendingReview: (root: string, number: number) =>
    post<{ ok: boolean; id: string | null; comments: { path: string; line: number | null; startLine: number | null; body: string; url: string }[] }>("/prs/pending-review", { root, number }),
  /** `recipe` is which entry of the Review menu; empty means "the one this pull
   *  request calls for". `card` is the tracker id the panel already worked out
   *  from the branch — the server has no ClickUp reader, and the prompt that
   *  checks a card against its diff needs the id. */
  prReviewPrompt: (root: string, number: number, recipe = "", card = "") =>
    post<{ ok: boolean; cwd?: string; prompt?: string; branch?: string; error?: string }>("/prs/review-prompt", { root, number, recipe, card }),
  /** The Review menu itself: built-ins with the user's edits already laid over
   *  them, in menu order. */
  /** The mode and deny list every terminal the app opens starts its agent with. */
  launchPermissions: () => get<{ ok: boolean } & LaunchPermissions>("/launch-permissions"),
  launchPermissionsSave: (p: { mode?: LaunchMode; deny?: string }) =>
    post<{ ok: boolean; error?: string } & LaunchPermissions>("/launch-permissions", p),
  /** Each engine's flags per permission mode: the built-in ones and the person's own over them. */
  launchFlags: () => get<{ ok: boolean; overrides: Record<string, Record<string, string[]>>; builtin: Record<string, Record<string, string[]>> }>("/launch-flags"),
  launchFlagsSave: (kind: string, modes: Record<string, string>) =>
    post<{ ok: boolean; error?: string; overrides: Record<string, Record<string, string[]>> }>("/launch-flags", { kind, modes }),
  /** Every server setting the settings door holds, with its value (the Agents page reads its own five from it). */
  settingsDoor: () => get<{ ok: boolean; settings: { id: string; value?: unknown }[] }>("/settings/door"),
  /** The person's own change to one of them, from Settings: applied at once. */
  settingsDoorSet: (id: string, value: unknown) =>
    post<{ ok: boolean; applied?: boolean; error?: string }>("/settings/door", { id, value }),
  /** Guide grants: one agent may guide the person on their own tab, on one site, for two hours. */
  guideGrants: () => get<GuideGrantsReply>("/browser/guide-grants"),
  addGuideGrant: (agent: string, site: string) => post<GuideGrantsReply>("/browser/guide-grants", { agent, site }),
  dropGuideGrant: (id: string) => post<GuideGrantsReply>("/browser/guide-grants/drop", { id }),
  /** Whether paired phones raise their own notification for a watch or a card (`phone.alerts`). */
  phoneAlerts: () => get<{ ok: boolean; value?: unknown }>("/settings/door?id=phone.alerts"),
  /** Whether this server started the terminal relay, and whether its environment decided that ("1" or "0") instead of the stored choice. */
  relayState: () => get<{ relayEnabled?: boolean; relayHeld?: "1" | "0" | null }>("/health"),
  /** What agents asked to change and wait for the person on (the settings door). */
  settingsRequests: () => get<{ ok: boolean; requests: SettingRequestView[] }>("/settings/requests", undefined, deskHeader()),
  /** What the automatic cleanup after a merge is doing and has done (server/src/cleanupAuto.ts), newest first. */
  cleanupAuto: () => get<{ ok: boolean; entries: AutoEntry[]; queued?: number }>("/cleanup/auto"),
  /** The dry-run plan for one pull request of a repository (docs/CLEANUP.md). Read-only; a 4xx/5xx rejects with the route in the message. */
  cleanupPlan: (repo: string, pr: number) => get<{ ok: boolean; plan?: CleanupPlan; error?: string }>(`/cleanup/plan?repo=${encodeURIComponent(repo)}&pr=${pr}`),
  /** Runs the plan the person read. A person's run needs no card; the answer is the report, or { ok:false, error } when refused. */
  cleanupRun: (repo: string, pr: number, planId: string, exclude: string[], confirmNotMerged: boolean) =>
    post<Partial<CleanupReport> & { ok: boolean; error?: string }>("/cleanup/run", { repo, pr, planId, exclude, confirmNotMerged }),
  /** Which of these finished PRs left anything on this machine: the server's local inventory, one row each, no gh. */
  cleanupInventory: (repo: string, prs: { pr: number; branch: string }[]) =>
    get<{ ok: boolean; rows?: ({ pr: number; items?: number; bytes?: number; groups?: { group: string; items: number; bytes: number }[]; unknown?: boolean; blocked?: string })[]; error?: string }>(`/cleanup/inventory?repo=${encodeURIComponent(repo)}${prs.map((x) => `&p=${encodeURIComponent(`${x.pr}:${x.branch}`)}`).join("")}`),
  /** The Docker build cache every project shares (not one PR's leftover): its reclaimable size, and the prune. Person-only on the server. */
  cleanupBuildCache: () => get<{ ok: boolean; reclaimableBytes?: number; totalBytes?: number; error?: string }>("/cleanup/build-cache"),
  cleanupBuildCachePrune: () => post<{ ok: boolean; freedBytes?: number; remainingBytes?: number; error?: string }>("/cleanup/build-cache/prune", {}),
  /** Puts back the briefs an automatic run moved to archive/ (the toast's Undo). */
  cleanupUndoBriefs: (repo: string, pr: number) =>
    post<{ ok: boolean; restored?: string[]; refused?: string[]; error?: string }>("/cleanup/undo-briefs", { repo, pr }),
  /** The person's answer: carries the desk key (deskGate.ts), as only the person may give it. */
  settingsRequestDecide: (id: string, approve: boolean, bulk = false) =>
    post<{ ok: boolean; applied?: boolean; error?: string }>("/settings/requests/decide", { id, approve, ...(bulk ? { bulk: true } : {}) }),
  /** The person's own switch, written from Settings: an agent cannot set it on any route. */
  agentsChangeWithoutAsking: () => get<{ ok: boolean; trusted: boolean }>("/settings/door"),
  agentsChangeWithoutAskingSave: (on: boolean) =>
    post<{ ok: boolean; error?: string }>("/settings/door", { id: "agents.changeWithoutAsking", value: on }),
  prPrompts: () => get<ReviewRecipesResponse>("/pr-prompts"),
  prPromptSave: (r: ReviewRecipe) =>
    post<{ ok: boolean; recipe?: ReviewRecipe; error?: string }>("/pr-prompts/save", r as unknown as Record<string, unknown>),
  prPromptRemove: (id: string) => post<{ ok: boolean }>("/pr-prompts/remove", { id }),
  /** The conflict button's ask and the model the conflict deserves. The server
   *  works out the project from the worktree. */
  prConflictPrompt: (b: { worktree: string; files: string[]; number?: number; repo?: string; branch?: string; base?: string; title?: string }) =>
    post<{ ok: boolean; skill?: string; ask?: string; model?: string; effort?: string; why?: string; error?: string }>("/pr-prompts/conflict", b),
  /** Put a built-in back the way it shipped, deleted or merely reworded. */
  prPromptReset: (id: string) => post<{ ok: boolean; recipe?: ReviewRecipe }>("/pr-prompts/reset", { id }),
  /** Where a local branch lives on the web. A live branch resolves to its tree
   *  with no network at all; a gone one resolves to the PR it came from. */
  prCommitDiff: (root: string, sha: string) =>
    get<{ ok: boolean; text?: string; error?: string }>(`/prs/commit-diff?root=${encodeURIComponent(root)}&sha=${encodeURIComponent(sha)}`),
  prBranchUrl: (root: string, branch: string, gone: boolean) =>
    get<{ ok: boolean; url?: string; kind?: "tree" | "pr"; error?: string }>(
      `/prs/branch-url?root=${encodeURIComponent(root)}&branch=${encodeURIComponent(branch)}&gone=${gone ? "true" : "false"}`),

  // --- in-browser terminal: ready-to-run project commands (make + scripts) ---
  terminalCommands: (root: string) => get<TerminalCommands>(`/terminal/commands?root=${encodeURIComponent(root)}`),
  dockerStart: (id: string) => post<DockerActionResult>("/docker/start", { id }),
  dockerStop: (id: string) => post<DockerActionResult>("/docker/stop", { id }),
  dockerRestart: (id: string) => post<DockerActionResult>("/docker/restart", { id }),
  /** Resume a paused container; `dockerStart` refuses one. */
  dockerUnpause: (id: string) => post<DockerActionResult>("/docker/unpause", { id }),
  dockerRm: (id: string) => post<DockerActionResult>("/docker/rm", { id }),

};

// In demo mode every call resolves against the fabricated dataset — no server.
/**
 * A field for the demo's Lantern, shaped like a real afternoon: two stopped
 * on you, three working, a few idle — every fact a kind the server records
 * (see SessionFacts / GitFacts), none of it real.
 */
function demoLanternField(): import("../components/LanternView.tsx").LanternRow[] {
  const now = Date.now();
  const m = (n: number) => now - n * 60_000;
  return [
    { name: "orbit-1042 export retries", from: "seen", state: "waiting", paneId: "%12", session: "d1", worktree: "/home/you/code/orbit-wt/orbit-1042", branch: "feat/orbit-1042", landed: false, landedInto: "main",
      needsYou: { kind: "permission", why: "Claude needs your permission to use Bash: bun test src/export", since: m(7) }, saidAt: m(7), doing: "reproducing the failing export before the fix",
      facts: { model: "claude-opus-5", tools: 412, errors: 3, turns: 96, cost: 41.2, startedAt: m(190), lastSeen: m(7), lastTool: { name: "Bash", what: "Run the export suite against the fixture", at: m(7) }, lastAsk: { text: "Reproduce first, then fix the retry that drops the last page", at: m(60) }, permissionMode: "acceptEdits" },
      git: { dirty: 4, ahead: 2, lastCommit: { subject: "test(export): pin the dropped last page", at: m(25) }, at: now } },
    { name: "PR #166 review", from: "seen", state: "waiting", paneId: "%9", session: "d2", worktree: "/home/you/code/orbit", branch: "main", landed: true, landedInto: "main",
      needsYou: { kind: "input", why: "Claude is waiting for your input", since: m(31) }, saidAt: m(31),
      facts: { model: "claude-fable-5-1", tools: 58, errors: 0, turns: 14, cost: 6.8, startedAt: m(80), lastSeen: m(31), lastTool: { name: "Read", what: "src/billing/invoice.ts", at: m(33) }, lastAsk: { text: "Review #166 for the double-charge path only", at: m(78) }, permissionMode: "default" },
      git: { dirty: 0, ahead: 0, lastCommit: { subject: "Merge pull request #165 from orbit/feat/plans", at: m(400) }, at: now } },
    { name: "the deputy", from: "seen", state: "working", doing: "clone: retention sweep for the audit tables", worktree: "/home/you/code/orbit-wt/clone-1", branch: "clone/retention-sweep", landed: false, landedInto: "main", startedAt: m(12), paneId: "%21",
      facts: { model: "claude-sonnet-5", tools: 133, errors: 1, turns: 22, cost: 3.9, startedAt: m(12), lastSeen: m(0), lastTool: { name: "Edit", what: "server/src/db.ts", at: m(0) }, permissionMode: "bypassPermissions" },
      git: { dirty: 2, ahead: 1, lastCommit: { subject: "feat(db): sweep audit rows past ninety days", at: m(3) }, at: now } },
    { name: "orbit-1039 calendar sync", from: "said", state: "working", doing: "wiring the webhook retry with backoff", saidAt: m(2), paneId: "%14", session: "d4", worktree: "/home/you/code/orbit-wt/orbit-1039", branch: "feat/orbit-1039", landed: false, landedInto: "main",
      facts: { model: "claude-opus-5", tools: 980, errors: 12, turns: 240, cost: 118.4, startedAt: m(600), lastSeen: m(1), lastTool: { name: "Bash", what: "Run the webhook tests with the retry fixture", at: m(1) }, lastAsk: { text: "Backoff must cap at five minutes and log every attempt", at: m(40) }, permissionMode: "bypassPermissions" },
      git: { dirty: 9, ahead: 7, lastCommit: { subject: "feat(calendar): retry the webhook with capped backoff", at: m(9) }, at: now } },
    { name: "Find out why the search is slow", from: "seen", state: "working", paneId: "%3", session: "d5", worktree: "/home/you/code/orbit", branch: "main", landed: true, landedInto: "main", saidAt: m(0),
      facts: { model: "claude-fable-5-1", tools: 2389, errors: 1, turns: 42, cost: 589.9, startedAt: m(3000), lastSeen: m(0), lastTool: { name: "Grep", what: "indexOf\\(|search\\(", at: m(0) }, lastAsk: { text: "Why does the search reindex on every keystroke?", at: m(4) }, permissionMode: "bypassPermissions" },
      git: { dirty: 0, ahead: 0, lastCommit: { subject: "Merge pull request #165 from orbit/feat/plans", at: m(400) }, at: now } },
    { name: "heartbeat-retry-circuit-breaker", from: "seen", state: "idle", paneId: "%16", session: "d6", worktree: "/home/you/code/orbit", branch: "main", saidAt: m(140),
      facts: { model: "claude-opus-5", tools: 1911, errors: 61, turns: 1299, cost: 174.2, startedAt: m(4000), lastSeen: m(140), lastTool: { name: "mcp__plugin_engram_engram__mem_save", what: "Heartbeat retry: the breaker opens after three misses", at: m(140) }, lastAsk: { text: "PR #17972 — VR agents can appear twice in the roster", at: m(200) } },
      git: { dirty: 0, ahead: 0, at: now } },
    { name: "deployment", from: "seen", state: "idle", paneId: "%25", session: "d7", worktree: "/home/you/code/orbit", branch: "main", saidAt: m(300),
      facts: { model: "claude-sonnet-5", tools: 105, errors: 0, turns: 113, cost: 17.2, startedAt: m(900), lastSeen: m(300), lastTool: { name: "Bash", what: "Tail the deploy log until the health check passes", at: m(300) } },
      git: { dirty: 0, ahead: 0, at: now } },
    { name: "orchestrator-orbit", role: "orchestrator", chairOf: "/home/you/code/orbit", from: "seen", state: "working", paneId: "%40", session: "d8", worktree: "/home/you/code/orbit", branch: "main", saidAt: m(1), doing: "assigning the export fixes",
      facts: { model: "claude-sonnet-5", tools: 61, errors: 0, turns: 18, cost: 4.4, startedAt: m(140), lastSeen: m(1), lastTool: { name: "Bash", what: "Open a builder for the retry fix", at: m(1) } },
      git: { dirty: 0, ahead: 0, at: now } },
    { name: "builder-export-retry", under: "/home/you/code/orbit", startedBy: { engine: "opencode", model: "big-pickle", rule: "Night hours", position: 1 }, from: "seen", state: "working", paneId: "%41", worktree: "/home/you/code/orbit-wt/orbit-1042", branch: "feat/orbit-1042", saidAt: m(0), doing: "the retry keeps the last page",
      facts: { model: "big-pickle", tools: 38, errors: 0, turns: 9, cost: 0, startedAt: m(20), lastSeen: m(0), lastTool: { name: "Edit", what: "server/src/export.ts", at: m(0) } },
      git: { dirty: 3, ahead: 1, at: now } },
    { name: "scout-invoice-paths", under: "/home/you/code/orbit", startedBy: { engine: "claude", model: "haiku", rule: "base", position: 0 }, from: "seen", state: "idle", paneId: "%42", worktree: "/home/you/code/orbit", branch: "main", saidAt: m(12),
      facts: { model: "claude-haiku-5", tools: 21, errors: 0, turns: 4, cost: 0.2, startedAt: m(30), lastSeen: m(12), lastTool: { name: "Grep", what: "invoice.total", at: m(12) } },
      git: { dirty: 0, ahead: 0, at: now } },
    { name: "builder-calendar-docs", under: "/home/you/code/orbit", startedBy: { engine: "claude", model: "sonnet", rule: "base", position: 0 }, from: "seen", state: "waiting", paneId: "%43", worktree: "/home/you/code/orbit-wt/orbit-1051", branch: "feat/orbit-1051",
      needsYou: { kind: "permission", why: "Claude needs your permission to use Bash: bun run docs", since: m(4) }, saidAt: m(4),
      facts: { model: "claude-sonnet-5", tools: 17, errors: 0, turns: 5, cost: 0.9, startedAt: m(25), lastSeen: m(4) },
      git: { dirty: 1, ahead: 0, at: now } },
    { name: "builder-old-retention", orphaned: true, startedBy: { engine: "claude", model: "sonnet", rule: "base", position: 0 }, from: "seen", state: "working", paneId: "%44", worktree: "/home/you/code/orbit-wt/orbit-0998", branch: "feat/orbit-0998", saidAt: m(3), doing: "pruning rows past ninety days",
      facts: { model: "claude-sonnet-5", tools: 54, errors: 1, turns: 12, cost: 2.1, startedAt: m(60), lastSeen: m(3) },
      git: { dirty: 2, ahead: 1, at: now } },
    { name: "cards-to-work", from: "said", state: "idle", doing: "queued: the three returned cards", saidAt: m(95), paneId: "%13", session: "d8", worktree: "/home/you/code/orbit-wt/cards", branch: "chore/cards-to-work", landed: false, landedInto: "main", left: "branch chore/cards-to-work, 2 commits",
      facts: { model: "claude-opus-5", tools: 77, errors: 0, turns: 30, cost: 9.1, startedAt: m(500), lastSeen: m(95) },
      git: { dirty: 0, ahead: 2, lastCommit: { subject: "chore(cards): take the three returned ones", at: m(96) }, at: now } },
  ];
}

const demoApi: typeof realApi = {
  recent: () => D(demo.recent()),
  // The demo is a showcase of the whole fleet, so it is never scoped.
  projects: () => D({ projects: [], scanning: false, workspace: null, workspaces: [] as string[] }),
  // No tmux behind a demo build, so there is never a pane to point at — which
  // lands the panel on the sentence it already has for that case.
  agentPanes: () => D({ ok: false, reason: "not in the demo", panes: [] as AgentPane[] }),
  paneDirs: () => D({ ok: true, pane: null, dirs: [] as string[], agent: "" }),
  paneDirsAll: (_w: string) => D({ ok: true, panes: [] as { pane: string; active: boolean; dirs: string[]; agent?: string }[] }),
  agentSessions: (_root: string) => D({ ok: true, sessions: [] as AgentSessionRow[] }),
  focusPane: (_p: { sessionId: string; windowId: string; paneId: string }) => D({ ok: false, error: "not in the demo" }),
  manifestSummary: () => D({ ok: true, status: 200, answer: { projects: [] } as ManifestSummary, error: "" }),
  manifestProject: () => D({ ok: false, status: 0, answer: null, error: "the demo reads no checkout" }),
  manifestSign: () => D({ ok: false, error: "the demo keeps no verdicts" } as ManifestWrite),
  manifestStart: () => D({ ok: false, error: "the demo has no start line" } as ManifestStartWrite),
  stats: (windowMs: number, provider?: string) => D(demo.stats(windowMs, provider)),
  usageDaily: (days = 90) => D(demo.usageDaily(days)),
  sessions: (_limit?: number, provider?: string) => D(demo.sessions(provider)),
  filterOptions: () => D(demo.filterOptions()),
  exportUrl: (fmt: "csv" | "json", kind: "events" | "daily" = "events") =>
    kind === "daily" ? demo.dailyExportUri(fmt) : demo.eventsExportUri(fmt),
  skillsExportUrl: () => demo.skillsExportUri(),
  providerUsage: () => D(demo.providerUsage() as ProviderUsage[]),
  usageAccounts: () => D({ ok: true, providers: [] as AccountsOut[] }),
  usageOpens: () => D({ since: "", opens: [] } as UsageOpens),
  accountSwitch: () => D({ ok: false, error: "the demo has no accounts" }),
  accountManage: () => D({ ok: false, error: "the demo has no accounts" }),
  refreshCodexUsage: () => D({ ok: false, error: "not available in the demo" }),
  refreshOpenCodeUsage: () => D((demo.providerUsage() as ProviderUsage[]).find((r) => r.provider === "opencode")!),
  openCodeDetail: () => D({ ok: true, detail: null }),
  openCodeKey: () => D({ ok: true, set: false }),
  ownAccounts: () => D<OwnAccountsRead>({ ok: true, accounts: [], sources: {} }),
  ownAccountAdd: (_p: string, _l: string, _s?: string) => D<OwnAccountsWrite>({ ok: false, error: "Not in the demo." }),
  ownAccountRemove: (_p: string, _i: string) => D<OwnAccountsWrite>({ ok: false, error: "Not in the demo." }),
  setOpenCodeKey: () => D({ ok: false, error: "not available in the demo" }),
  clearOpenCodeKey: () => D({ ok: false, error: "not available in the demo" }),
  claimPaceAlerts: (_alertAt: number) => D({ ok: true, fired: 0 }),
  skills: () => D(demo.skills()),
  changes: () => D(demo.changes()),
  session: (id: string) => D(demo.session(id)),
  // Nothing spawns anything in the demo, so nothing is ever mid-turn.
  insights: () => D(demo.insights()),
  // The demo has no processes and no checkouts to share anything between.
  collisions: () => D({ collisions: [] as Collision[] }),
  gatePending: () => D(demo.gatePending()),
  gateHistory: () => D({ gates: [] as GateRecord[] }),
  actions: () => D(demo.actions()),
  gateDecide: (id: string) => D(demo.gateDecide(id)),
  gitStatus: (_paths: string[]) => D(demo.gitStatus()),
  gitCommit: (_payload: { root: string; files: string[]; title: string; body: string }) => D(demo.gitCommit()),
  gitAmend: (_payload: { root: string; files: string[]; title: string; body: string }) => D(demo.gitCommit()),
  walkthrough: (files: WalkthroughInputFile[]) => D(demo.walkthrough(files)),
  setWorkspace: (_root: string | null) => D({ ok: false, workspace: null, persisted: false, error: "unavailable in the demo" }),
  setWorkspaces: (_roots: string[]) => D({ ok: false, workspaces: [] as string[], persisted: false, error: "unavailable in the demo" }),
  setProjectRoot: (_path: string, _added: boolean) => D({ ok: false, roots: [] as string[], persisted: false, error: "unavailable in the demo" }),
  // The demo has no filesystem to browse, so completion is simply always empty.
  fsComplete: (_prefix: string) => D({ base: "", entries: [], truncated: false }),
  fsPrecheck: (_path: string) => D({ path: "", exists: false, repos: 0, sample: [] } as FolderPrecheck),
  cloneProject: (_url: string, _parent: string) => D({ ok: false, error: "unavailable in the demo" }),
  newProject: (_name: string, _parent: string) => D({ ok: false, error: "unavailable in the demo" }),
  gitCapability: () => D({ available: true } as GitCapability),
  dbNotice: () => D(null as DbNotice | null),
  // The demo runs no local processes, so it has nothing to probe. The catalog
  // is still the honest thing to show: it is what the real app would check.
  dependencies: (_force = false) => D({
    platform: "demo",
    deps: DEPS.map((d) => ({ ...d, status: "unsupported" as const, detail: "the demo runs no local processes, so nothing here is probed" })),
  } as DepsResponse),
  logDigest: () => D({ since: 0, total: 0, groups: [], crashLoops: [], spikes: [], quiet: true } as LogDigest),
  gitRepos: () => D(demo.gitRepos()),
  gitRepo: (_root: string) => D({ repo: null as GitRepoRef | null }),
  browserPlaces: () => D({ ok: true, places: [] as ImportedPlace[] }),
  browserPlaceCount: () => D({ ok: true, total: 0, bookmarks: 0, sources: [] as string[] }),
  saveBrowserPlaces: (_s: string, _p: ImportedPlace[]) => D({ ok: false, error: "not available in the demo" }),
  forgetBrowserPlaces: () => D({ ok: true, total: 0 }),
  recordVisit: (_url: string, _title: string) => D({ ok: true }),
  saveScratchImage: (_d: string, _n: string) => D({ ok: false, error: "not available in the demo" }),
  // The demo's repos come with the folders they sit in, so its picker shows a
  // list rather than the first-run "add a folder".
  gitReposAll: (_scan = false) => {
    const r = demo.gitRepos();
    return D({ ...r, roots: [...new Set(r.repos.map((x) => x.root.replace(/\/[^/]+$/, "")))] });
  },
  browserUseStatus: () => D({
    cli: { state: "missing" as const, path: "", target: null },
    skill: { state: "unshipped" as const, path: "", shipped: null },
    windows: 0, desktop: false,
  }),
  browserUseInstall: () => D({ ok: false, error: "unavailable in the demo" }),
  browserManager: (_client: string, _on: boolean) => D({ ok: true, lanes: [] as string[] }),
  browserLanes: () => D({ ok: true, lanes: [] as LaneRow[] }),
  browserReady: (_client: string, _on: boolean, _lanes?: string[]) => D({ ok: true }),
  guideEvent: (_ev: { tab: string; event: string; visit?: number; url?: string }) => D({ ok: false, error: "demo" }),
  browserResult: (_r: { client?: string; id: string; ok: boolean; value?: unknown; error?: string; diagnosis?: unknown }) => D({ ok: true, known: false }),
  controlResult: (_r: { rid: string } & UiReply) => D({ ok: true, known: false }),
  hideProject: (_path: string, _hidden: boolean) => D({ ok: false, hidden: [] as string[], persisted: false, error: "unavailable in the demo" }),
  gitTree: (root: string) => D(demo.gitTree(root)),
  // There is no git behind a demo build, so the Diff view lands on its own
  // "nothing uncommitted anywhere" rather than on an error.
  gitChangeRows: () => D({ rows: [] as ChangeRow[], truncated: 0 }),
  gitFileDiff: (root: string, path: string) =>
    D({ key: `${root}\0${path}`, sig: "", hunks: [], truncated: false, binary: false }),
  gitStage: (_root: string, _paths: string[]) => D(demo.gitActionUnavailable()),
  gitUnstage: (_root: string, _paths: string[]) => D(demo.gitActionUnavailable()),
  gitStageAll: (_root: string) => D(demo.gitActionUnavailable()),
  gitUnstageAll: (_root: string) => D(demo.gitActionUnavailable()),
  gitDiscard: (_root: string, _paths: string[]) => D(demo.gitActionUnavailable()),
  gitScanStaged: (_root: string, _paths: string[]) => D<SecretScanReport>({ status: "error", findings: [] }),
  gitCommitStaged: (_root: string, _title: string, _body: string) => D(demo.gitActionUnavailable()),
  gitPush: (_root: string) => D(demo.gitActionUnavailable()),
  gitPull: (_root: string) => D(demo.gitActionUnavailable()),
  gitReflogEnable: (_root: string) => D(demo.gitActionUnavailable()),
  gitFetch: (_root: string, _remote?: string) => D(demo.gitActionUnavailable()),
  gitBranches: (_root: string) => D(demo.gitBranches()),
  // The demo has no real repo behind it; empty lists render as "none yet"
  // rather than as an error, which is the right shape for a showcase.
  gitRemotes: (_root: string) => D({ remotes: [] as GitRemote[] }),
  gitRemoteBranches: (_root: string, _remote: string) => D({ ok: true, remote: "", branches: [] as GitRemoteBranch[] }),
  gitTrackRemote: (_root: string, _ref: string, _switchTo: boolean) => D(demo.gitActionUnavailable()),
  gitTags: (_root: string) => D({ tags: [] as GitTag[] }),
  gitTagsOrigin: (_root: string) => D({ tags: [] as GitTagOrigin[] }),
  gitStashFiles: (_root: string, _hash: string) => D({ files: [] as GitStashFile[] }),
  gitReflog: (_root: string) => D({ entries: [] as GitReflogEntry[], reflogOff: false }),
  gitRepoStats: (_root: string, _days?: number) => D({ days: 30, commitsPerDay: 0, contributors: [], filesTouched: 0, linesChanged: 0, topContributors: [], hotspots: [], churn: [] } as RepoStats),
  gitLastFetch: (_root: string) => D(null as GitLastFetch | null),
  gitRangeCounts: (_root: string) => D({ tags: [], root: 0 } as GitRangeCounts),
  gitChangelog: (_root: string, _from?: string, _to?: string) => D({ from: "", to: "", sections: [] } as Changelog),
  gitSubmodules: (_root: string) => D({ submodules: [] as GitSubmodule[] }),
  gitSubmoduleAdd: (_root: string, _url: string, _path: string) => D(demo.gitActionUnavailable()),
  gitSubmoduleUpdate: (_root: string, _path?: string) => D(demo.gitActionUnavailable()),
  gitSubmoduleSync: (_root: string, _path?: string) => D(demo.gitActionUnavailable()),
  gitSubmoduleDeinit: (_root: string, _path: string) => D(demo.gitActionUnavailable()),
  gitSubmoduleRemove: (_root: string, _path: string) => D(demo.gitActionUnavailable()),
  gitBlame: (_root: string, _path: string, _ref?: string) => D({ ok: false, error: "not available in the demo" }),
  gitFileHistory: (_root: string, _path: string) => D({ ok: false, error: "not available in the demo" }),
  gitBisectStatus: (_root: string) => D({ ok: true, bisecting: false }),
  gitBisectStart: (_root: string, _bad: string, _good: string) => D(demo.gitActionUnavailable()),
  gitBisectMark: (_root: string, _mark: "good" | "bad") => D(demo.gitActionUnavailable()),
  gitBisectReset: (_root: string) => D(demo.gitActionUnavailable()),
  gitTagCreate: (_root: string, _name: string, _opts: { annotated?: boolean; message?: string; signed?: boolean; target?: string }) => D(demo.gitActionUnavailable()),
  gitTagDelete: (_root: string, _name: string) => D(demo.gitActionUnavailable()),
  gitTagPush: (_root: string, _name: string, _remote?: string) => D(demo.gitActionUnavailable()),
  gitTagDeleteRemote: (_root: string, _name: string, _remote?: string) => D(demo.gitActionUnavailable()),
  gitCommandLog: (_since?: number) => D({ entries: [] as GitLogEntry[] }),
  editorCapability: () => D({ hasNvim: false, editor: null as string | null }),
  editorTarget: (_path: string) => D({ running: false, hasNvim: false }),
  filesMeasure: (_p: string) => D({ ok: false }),
  editorWhere: (_i: string) => D({ ok: false }),
  editorOpen: (_path: string, _line: number) => D({ ok: false, error: "no editor in the demo" }),
  gitBranchOnlyHere: (_root: string, _name: string) => D(null),
  gitLog: (_root: string, _limit?: number) => D(demo.gitLog()),
  gitCommitDiff: (_root: string, hash: string) => D(demo.gitCommitDiff(hash)),
  gitRefs: (_root: string) => D({ ok: true, refs: ["main", "origin/main"] as string[] }),
  gitSnapshots: (_root: string) => D({ ok: true, snapshots: [] as { sha: string; ref: string; time: string; label: string }[] }),
  gitSnapshotCreate: (_root: string, _label?: string) => D(demo.gitActionUnavailable()),
  gitSnapshotRestore: (_root: string, _sha: string) => D(demo.gitActionUnavailable()),
  gitSnapshotDelete: (_root: string, _sha: string) => D(demo.gitActionUnavailable()),
  gitProtectedBranches: (_root: string) => D({ ok: true, branches: ["main", "master"] as string[] }),
  gitProtectedBranchesSet: (_root: string, _names: string[]) => D(demo.gitActionUnavailable()),
  gitStashes: (_root: string) => D(demo.gitStashes()),
  gitTidy: (_root: string) => D({ root: "", base: "main", findings: [], error: "not available in the demo" }),
  gitCheckout: (_root: string, _name: string) => D(demo.gitActionUnavailable()),
  gitBranchCreate: (_root: string, _name: string, _from?: string) => D(demo.gitActionUnavailable()),
  gitBranchDelete: (_root: string, _name: string, _force: boolean) => D(demo.gitActionUnavailable()),
  gitStashPush: (_root: string, _message: string) => D(demo.gitActionUnavailable()),
  gitStashApply: (_root: string, _index: number) => D(demo.gitActionUnavailable()),
  gitStashPop: (_root: string, _index: number) => D(demo.gitActionUnavailable()),
  gitStashDrop: (_root: string, _index: number) => D(demo.gitActionUnavailable()),
  gitStashRename: (_root: string, _index: number, _message: string) => D(demo.gitActionUnavailable()),
  gitStashToBranch: (_root: string, _index: number, _branch: string) => D(demo.gitActionUnavailable()),
  gitStashPartial: (_root: string, _paths: string[], _keepIndex?: boolean) => D(demo.gitActionUnavailable()),
  gitStashApplyOverwrite: (_root: string, _index: number) => D(demo.gitActionUnavailable()),
  gitStashPutBack: (_root: string) => D(demo.gitActionUnavailable()),
  gitApplyHunk: (_root: string, _path: string, _staged: boolean, _action: "stage" | "unstage" | "discard", _hunk: DiffHunk) => D(demo.gitActionUnavailable()),
  gitConflictBlocks: (_root: string, _path: string) => D({ ok: false, blocks: [] as ConflictBlock[], error: "not available in the demo" }),
  gitResolveBlocks: (_root: string, _path: string, _choices: BlockChoice[], _stamp?: string) => D(demo.gitActionUnavailable()),
  gitMergeSession: (_root: string) => D({ ok: true, op: "", files: [], left: [], mine: [] } as MergeSessionView),
  gitReopenConflict: (_root: string, _path: string, _confirm: boolean) => D(demo.gitActionUnavailable()),
  gitConflictFile: (_root: string, _path: string) => D({ ok: false, segments: [], blocks: [], lines: 0, stamp: "", error: "not available in the demo" } as ConflictFile),
  gitMergeInfo: (_root: string) => D({ ok: true, state: "clean", ours: null, theirs: null } as MergeInfo),
  gitGraph: (_root: string, _limit?: number, _scope?: "head" | "all") => D({ ...demo.gitGraph(), scope: "head" as const, branch: "main" }),
  gitWorktrees: (_root: string) => D(demo.gitWorktrees()),
  gitMerge: (_root: string, _name: string) => D(demo.gitActionUnavailable()),
  gitRebase: (_root: string, _name: string) => D(demo.gitActionUnavailable()),
  gitBranchRename: (_root: string, _name: string, _to: string) => D(demo.gitActionUnavailable()),
  gitReset: (_root: string, _ref: string, _mode: "soft" | "mixed" | "hard", _force?: boolean) => D(demo.gitActionUnavailable()),
  gitWorktreeAdd: (_root: string, _path: string, _branch: string, _newBranch: boolean, _startPoint?: string) => D(demo.gitActionUnavailable()),
  gitSyncBase: (_root: string, _base?: string) => D(demo.gitActionUnavailable()),
  gitSetBase: (_root: string, _branch: string, _base: string | null) => D(demo.gitActionUnavailable()),
  gitBaseCandidates: (_root: string) => D({ ok: true, refs: [] }),
  gitConflicts: (_root: string) => D({ ok: true, state: "clean", files: [] }),
  gitResolve: (_root: string, _paths: string[], _side: "ours" | "theirs") => D(demo.gitActionUnavailable()),
  gitMergeAbort: (_root: string) => D(demo.gitActionUnavailable()),
  gitUndoMerge: (_root: string) => D(demo.gitActionUnavailable()),
  gitMergeContinue: (_root: string, _anyway?: boolean) => D(demo.gitActionUnavailable()),
  gitCherryPick: (_root: string, _hashes: string[], _noCommit?: boolean) => D(demo.gitActionUnavailable()),
  gitCherryPickContinue: (_root: string) => D(demo.gitActionUnavailable()),
  gitCherryPickAbort: (_root: string) => D(demo.gitActionUnavailable()),
  gitRevert: (_root: string, _hash: string) => D(demo.gitActionUnavailable()),
  gitAmendStaged: (_root: string, _title: string, _body: string) => D(demo.gitActionUnavailable()),
  gitAmendInfo: (_root: string) => D(demo.gitActionUnavailable()),
  gitSquash: (_root: string, _oldest: string, _newest: string) => D(demo.gitActionUnavailable()),
  gitRebaseSteps: (_root: string, _base: string) => D(demo.gitActionUnavailable()),
  gitRebaseRun: (_root: string, _base: string, _steps: { action: string; hash: string; subject: string; newMessage?: string }[]) => D(demo.gitActionUnavailable()),
  gitCompare: (_root: string, _base: string, _other: string) => D(demo.gitActionUnavailable()),
  gitWorktreeRemove: (_root: string, _path: string, _force: boolean) => D(demo.gitActionUnavailable()),
  gitWorktreeUnlock: (_root: string, _path: string) => D(demo.gitActionUnavailable()),
  gitWorktreeLeftovers: (_root: string, _paths: string[]) => D({ leftovers: [] as WorktreeLeftovers[] }),
  gitWorktreeRescue: (_root: string, _path: string, _paths: string[]) => D(demo.gitActionUnavailable()),
  gitWorktreeChown: (_root: string, _path: string) => D(demo.gitActionUnavailable()),
  dockerCapability: () => D({ available: true, version: "27.0.3" } as DockerCapability),
  dockerOverview: () => D(demo.dockerOverview()),
  dockerStats: () => D(demo.dockerStats()),
  dockerLiveUrl: (): string | null => null,
  browse: (path: string) => D({ ok: false, path, parent: null, entries: [], more: 0, hiddenSkipped: 0, error: "the demo has no filesystem" } as BrowseReport),
  browseList: (path: string) => D({ ok: false, path, total: 0, entries: [], next: null, hiddenSkipped: 0, error: "the demo has no filesystem" } as BrowsePage),
  fsOp: () => D({ ok: false, error: "the demo has no filesystem" } as FsAnswer),
  fsJobs: () => D({ jobs: [] }),
  openWithList: () => D({ ok: false, error: "the demo has no filesystem" }),
  openWithLaunch: () => D({ ok: false, error: "the demo has no filesystem" }),
  fsJobCancel: () => D({ ok: false }),
  fsJobsClear: () => D({ ok: false }),
  actionsMatch: () => D({ ok: true, actions: [] }),
  actionsList: () => D({ ok: true, actions: [], problems: [] }),
  actionRead: () => D({ ok: false, error: "the demo has no filesystem" }),
  actionSave: () => D({ ok: false, error: "the demo has no filesystem" }),
  bookmarks: () => D({ ok: true, bookmarks: [] as PinnedPlace[] }),
  bookmarkToggle: () => D({ ok: false, error: "the demo has no filesystem" }),
  bookmarkRemove: () => D({ ok: false, error: "the demo has no filesystem" }),
  actionDelete: () => D({ ok: false, error: "the demo has no filesystem" }),
  actionRun: () => D({ ok: false, error: "the demo has no filesystem" }),
  fsTrash: () => D({ ok: true, entries: [] }),
  fsProps: () => D({ ok: false, error: "the demo has no filesystem" }),
  previewFacts: (path: string) => D({ ok: false, path, name: "", kind: "binary", mime: "", bytes: 0, mtime: 0, error: "the demo has no filesystem" } as FileFacts),
  previewGit: () => D({ ok: true, repo: false } as FileGitFacts),
  previewBlob: async () => ({ ok: false as const, error: "the demo has no filesystem" }),
  previewText: async () => ({ ok: false as const, error: "the demo has no filesystem" }),
  previewUrl: () => "",
  previewMedia: () => D({ ok: false, error: "the demo has no filesystem" } as MediaFacts),
  frameUrl: () => "",
  previewOpen: () => D({ ok: false, error: "the demo has no filesystem" }),
  previewPageLink: (path: string, scripts = false) => D({ path: `/preview/page?path=${encodeURIComponent(path)}${scripts ? "&scripts=1" : ""}` }),
  finderEditState: () => D({ ok: true, live: false, modified: false }),
  finderEditEnd: () => D({ ok: true, ended: false }),
  finderEditSave: () => D({ ok: false, live: false, modified: false, error: "not available in the demo" }),
  previewReveal: () => D({ ok: false, error: "the demo has no filesystem" }),
  diskGrep: () => D({ ok: false, hits: [], files: 0, truncated: false, via: "", error: "the demo has no filesystem" } as GrepReport),
  dockerLogs: (id: string, _tail?: number) => D(demo.dockerLogs(id)),
  dockerDisk: () => D({ images: 0, containers: 0, volumes: 0, buildCache: 0, reclaimable: 0, imageCount: 0, imageReclaimable: 0, orphans: [], perImage: [], volumes_: [], at: Date.now() } as DockerDisk),
  dockerPeek: () => D({ ok: false, error: "the demo has no volumes to look inside" } as DockerPeek),
  dockerPruneCache: () => D({ ok: false, error: "the demo is read-only" } as DockerActionResult),
  dockerRemoveImages: () => D({ ok: false, error: "the demo is read-only" } as DockerActionResult),
  dockerLeftovers: () => D({ repos: [] }),
  dockerRemoveOrphans: () => D({ ok: false, error: "the demo is read-only" } as DockerActionResult),
  dockerRemoveNetwork: () => D({ ok: false, error: "the demo is read-only" } as DockerActionResult),
  dockerRemoveVolume: () => D({ ok: false, error: "the demo is read-only" } as DockerActionResult),
  dockerEnvDiff: () => D({ ok: false, error: "the demo has one of everything" }),
  // The demo has no daemon to follow: the viewer falls back to the snapshot,
  // which is exactly what it does when a real engine refuses a stream.
  dockerLogStream: async (): Promise<ReadableStream<Uint8Array> | { error: string }> => ({ error: "the demo has no live logs" }),
  updateNotes: (_tag?: string) => D({ ok: false, tag: "", notes: "", source: "", error: "not available in the demo" } as ReleaseNotes),
  remoteServe: () => D({ ok: false, reason: "failed", message: "Demo.", status: null } as unknown as ServeResult & { status: RemoteStatus }),
  remoteStatus: () => D({ exposed: false, bind: "127.0.0.1", port: 4000, trustLan: false, tokenRequired: false, webUi: true, urls: [], addresses: [], clients: { count: 0, lastAt: null, addresses: [], liveCount: 0 }, devices: [], firewall: null } as RemoteStatus),
  remoteDevice: (_address: string, _blocked: boolean) => D({ ok: false, error: "not available in the demo" }),
  plugins: () => D({ master: true, plugins: [] } as PluginsStatus),
  pluginMaster: (_enabled: boolean) => D({ ok: false, error: "not available in the demo" }),
  pluginInstall: (_source: string) => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  pluginEnable: (_name: string) => D({ ok: false, error: "not available in the demo" }),
  pluginDisable: (_name: string) => D({ ok: false }),
  pluginAllowUnboxed: (_name: string, _allow: boolean) => D({ ok: false }),
  pluginRemove: (_name: string, _dropSettings?: boolean) => D({ ok: false }),
  pluginPanels: (_plugin?: string, _panel?: string) => D({ ok: true, panels: [] as PluginPanel[] }),
  pluginAction: (_p: string, _panel: string | undefined, _a: UiAction, _v?: Record<string, unknown>) => D({ ok: false, error: "not available in the demo" }),
  notifyPrefs: () => D({ ok: true, prefs: DEFAULT_NOTIFY_PREFS }),
  desktopDnd: () => D({ ok: true, supported: false, on: false }),
  setDesktopDnd: (_on: boolean) => D({ ok: true, supported: false, on: false }),
  setNotifyPrefs: (_p: NotifyPrefs) => D({ ok: false, prefs: DEFAULT_NOTIFY_PREFS }),
  sessionReads: () => D({ ok: true, repos: [] as string[], known: [] as string[] }),
  setSessionReads: (_r: string[]) => D({ ok: false, repos: [] as string[] }),
  // The demo has no other device to agree with; its marks stay in the page.
  getMarks: (_kind?: MarkKind, _since?: number) => D({ marks: [] as MarkRow[], now: Date.now() }),
  postMarks: (_ops: MarkOp[]) => D({ ok: true, changed: [] as MarkRow[] }),
  pluginSettings: (_name: string) => D({ ok: false, fields: [] as Field[], values: {}, error: "not available in the demo" }),
  pluginSettingsSave: (_name: string, _v: Record<string, unknown>) => D({ ok: false, error: "not available in the demo" }),
  pluginPrNotes: (_repo: string, _n: number) => D({ ok: true, runs: [], notes: [], publishers: {} } as PluginPrNotes),
  pluginPrNotesSummary: (_repo: string, _h: Record<number, string>) => D({ ok: true, prs: [] as PrNotesSummary[] }),
  pluginNoteStatus: (_p: string, _id: string, _s: NoteStatus) => D({ ok: false, error: "not available in the demo" }),
  pluginPublishPreview: (_b: PublishBody) => D({ ok: false, error: "not available in the demo" } as PublishPreview),
  pluginPublish: (_b: PublishBody) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string; url?: string; edited?: boolean }),
  pluginNoteReply: (_p: string, _id: string, _b: { status?: NoteStatus; reply: { text: string } }) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string; status?: NoteStatus; replies?: NoteReply[] }),
  pluginRunDecision: (_p: string, _id: string, _d: "approve" | "skip") => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string }),
  pluginNoteAction: (_p: string, _id: string, _n: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string }),
  pluginPrOpen: (_repo: string, _n: number) => D({ ok: true }),
  pluginPrAction: (_p: string, _id: string, _repo: string, _n: number) => D({ ok: false, error: "not available in the demo" }),
  pluginUpdate: (_name: string) => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string } | { ok: true; plugin: PublicPlugin; update: PluginUpdateReport }),
  pluginCatalogueFetch: (_url: string) => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  pluginInstallFromCatalogue: (_catalogueUrl: string, _pluginId: string) =>
    D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  // Pairing needs a machine on the other end of it. The demo has none, and a
  // QR that cannot lead anywhere is worse than an absent one.
  pairTicket: () => D({ ok: false, error: "not available in the demo" }),
  pairCancel: (_ticket: string) => D({ ok: false }),
  pairState: (_ticket: string) => D({ ticket: null, pending: [], devices: [] } as PairState),
  pairAccept: (_ticket: string, _scope: DeviceScope) => D({ ok: false, error: "not available in the demo" }),
  pairReject: (_ticket: string) => D({ ok: false }),
  pairForget: (_id: string) => D({ ok: false, error: "not available in the demo" }),
  // The demo runs on a page, not a machine — there is no PATH to probe and
  // nothing to wire, and an empty list is the truth rather than a placeholder.
  agents: () => D({ agents: [] as AgentProbe[] }),
  engines: (_fresh?: boolean | string) => D({ host: "demo", engines: [] as EnginesReport["engines"] }),
  setupState: () => D({ setupDone: true, setupInProgress: false, setupAgent: "claude", tutorialSeen: "", projectOpen: true, sessionsSeen: true, hooksInstalled: false, homedir: "~" } as SetupState),
  setupRepos: (_path: string) => D({ path: "", exists: false, repos: [], capped: false } as SetupRepos),
  setupScanStart: () => D({ id: "demo", state: "failed", roots: [], folders: 0, current: "", repos: [], capped: null, startedAt: 0, elapsedMs: 0, skips: [], error: "not available in the demo" } as SetupScan),
  setupScan: (_id: string) => D({ id: "demo", state: "failed", roots: [], folders: 0, current: "", repos: [], capped: null, startedAt: 0, elapsedMs: 0, skips: [], error: "not available in the demo" } as SetupScan),
  setupScanStop: (_id: string) => D({ id: "demo", state: "stopped", roots: [], folders: 0, current: "", repos: [], capped: "person", startedAt: 0, elapsedMs: 0, skips: [] } as SetupScan),
  testEngine: (_engine: string) => D({ ok: true, ms: 1200 } as { ok: boolean; ms: number; error?: string }),
  agentConnect: (_id: string, _undo?: boolean) => D({ ok: false, error: "not available in the demo" }),
  budgets: () => D({ budgets: [], status: [], models: [] }),
  budgetsSet: (_budgets: Budget[]) => D({ ok: false, error: "not available in the demo" }),
  updateStatus: () => D({ ok: true, available: false, info: { version: "demo", commit: "", builtAt: "", source: "", origin: "", baseTag: "", distance: 0, stamp: "demo", tree: "", dirty: false, dirtyCount: 0, dirtyFiles: [] }, branch: "", behind: 0, ahead: 0, incoming: [], blocked: "not available in the demo" } as UpdateStatus),
  updateRun: () => D({ ok: false, error: "not available in the demo" }),
  hooksStatus: () => D({ installed: false, bundled: false, gate: false, gateBundled: false, settingsPath: "~/.claude/settings.json", python: "python3" } as HookSetupStatus),
  hooksInstall: () => D({ ok: false, installed: false, changed: false, settingsPath: "~/.claude/settings.json", error: "not available in the demo" } as HookSetupResult),
  hooksUninstall: () => D({ ok: false, installed: false, changed: false, settingsPath: "~/.claude/settings.json", error: "not available in the demo" } as HookSetupResult),
  hooksGate: (_on: boolean) => D({ ok: false, installed: false, changed: false, settingsPath: "~/.claude/settings.json", error: "not available in the demo" } as HookSetupResult),
  updateLog: () => D({ ok: true, text: "" }),
  reportRaw: () => D({} as Record<string, string>),
  dockerInspect: (_id: string) => D({ ok: false, env: [] as string[], config: "", error: "not available in the demo" }),
  dockerTop: (_id: string) => D({ ok: false, text: "", error: "not available in the demo" }),
  terminalCommands: (_root: string) => D({ enabled: false, make: [], scripts: [] } as TerminalCommands),
  dockerStart: (_id: string) => D(demo.dockerActionUnavailable()),
  dockerStop: (_id: string) => D(demo.dockerActionUnavailable()),
  dockerRestart: (_id: string) => D(demo.dockerActionUnavailable()),
  dockerUnpause: (_id: string) => D(demo.dockerActionUnavailable()),
  dockerRm: (_id: string) => D(demo.dockerActionUnavailable()),

  // The demo has no GitHub behind it, and pretending otherwise would put a
  // fake PR list in front of someone evaluating the app. It reports the same
  // "gh isn't set up" state a real machine without gh would, which is honest
  // and is a screen worth showing anyway.
  // The panel used to answer available:false here, so the feature the landing
  // page calls out as new was dead in the demo that page links to.
  prCapability: (_force?: boolean) => D(demo.prCapability()),
  prApplySuggestion: () => D(demoPrAction()),
  prHideComment: (_r: string, _n: string, _o: boolean, _w?: string) => D(demoPrAction()),
  prFilesSince: (_r: string, _f: string, _t: string) => D({ ok: true, paths: [] }),
  prCodeowners: (_r: string) => D({ ok: true, rules: [] }),
  savedReplies: () => D({ ok: true, replies: [] }),
  saveReply: (_r: { id?: string; title: string; text: string }) => D({ ok: false, error: "not available in the demo" }),
  removeReply: (_i: string) => D({ ok: true, replies: [] }),
  prFileSlice: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; lines?: string[]; start?: number; total?: number; binary?: boolean; url?: string; error?: string }),
  prFacets: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; data?: { authors: string[]; assignees: string[]; labels: { name: string; color: string }[]; milestones: string[]; bases: string[] }; error?: string }),
  prList: (root: string, filter: "mine" | "review" | "all", _state?: "open" | "closed" | "all", _force?: boolean, _after?: string, _q?: string) => D<PrListResponse>(demo.prList(root, filter)),
  prMentions: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; data?: { users: string[]; issues: { number: number; title: string }[] }; error?: string }),
  prLineComment: () => D(demoPrAction()),
  prJobLog: () => D({ ok: false, error: "not available in the demo" }),
  prCheckJobs: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; jobs?: PrCheckJob[]; error?: string }),
  prCheckFailures: () => D({ ok: false, kind: "error", error: "not available in the demo", requests: 0 } as CheckFailures),
  prFailingTests: () => D({ ok: false, error: "not available in the demo" } as FailingTests | { ok: false; error: string }),
  prCheckFailuresCached: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; summaries?: Record<string, CheckFailureSummary>; error?: string }),
  prCheckOnBasePlan: () => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  prCheckOnBaseStart: () => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  prCheckOnBaseStatus: () => D({ ok: false, error: "not available in the demo" } as { ok: false; error: string }),
  prCheckOnBaseCancel: () => D({ ok: false }),
  prRerunJobs: () => D(demoPrAction()),
  prCounts: (_r: string, _s: "open" | "closed" | "all") => D({ ok: false, error: "not available in the demo" } as { ok: boolean; counts?: { review: number; mine: number; failing: number; ready: number; all: number }; error?: string }),
  prCheckMetrics: (_r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; repo?: string; checks?: CheckMetric[]; error?: string }),
  /* The demo has no local event history, and a spend chip invented for it would
     be the one number on the page that is a fiction. `ok: false` draws nothing. */
  prSpend: (_r: string) => D({ ok: false, error: "not available in the demo", since: 0, seamDay: null, beforeSeamUsd: 0, branches: [], worktrees: [] } as RepoSpend),
  prLocate: (_repo: string) => D({ ok: false, error: "not available in the demo" }),
  ghRepoLookup: (_repo: string, _fresh?: boolean) => D({ found: false, error: "unreachable" } as LookupAnswer),
  prDetail: (_root: string, number: number, _force?: boolean) => D(demo.prDetail(number)),
  prReviewComment: (_root: string, _id: number) => D({ ok: false as boolean, error: "demo" } as { ok: boolean; comment?: { path: string; line: number | null; originalLine: number | null; inReplyToId: number | null }; error?: string }),
  prDiff: (_root: string, number: number, _force?: boolean) => D(demo.prDiff(number)),
  prAssetUrl: (raw: string) => raw,
  prFileTemp: (_r: string, _n: number, _p: string) => D({ ok: false as const, error: "not available in the demo" }),
  agentKinds: () => D({ ok: true, agents: [{ id: "claude", title: "Claude Code", installed: true }, { id: "codex", title: "Codex", installed: true }] }),
  agentHandoff: (_s: string, _k: string, _c?: string) => D({ ok: false, error: "not available in the demo" }),
  agentSchedules: () => D({ ok: true, result: { schedules: [
    { id: "s1", name: "nightly-tests", cwd: "/home/you/code/orbit", kind: "claude", prompt: "Run the full suite, fix what is red, one commit per fix. Do not push.", yolo: true, due: Date.now() + 9 * 3_600_000, created: Date.now() - 3_600_000, firedAt: null, cancelledAt: null, result: "" },
    { id: "s0", name: "morning-triage", cwd: "/home/you/code/orbit", kind: "claude", prompt: "Read the overnight failures and leave a note per cause.", yolo: false, due: Date.now() - 5 * 3_600_000, created: Date.now() - 26 * 3_600_000, firedAt: Date.now() - 5 * 3_600_000, cancelledAt: null, result: "started as morning-triage in pane %31" },
  ] } }),
  agentSchedule: (_f: object) => D({ ok: false, error: "not available in the demo" }),
  agentUnschedule: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  agentCheckouts: () => D({ allowed: ["/home/you/code/orbit"] }),
  prNudge: (_r: string, _n: number, _s: boolean) => D({ ok: false, error: "not available in the demo" }),
  prReview: (_r: string, _n: number, _v: "approve" | "request_changes" | "comment", _b: string) => D(demoPrAction()),
  prReviewWith: (_r: string, _n: number, _v: "approve" | "request_changes" | "comment", _b: string, _c: unknown[]) => D(demoPrAction()),
  prComment: (_r: string, _n: number, _b: string) => D(demoPrAction()),
  prReply: (_r: string, _n: number, _c: number, _b: string) => D(demoPrAction()),
  prSetThreadResolved: (_r: string, _t: string, _v: boolean) => D(demoPrAction()),
  prReact: (_r: string, _c: number, _content?: string) => D(demoPrAction()),
  prReactTo: (_r: string, _id: string, _c: string, _on: boolean) => D(demoPrAction()),
  prEditComment: (_r: string, _id: string, _b: string, _k?: "issue" | "review") => D(demoPrAction()),
  prDeleteComment: (_r: string, _id: string, _k?: "issue" | "review") => D(demoPrAction()),
  prFileViewed: (_r: string, _p: string, _path: string, _v: boolean) => D(demoPrAction()),
  prAssignees: (_r: string, _n: number, _a: string[], _rm: string[]) => D(demoPrAction()),
  prMilestone: (_r: string, _n: number, _t: string) => D(demoPrAction()),
  prEdit: (_r: string, _n: number, _p: { title?: string; body?: string; base?: string }) => D(demoPrAction()),
  prLabels: (_r: string, _n: number, _a: string[], _rm: string[]) => D(demoPrAction()),
  prReviewers: (_r: string, _n: number, _a: string[], _rm: string[]) => D(demoPrAction()),
  prDraft: (_r: string, _n: number, _d: boolean) => D(demoPrAction()),
  prUpdateBranch: (_r: string, _n: number, _s?: boolean) => D(demoPrAction()),
  prRerun: (_r: string, _n: number) => D(demoPrAction()),
  prHeldRuns: (_r: string, _n: number) => D({ ok: true, runs: [] as { id: number; name: string }[] } as { ok: boolean; runs: { id: number; name: string }[]; error?: string }),
  prApproveRuns: (_r: string, _n: number, _h: string) => D(demoPrAction()),
  prWatches: () => D({ ok: true, watches: [], presets: [] }),
  prWatchAdd: (_r: string, _n: number, _t: string, _rule: PrWatchRule) => D({ ok: false, error: "not available in the demo" }),
  prWatchPending: () => D({ ok: true, fires: [] as PrWatchFire[] }),
  prWatchAck: (_s: number) => D({ ok: true }),
  prWatchRemove: (_id: string) => D({ ok: true }),
  prWatchSetMany: (_r: string, _items: PrWatchSetItem[]) => D({ ok: false, prev: [] as PrWatchSetItem[], error: "not available in the demo" }),
  askedAlerts: () => D({ ok: true, open: [] as AskedAlert[] }),
  askedAudit: () => D({ ok: true, audit: [] as AskedAlert[] }),
  askedSeen: (_id: string) => D({ ok: true }),
  askedClose: (_id: string, _acted: boolean) => D({ ok: true }),
  askedOsFailed: (_id: string, _reason: string) => D({ ok: true }),
  prWatchApply: (_r: string, _n: number, _t: string) => D({ ok: false, applied: 0, error: "not available in the demo" }),
  prWatchPreset: (_r: string, _rules: PrWatchRule[], _a: boolean) => D({ ok: false, error: "not available in the demo" }),
  prMerge: (_r: string, _n: number, _m: "squash" | "merge" | "rebase", _o: { deleteBranch?: boolean; auto?: boolean; headSha?: string; subject?: string; body?: string; disableAuto?: boolean }) => D(demoPrAction()),
  mergeLocks: (_r: string) => D({ ok: true, locks: [] as MergeLockRow[] }),
  mergeLock: (_r: string, _n: number) => D({ ok: true, lock: null, state: null, log: [] }),
  mergeLockSet: (_r: string, _n: number, _l: unknown) => D({ ok: false, error: "the demo keeps no merge locks" } as MergeLockWrite),
  mergeLockTick: (_r: string, _n: number, _i: string, _d: boolean) => D({ ok: false, error: "the demo keeps no merge locks" } as MergeLockWrite),
  mergeLockUnlock: (_r: string, _n: number, _c: string) => D({ ok: false, error: "the demo keeps no merge locks" } as MergeLockWrite),
  prClose: (_r: string, _n: number, _reopen?: boolean) => D(demoPrAction()),
  prUnstickClose: (_r: string, _n: number) => D({ ok: false, error: "not available in the demo" } as PrActionResult),
  prUnstickReopen: (_r: string, _n: number) => D({ ok: false, error: "not available in the demo" } as PrActionResult),
  prReviewPrompt: (_r: string, _n: number, _recipe?: string, _card?: string) => D({ ok: false, error: "not available in the demo" }),
  launchPermissions: () => D({ ok: true, mode: "default" as LaunchMode, deny: [...DEFAULT_LAUNCH_DENY] }),
  settingsDoor: () => D({ ok: true, settings: [] as { id: string; value?: unknown }[] }),
  settingsDoorSet: (_id: string, _value: unknown) => D({ ok: false, error: "not available in the demo" }),
  guideGrants: () => D<GuideGrantsReply>({ ok: true, grants: [] }),
  addGuideGrant: (_agent: string, _site: string) => D<GuideGrantsReply>({ ok: false, error: "not available in the demo" }),
  dropGuideGrant: (_id: string) => D<GuideGrantsReply>({ ok: false, error: "not available in the demo" }),
  launchFlags: () => D({ ok: true, overrides: {} as Record<string, Record<string, string[]>>, builtin: {} as Record<string, Record<string, string[]>> }),
  launchFlagsSave: (_k: string, _m: unknown) => D({ ok: false, error: "not available in the demo", overrides: {} as Record<string, Record<string, string[]>> }),
  launchPermissionsSave: (_p: unknown) => D({ ok: false, error: "not available in the demo", mode: "default" as LaunchMode, deny: [...DEFAULT_LAUNCH_DENY] }),
  settingsRequests: () => D({ ok: true, requests: [] as SettingRequestView[] }),
  cleanupAuto: () => D({ ok: true, entries: [] as AutoEntry[] }),
  cleanupPlan: (_r: string, _p: number) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; plan?: CleanupPlan; error?: string }),
  cleanupRun: (_r: string, _p: number, _i: string, _e: string[], _c: boolean) => D({ ok: false, error: "not available in the demo" } as Partial<CleanupReport> & { ok: boolean; error?: string }),
  cleanupInventory: (_r: string, _p: { pr: number; branch: string }[]) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; rows?: { pr: number; items?: number; bytes?: number; unknown?: boolean }[]; error?: string }),
  cleanupBuildCache: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; reclaimableBytes?: number; error?: string }),
  cleanupBuildCachePrune: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; freedBytes?: number; error?: string }),
  cleanupUndoBriefs: (_r: string, _p: number) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; restored?: string[]; refused?: string[]; error?: string }),
  settingsRequestDecide: (_id: string, _approve: boolean) => D({ ok: false, error: "not available in the demo" }),
  phoneAlerts: () => D({ ok: true, value: true }),
  relayState: () => D({ relayEnabled: false, relayHeld: null } as { relayEnabled?: boolean; relayHeld?: "1" | "0" | null }),
  agentsChangeWithoutAsking: () => D({ ok: true, trusted: false }),
  agentsChangeWithoutAskingSave: (_on: boolean) => D({ ok: false, error: "not available in the demo" }),
  prPrompts: () => D({ ok: true, recipes: [] as ReviewRecipe[] }),
  prPromptSave: (_r: ReviewRecipe) => D({ ok: false, error: "not available in the demo" }),
  prPromptRemove: (_id: string) => D({ ok: false }),
  prConflictPrompt: (_b: unknown) => D({ ok: false } as { ok: boolean; skill?: string; ask?: string; model?: string; effort?: string; why?: string }),
  prPromptReset: (_id: string) => D({ ok: false }),
  prPendingReview: (_r: string, _n: number) => D({ ok: true, id: null, comments: [] }),
  clickupComment: (_i: string, _t: string, _a?: number) => D({ ok: false, error: "not available in the demo" }),
  notifyReach: () => D({ ok: true, slack: false }),
  prCommitDiff: (_r: string, _s: string) => D({ ok: false, error: "not available in the demo" }),
  prBranchUrl: (_r: string, _b: string, _g: boolean) => D({ ok: false, error: "not available in the demo" }),
  // The demo has no machine to report on and no checkout to browse: it is a
  // fabricated dataset in a browser tab. Empty and honest beats invented — a
  // fake port list would be the one screen in the tour that lies.
  tasksList: (_f?: boolean) => D({ ok: true, tasks: [], capability: { available: false, configured: false, reason: "not available in the demo" } }),
  taskAdd: (_i: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskDone: (_u: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskReopen: (_u: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskDelete: (_u: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskPriority: (_u: string, _c: "H" | "M" | "L" | null, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskEdit: (_u: string, _i: string, _p: string[], _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskTags: (_u: string, _t: string[], _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskNote: (_u: string, _o: string, _n: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  taskBulk: (_u: string[], _a: string, _v: string | null, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  providers: () => D({ providers: [] }),
  ghRateLimit: () => D({ ok: false, error: "not available in the demo" }),
  privacy: () => D<PrivacyFacts>({ db: "", dbBytes: null, config: "", configBytes: null, credentials: "", retentionDays: 0, retentionFromEnv: false, pairedDevices: 0, clickup: false, jira: false }),
  privacyRetention: (_d: number) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string; retentionDays?: number }),
  privacyErase: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string; events?: number; sessions?: number; days?: number }),
  keyring: () => D<KeyringState>({ enabled: false, state: "unavailable", why: "not available in the demo", held: 0 }),
  keyringToggle: (_e: boolean) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string }),
  keyringRehydrate: () => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string } & Partial<KeyringState>),
  providerConnect: (_i: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  providerDisconnect: (_i: string, _o?: { forgetBoards?: boolean }) => D({ ok: false, error: "not available in the demo" }),
  providerWorkspaces: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  providerWorkspace: (_i: string, _w: string, _n: string) => D({ ok: false, error: "not available in the demo" }),
  jiraConnect: (_e: string, _s: string, _t: string, _k?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraStatus: () => D({ connected: false, site: null, kind: null, auth: null, api: null, deployment: null, account: null, prefixes: [], writes: false, writeKinds: { move: true, comment: true, link: true, assign: true } }),
  jiraWrites: (_o: boolean) => D({ ok: false, error: "not available in the demo" }),
  jiraWriteKind: (_k: string, _o: boolean) => D({ ok: false, error: "not available in the demo" }),
  jiraPrs: (_k: string, _r?: string) => D({ ok: true, prs: [] }),
  jiraLinks: (_k: string) => D({ ok: true, links: [] as { url: string; number: number; title: string; resolved: boolean }[] }),
  jiraDev: (_i: string) => D({ ok: true, dev: null as CardDev | null }),
  jiraLink: (_k: string, _u: string, _t?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraProjectPrs: (_p: string, _r?: string) => D({ ok: true, byCard: {} as Record<string, CardPr[]> }),
  trackerProjects: (_r?: boolean) => D({ ok: true, projects: {}, repos: [] }),
  providerAccounts: (_i: string) => D({ ok: true, accounts: [] as AccountRow[] }),
  providerSetDefault: (_i: string, _k: string) => D({ ok: false, error: "not available in the demo" }),
  trackerAccounts: () => D({ ok: true, accounts: {} as RepoAccounts }),
  setTrackerAccount: (_r: string, _p: string, _k: string | null) => D({ ok: false, error: "not available in the demo" }),
  setTrackerProject: (_r: string, _t: TrackerChoice) => D({ ok: false, error: "not available in the demo" }),
  setClickupWrites: (_r: string, _on: boolean) => D({ ok: false, error: "not available in the demo" }),
  jiraTask: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  jiraFind: (_q: string, _signal?: AbortSignal, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraJql: (_q: string, _signal?: AbortSignal, _full?: boolean, _view?: { id: string; quick?: readonly string[]; cross?: boolean }) => D({ ok: false, error: "not available in the demo" }),
  jiraViewCount: (_id: string, _signal?: AbortSignal) => D({ ok: false, error: "not available in the demo" }),
  jiraJqlCount: (_q: string, _signal?: AbortSignal) => D({ ok: false, error: "not available in the demo" }),
  jiraFilter: (_id: string) => D({ ok: false, error: "not available in the demo" }),
  jiraWriteFilter: (_id: string, _jql: string) => D({ ok: false, error: "not available in the demo" }),
  jiraUser: (_accountId: string, _signal?: AbortSignal) => D({ ok: false, error: "not available in the demo" }),
  jiraSearch: (_q: string, _signal?: AbortSignal, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraTransitions: (_k: string, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraTransition: (_k: string, _t: string, _u: number, _f?: Record<string, string | string[]>, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraAssignable: (_k: string, _q: string, _t?: string, _r?: string) => D({ ok: true, people: [] as JiraPerson[] }),
  jiraMembers: (_project: string) => D({ ok: true, people: [] as JiraPerson[] }),
  jiraSetAssignee: (_k: string, _to: string | null, _u: number) => D({ ok: false, error: "not available in the demo" }),
  jiraHandOff: (_k: string, _u: number, _c?: { to?: string; clear?: boolean }) => D({ ok: false, error: "not available in the demo" }),
  jiraSettings: () => D({ ok: true, writes: false, handoff: {} as Record<string, JiraHandoffRule> }),
  setJiraHandoff: (_p: string, _r: JiraHandoffRule | null) => D({ ok: false, error: "not available in the demo" }),
  jiraSteps: () => D({ ok: true, steps: { handoff: { enabled: false, blocks: [] }, review: { enabled: false, blocks: [] }, merge: { enabled: false, blocks: [] }, people: { enabled: false, blocks: [] }, note: { enabled: false, blocks: [] } } as JiraSteps, overrides: [] as string[] }),
  setJiraSteps: (_s: Partial<Record<keyof JiraSteps, Partial<JiraStep>>>) => D({ ok: false, error: "not available in the demo" }),
  jiraPairs: () => D({ ok: true, pairs: [] as JiraPair[] }),
  jiraLearnPairs: (_p: { login: string; accountId: string; name: string; email?: string }[]) => D({ ok: true, pairs: [] as JiraPair[] }),
  jiraForgetPair: (_l: string) => D({ ok: true, pairs: [] as JiraPair[] }),
  jiraRunStep: (_k: string, _u: number, _t: JiraStepKey, _c?: JiraStepChoice, _p?: JiraStepPr, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraStatusUnits: (_f?: boolean) => D({ ok: true, spaces: [], source: "spaces" as const, counted: [] as string[] }),
  setJiraCounted: (_c: string[]) => D({ ok: false, error: "not available in the demo" }),
  jiraProjectStatuses: (_p: string) => D({ ok: true, statuses: [] as { id: string; name: string; kind: "open" | "done" | "other" }[] }),
  jiraSpaces: () => D<JiraSpacesOut>({ ok: true, spaces: [] }),
  editJiraSpaces: (_e: JiraSpacesEdit) => D({ ok: false as const, error: "not available in the demo" }),
  jiraSpacePicker: (_q?: string) => D<JiraSpacePickerOut | { ok: false; error: string; throttled?: boolean }>({ ok: true, projects: [] }),
  jiraSpaceTree: (_s: string, _o?: { fresh?: boolean; showDone?: boolean }) => D<JiraSpaceTreeOut>({ ok: false, error: "not available in the demo" }),
  jiraEpicCards: (_e: string) => D<JiraEpicCardsOut>({ ok: false, error: "not available in the demo" }),
  jiraSetSpaceColumnBoard: (_k: string, _b: string | undefined) => D({ ok: false as const, error: "not available in the demo" }),
  jiraProjectBoards: (_k: string) => D({ ok: true, boards: [] as JiraProjectBoard[] }),
  jiraViews: () => D<JiraViews>({
    connected: true, site: "acme.example", current: "board:1",
    views: [{ id: "board:1", name: "ORBIT board", url: "", addedAt: 0 }], folders: [],
  }),
  jiraBoardContext: (_id: string) => D<JiraBoardContext>({ ok: true, filters: [], epics: [] }),
  jiraBoardAreas: (_id: string) => D<JiraBoardAreas>({ ok: true, tasks: [] }),
  jiraRank: (_k: string, _a: { before?: string; after?: string }) => D({ ok: false, error: "not available in the demo" }),
  jiraSprintMove: (_s: string, _k: string[]) => D({ ok: false, error: "not available in the demo" }),
  jiraClone: (_k: string) => D({ ok: false, error: "not available in the demo" }),
  jiraBacklogMove: (_k: string[]) => D({ ok: false, error: "not available in the demo" }),
  jiraBulk: (_k: string[], _c: { kind: string }) => D({ ok: false, error: "not available in the demo", results: [] as Array<{ key: string; ok: boolean; error?: string }> }),
  jiraBulkOptions: (_b: string) => D({ ok: true, active: null as { id: string; name: string } | null, future: [] as Array<{ id: string; name: string }>, next: "", priorities: [] as Array<{ id: string; name: string }> }),
  jiraView: (_id: string, _o?: { force?: boolean; cached?: boolean; filters?: readonly string[] }) => D<JiraViewRead>({
    ok: true, at: Date.now(),
    columns: [
      { name: "To Do", statusIds: ["1"] },
      { name: "Doing", statusIds: ["2"] },
      { name: "Done", statusIds: ["3"] },
    ],
    tasks: [
      { id: "10001", customId: "ORBIT-1042", title: "Draft the launch checklist", status: "To Do", statusId: "1", statusKind: "open", assignees: [], tags: [], priority: null, due: null, list: "ORBIT" },
      { id: "10002", customId: "ORBIT-1043", title: "Wire the status page", status: "In Progress", statusId: "2", statusKind: "open", assignees: [], tags: [], priority: null, due: null, list: "ORBIT" },
      { id: "10003", customId: "ORBIT-1044", title: "Retire the old banner", status: "Done", statusId: "3", statusKind: "done", assignees: [], tags: [], priority: null, due: null, list: "ORBIT" },
    ] as unknown as ProviderTask[],
  }),
  jiraViewChoices: (_q?: string) => D({ ok: true, boards: [{ kind: "board" as const, id: "1", name: "ORBIT board", type: "kanban", projectKey: "ORBIT" }], filters: [] as JiraViewChoice[] }),
  jiraProjectChoices: () => D({ ok: true, projects: [{ key: "ORBIT", name: "Orbit" }] }),
  jiraAddView: (_i: { url: string } | { kind: "board" | "filter"; id: string }) => D({ ok: false, error: "not available in the demo" }),
  jiraRemoveView: (_i: string) => D({ ok: false }),
  jiraFavourites: (_signal?: AbortSignal) => D({ ok: false, error: "not available in the demo" }),
  jiraEditView: (_id: string, _patch: { name?: string; team?: boolean; tab?: boolean; jql?: string }) => D({ ok: false, error: "not available in the demo" }),
  jiraDuplicateView: (_id: string) => D({ ok: false, error: "not available in the demo" }),
  jiraSaveJql: (_jql: string, _name?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraAddFolder: (_k: string) => D({ ok: false, error: "not available in the demo" }),
  jiraRemoveFolder: (_i: string) => D({ ok: false }),
  jiraDetail: (_k: string) => D({ ok: false, error: "not available in the demo" }),
  jiraChildCards: (_k: string) => D({ ok: false, error: "not available in the demo" }),
  jiraActivity: (_k: string, _kind: "history" | "worklog" | "comments", _at = 0) => D({ ok: false, error: "not available in the demo" }),
  jiraPeople: (_k: string, _q: string) => D({ ok: true, people: [] as { key: string; name: string; initials: string; avatar?: string }[] }),
  jiraComment: (_k: string, _t: string, _m?: { id: string; name: string }[], _r?: string) => D({ ok: false, error: "not available in the demo" }),
  jiraCommentEdit: (_k: string, _i: string, _t: string, _m?: { id: string; name: string }[]) => D({ ok: false, error: "not available in the demo" }),
  jiraCommentDelete: (_k: string, _i: string) => D({ ok: false, error: "not available in the demo" }),
  jiraEdit: (_k: string, _a: JiraEditAsk, _u: number) => D({ ok: false, error: "not available in the demo" }),
  jiraLinkTypes: () => D({ ok: false, kinds: [] as JiraLinkKind[], error: "not available in the demo" }),
  jiraSubtask: (_k: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  jiraRelate: (_k: string, _o: string, _t: string, _w: boolean) => D({ ok: false, error: "not available in the demo" }),
  jiraUnrelate: (_k: string, _i: string) => D({ ok: false, error: "not available in the demo" }),
  jiraWebLink: (_k: string, _u: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  jiraWebUnlink: (_k: string, _i: string) => D({ ok: false, error: "not available in the demo" }),
  jiraWorklog: (_k: string, _s: WorkSend, _u: number) => D<JiraWorkWrite>({ ok: false, error: "not available in the demo" }),
  jiraWorklogEdit: (_k: string, _i: string, _s: WorkSend, _u: number) => D<JiraWorkWrite>({ ok: false, error: "not available in the demo" }),
  jiraWorklogDelete: (_k: string, _i: string, _s: Pick<WorkSend, "adjust">, _u: number) => D<JiraWorkWrite>({ ok: false, error: "not available in the demo" }),
  jiraWatch: (_k: string, _o: boolean) => D<JiraFollowWrite>({ ok: false, error: "not available in the demo" }),
  jiraVote: (_k: string, _o: boolean) => D<JiraFollowWrite>({ ok: false, error: "not available in the demo" }),
  jiraAttach: (_k: string, _f: File) => D({ ok: false, error: "not available in the demo" }),
  jiraUnattach: (_k: string, _i: string) => D({ ok: false, error: "not available in the demo" }),
  jiraLabels: (_q: string) => D({ ok: true, labels: [] as string[] }),
  jiraFields: () => D({ ok: true, fields: [] as { name: string; type: string }[] }),
  jiraJqlAutocomplete: () => D({ ok: true, fields: [], functions: [] }),
  jiraJqlSuggest: (_field: string, _value: string, _signal?: AbortSignal) => D({ ok: true, results: [] as { value: string; display: string }[] }),
  providerTasks: (_f?: boolean) => D({ tasks: [], more: false, at: 0 }),
  recipes: (_r?: string) => D({ recipes: [] }),
  recipeSave: (_r: Recipe) => D({ ok: false, error: "not available in the demo" }),
  recipeRemove: (_i: string) => D({ ok: true }),
  recipeRender: (_i: string, _v: Record<string, string>) => D({ ok: false, error: "not available in the demo" }),
  // `connected: false` — the demo has no token, and every chip that gates on
  // this stays off rather than leading somewhere that does not exist.
  agentBoard: () => D({ ok: true, agents: demoLanternField(), chairs: [{ root: "/home/you/code/orbit", name: "orchestrator-orbit", kind: "claude", model: "sonnet", next: { engine: "opencode", model: "big-pickle" }, handedOff: true }], watch: { at: Date.now() - 6 * 60_000, flagged: 2, every: 15, on: true }, cacheTtlMinutes: 5 }),
  spendToday: () => D({ ok: true, day: new Date().toISOString().slice(0, 10), usd: 1.22 }),
  agentForget: (_name: string) => D({ ok: true, cleared: true }),
  seat: () => D({ ok: true, root: "/demo/orbit", live: false, seat: null, agent: null, doctrine: "", doctrineText: "", tasks: [], needs: [], models: [], defaultModel: "", field: [], lines: [], wokenAt: null, floorHours: 4, screen: "", reports: [], unread: 0 } as SeatAnswer),
  engineModels: (_e: string) => D({ ok: true, models: [] as { id: string; label: string }[] }),
  seatOpen: (_r: string, _p?: string, _m?: string) => D({ ok: false, error: "not available in the demo" }),
  seatClose: (_r: string) => D({ ok: false }),
  seatChange: (_r: string) => D({ ok: false, error: "not available in the demo" }),
  seatCan: (_r: string, _c: string, _w?: string) => D({ ok: false, error: "not available in the demo" }),
  seatSettingsSave: (_r: string, _f: object) => D({ ok: false, error: "not available in the demo" }),
  seatDoctrineSave: (_r: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  seatTaskAdd: (_r: string, _t: string, _p?: string) => D({ ok: false, error: "not available in the demo" }),
  seatTaskDrop: (_r: string, _i: string) => D({ ok: false, error: "not available in the demo" }),
  seatNeedSettled: (_r: string, _i: string, _o?: string) => D({ ok: false, error: "not available in the demo" }),
  agentsBroadcast: (_t: string, _n?: string[]) => D({ ok: false, error: "not available in the demo" }),
  namedAgents: () => D({ ok: true, result: { agents: [] as NamedAgentRow[] } }),
  agentRead: (_n: string, _l?: number) => D({ ok: false, error: "not available in the demo" }),
  agentStop: (_n: string) => D({ ok: false, error: "the demo has no agents to stop" }),
  seatAdopt: (_r: string, _s: string, _p: string, _w?: string) => D({ ok: false, error: "not available in the demo" }),
  seatReportDismiss: (_r: string, _i: number[]) => D({ ok: false, error: "not available in the demo" }),
  agentRules: (_r: string) => D({ ok: false, error: "not available in the demo" }),
  agentRuleSet: (_f: import("../../../shared/agentRules.ts").RuleRequest | import("../../../shared/agentRules.ts").RuleRemoveRequest) => D({ ok: false, error: "not available in the demo" }),
  agentRuleAnswer: (_id: string, _a: { setting: import("../../../shared/agentRules.ts").RuleSetting } | { dismiss: true }) => D({ ok: false, error: "not available in the demo" }),
  seatWake: () => D({ ok: true, hours: 4 }),
  seatWakeSave: (_h: number) => D({ ok: false, error: "not available in the demo" }),
  workerRoles: () => D({
    ok: true,
    roles: { scout: { provider: "opencode", model: "" }, builder: { provider: "claude", model: "sonnet" }, reviewer: { provider: "claude", model: "sonnet" }, verifier: { provider: "claude", model: "haiku" } },
    providers: [{ id: "claude", title: "Claude Code", installed: true }, { id: "opencode", title: "OpenCode", installed: true }, { id: "qwen", title: "Qwen Code", installed: false }],
  }),
  workerRoleSave: (_r: string, _p: string, _m: string) => D({ ok: false, error: "not available in the demo", roles: {} }),
  orchestration: (_root?: string) => D({
    ok: true, scope: "global" as const, overrides: [] as string[],
    policy: {
      base: {
        orchestrator: { value: [{ engine: "claude", model: "haiku" }], ask: false },
        workers: {
          scout: { value: [{ engine: "opencode", model: "" }], ask: false },
          builder: { value: [{ engine: "claude", model: "sonnet" }], ask: false },
          reviewer: { value: [{ engine: "claude", model: "sonnet" }], ask: false },
          verifier: { value: [{ engine: "claude", model: "haiku" }], ask: false },
        },
      },
      rules: [],
      ceiling: { write: "worktree" as const, network: false, commit: true, docker: false, deny: [] as string[] },
      workerDefault: { write: "worktree" as const, network: false, commit: false, docker: false, deny: [] as string[] },
      limits: { maxWorkers: 3, turnMinutes: 30, maxRetries: 1 },
    } as Policy,
  }),
  orchestrationSave: (_p: Policy | null, _root?: string) => D({ ok: false, error: "not available in the demo" }),
  getFlow: (_root: string) => D({ ok: false, error: "not available in the demo", scope: "template" as const, root: "", flow: {} as Flow, undo: null }),
  flowOptions: (_root: string) => D({ ok: false, error: "not available in the demo" }),
  putFlow: (_root: string, _flow: Flow) => D({ ok: false, error: "not available in the demo" }),
  deleteFlow: (_root: string) => D({ ok: false, error: "not available in the demo" }),
  undoFlow: (_root: string) => D({ ok: false, error: "not available in the demo" }),
  orchestrationState: () => D({ ok: true, rules: [] as PolicyRuleState[] }),
  polarisSettings: (_root?: string) => D({ ok: false, error: "not available in the demo" }),
  polarisSettingsSave: (_c: SettingsChange, _root?: string) => D({ ok: false, error: "not available in the demo" }),
  polarisItems: (_root: string) => D({ ok: false, error: "not available in the demo" }),
  polarisGithub: (_root: string) => D({ ok: false, error: "not available in the demo" }),
  polarisAct: (_root: string, _n: number, _b: ActionBody) => D({ ok: false, error: "not available in the demo" }),
  polarisBeaconSend: (_root: string, _n: number, _b?: { reason?: string; paneId?: string }) => D({ ok: false, error: "not available in the demo" }),
  polarisBeaconEdit: (_root: string, _n: number, _b: { reason?: string; text: string }) => D({ ok: false, error: "not available in the demo" }),
  polarisBeaconDiscard: (_root: string, _n: number, _b?: { reason?: string }) => D({ ok: false, error: "not available in the demo" }),
  lanternSettings: () => D({ ok: true, nudge: true, minutes: 20, watch: true, watchMinutes: 15, cacheTtlMinutes: 5, min: 5, max: 180 }),
  lanternSettingsSave: (_f: object) => D({ ok: false, error: "not available in the demo" }),
  lanternTicket: (_c?: string) => D({ ok: false, error: "not available in the demo" }),
  clickupViews: () => D({ views: [], connected: false, writeEnabled: false }),
  clickupCardForNote: () => D({ card: null }),
  clickupFileNote: () => D({ ok: false }),
  clickupSetWrites: (_o: boolean) => D({ ok: false }),
  clickupBudget: () => D({ ok: true, limit: 100, used: 0, resetsInSec: 0, known: false }),
  clickupPrefs: () => D<{ ok: boolean; prefs?: ClickUpPrefs }>({ ok: false }),
  clickupSetPrefs: (_p: DeepPartial<ClickUpPrefs>) => D<{ ok: boolean; error?: string; prefs?: ClickUpPrefs }>({ ok: false, error: "the demo is read-only" }),
  prViews: (_r: string) => D<{ ok: boolean; views?: PrView[]; saved?: boolean }>({ ok: true, views: [], saved: true }),
  prSetViews: (_r: string, _v: PrView[]) => D<{ ok: boolean; views?: PrView[]; error?: string }>({ ok: false, error: "the demo is read-only" }),
  clickupView: (_i?: string, _f?: boolean) => D({ tasks: [], statuses: [], fields: [], at: 0 }),
  clickupAddView: (_u: string) => D({ ok: false, error: "not available in the demo" }),
  clickupRemoveView: (_i: string) => D({ ok: true }),
  clickupSpaces: (_fresh?: boolean) => D({ ok: true, spaces: [] as ClickUpSpace[] }),
  clickupStatusSpaces: (_fresh?: boolean) => D({ ok: true, spaces: [] as ClickUpSpace[], source: "spaces" as "chosen" | "tasks" | "pending" | "spaces", note: undefined as string | undefined }),
  clickupFolders: (_s: string) => D({ ok: true, folders: [] as { id: string; name: string; lists: { id: string; name: string }[]; folderless?: boolean }[] }),
  clickupAddFolder: (_i: string, _n: string) => D({ ok: false, error: "not available in the demo" }),
  clickupRemoveFolder: (_i: string) => D({ ok: true }),
  clickupListViews: (_l: string) => D({ ok: true, views: [] as { id: string; name: string }[], links: [] as { id: string; name: string; type: string }[] }),
  clickupList: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  clickupReplaceView: (_i: string, _u: string) => D({ ok: false, error: "not available in the demo" }),
  clickupPrs: (_c: string, _f: string, _r: string, _t?: string) => D({ ok: true, prs: [] }),
  clickupWarm: (_r?: string) => D({ ok: false }),
  clickupFind: (_q: string, _repo?: string) => D({ ok: false, error: "not available in the demo" }),
  // The one pull request in the demo that is behind its base is #461, and it
  // said so with no number and nothing about this machine — which is exactly
  // the pair of blanks the Update button used to leave everywhere. The demo
  // shows the whole offer: how far behind, and that the local branch comes
  // along. Everything else keeps the old "no answer, no promises" shape.
  prsForBranch: (_r: string, _b: string) => D({ ok: true, into: [] as PrSummary[] }),
  prForHead: (_r: string, b: string) => D(demo.prForHead(b)),
  /* The demo has no checkout, so the local half is simply absent — the panel
     then makes no promises about here, which is its oldest behaviour. */
  prLocalHead: (_r: string, branch: string) => D({
    ok: true,
    local: { branch, exists: false, ahead: 0, behind: 0, dirty: false, sync: "absent" as const },
  }),
  prRollup: (_r: string, _n: number) => D({ ok: false, error: "not available in the demo" }),
  prPinStates: (_p: string[]) => D({ ok: true, states: {} as Record<string, PinState> }),
  prRowDetails: (_r: string, _n: number[], _f?: number[]) => D({ ok: true, rows: {} }),
  prRefBranches: (_r: string, _k: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; key?: string; branches?: string[]; rows?: PrSummary[]; error?: string }),
  prPerson: (_r: string, _l: string, _f?: boolean) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; login?: string; authored?: PrSummary[]; asked?: PrSummary[]; more?: boolean; error?: string }),
  prGithubStatus: () => D({ ok: true, problem: null as GithubProblem | null }),
  prUnstickLook: (_r: string, _n: number, _f?: boolean) => D<Look>({ ok: false, error: "not available in the demo" }),
  prBehind: (_r: string, n: number) => D(n === 461
    ? {
      ok: true, behind: 12, ahead: 3,
      local: {
        branch: "chore/drop-coupons-v1", exists: true, ahead: 0, behind: 12,
        dirty: false, sync: "ff" as const,
      },
    }
    : { ok: false }),
  prConflict: (_r: string, _n: number) => D({ ok: false, error: "not available in the demo" }),
  prConflictFile: (_r: string, _n: number, _p: string) => D({ ok: false, segments: [], blocks: [], lines: 0, stamp: "", error: "not available in the demo" } as ConflictFile),
  prConflictFiles: (_r: string, _n: number) => D({ ok: false, conflicts: [] as string[], clean: false, error: "not available in the demo" }),
  clickupWhere: (_i: string) => D({ ok: false }),
  clickupSearchStream: async (_q: string, _f: boolean, _o: (t: ProviderTask[]) => void, _s?: AbortSignal) =>
    ({ ok: false, error: "not available in the demo" }),
  clickupSearch: (_q: string, _f?: boolean, _s?: AbortSignal) => D({ ok: false, error: "not available in the demo" }),
  clickupTask: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  clickupAssign: (_i: string, _o: boolean, _u?: number, _w?: number) => D({ ok: false, error: "not available in the demo" }),
  clickupMembers: (_l: string, _w?: boolean) => D({ ok: false, error: "not available in the demo" }),
  clickupStatus: (_i: string, _s: string, _u?: number) => D({ ok: false, error: "not available in the demo" }),
  clickupCard: (_i: string, _c: { add?: number[]; rem?: number[]; status?: string; addMe?: boolean }, _u?: number) => D({ ok: false, error: "not available in the demo" }),
  clickupPriority: (_i: string, _p: string | null, _u?: number) => D({ ok: false, error: "not available in the demo" }),
  clickupField: (_i: string, _f: string, _v: string, _k?: string) => D({ ok: false, error: "not available in the demo" }),
  clickupFieldClear: (_i: string, _f: string) => D({ ok: false, error: "not available in the demo" }),
  clickupEdit: (_i: string, _p: Record<string, unknown>, _u?: number) => D({ ok: false, error: "not available in the demo" }),
  clickupTag: (_i: string, _t: string, _o: boolean) => D({ ok: false, error: "not available in the demo" }),
  /* An empty list rather than an error: the picker still offers what the demo
     board itself uses, which is the whole of what a demo has. */
  clickupTags: (_i: string) => D({ ok: true, tags: [] as string[] }),
  prsInbox: () => D({ ok: true, items: [] as InboxItem[], at: 0 }),
  prsInboxAct: (_b: { act: string }) => D({ ok: false, error: "not available in the demo" }),
  clickupSprints: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  clickupMove: (_i: string, _l: string, _f?: string) => D({ ok: false, error: "not available in the demo" }),
  clickupCreate: (_l: string, _c: { name: string }) => D({ ok: false, error: "not available in the demo" }),
  clickupChecklistAdd: (_i: string, _n: string) => D({ ok: false, error: "not available in the demo" }),
  clickupChecklistItemAdd: (_c: string, _n: string) => D({ ok: false, error: "not available in the demo" }),
  clickupChecklistCheck: (_c: string, _i: string, _d: boolean) => D({ ok: false, error: "not available in the demo" }),
  clickupCommentEdit: (_i: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  clickupCommentReplies: (_i: string) => D({ ok: false as const, error: "not available in the demo" } as { ok: true; data: { replies: TaskReply[] } } | { ok: false; error: string }),
  clickupCommentReply: (_i: string, _t: string) => D({ ok: false, error: "not available in the demo" }),
  clickupCommentResolve: (_i: string, _o: boolean) => D({ ok: false, error: "not available in the demo" }),
  clickupCommentDelete: (_i: string) => D({ ok: false, error: "not available in the demo" }),
  reminders: (_w?: "live" | "upcoming" | "history") => D({ ok: true, reminders: [] }),
  remind: (_b: { taskUuid?: string | null; title: string; civil: string; zone?: string; root?: string | null }) => D({ ok: false, error: "not available in the demo" }),
  reminderAck: (_i: string) => D({ ok: false }),
  reminderCancel: (_i: string) => D({ ok: false }),
  reminderSnooze: (_i: string, _m: number) => D({ ok: false }),
  issuesList: (_r: string, s = "open", q = "", a = "") => D(demo.issues(s, q, a)),
  issueDetail: (_r: string, n: number) => D(demo.issueDetail(n)),
  // No linked pull requests in the demo: the fixtures have no GitHub graph
  // behind them, and an invented link is a link somebody would click.
  issuePrs: (_r: string, _n: number) => D({ ok: true, prs: [] }),
  flightPlans: (_r?: string, _s?: string) => D({ ok: false, enabled: false, plans: [] as Record<string, unknown>[], error: "not available in the demo" }),
  flightPlanRevision: (_id: string, _n: number) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; revision?: { n: number; planMd: string; createdAt: number; by: string }; error?: string }),
  flightMockupUrl: (_id: string, _n: number) => "",
  flightPlan: (_id: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; plan?: Record<string, unknown>; version?: number; run?: import("./flightPlan.ts").Run | null; error?: string }),
  flightPlanNew: (_b: { root: string; title: string; request: string; visual: boolean; size?: string; taskId?: string; as?: string }) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; plan?: Record<string, unknown>; ticket?: string; error?: string }),
  flightPlanPreflight: (_id: string, _cap?: number) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; run?: { id: string; state: string }; error?: string }),
  flightPlanGo: (_id: string) => D({ ok: false, error: "not available in the demo" }),
  flightPlanNoGo: (_id: string, _r: string) => D({ ok: false, error: "not available in the demo" }),
  flightPlanLaunch: (_id: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; window?: string; worktree?: string; branch?: string; error?: string }),
  flightRuns: (_r?: string) => D({ ok: false, runs: [] as import("./flightPlan.ts").Run[], error: "not available in the demo" }),
  flightPreflightTarget: (_r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; target?: PreflightTarget; error?: string }),
  flightRunGo: (_id: string) => D({ ok: false, error: "not available in the demo" }),
  flightFinding: (_r: string, _f: string, _a: string | null, _n: string) => D({ ok: false, error: "not available in the demo" }),
  flightHold: (_r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; held?: boolean; told?: number; error?: string }),
  flightResume: (_r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; held?: boolean; error?: string }),
  flightRaiseBudget: (_u: number, _s: "day" | "week") => D({ ok: false, error: "not available in the demo" } as { ok: boolean; capUsd?: number; until?: number; error?: string }),
  flightAnswer: (_p: string, _a: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; error?: string }),
  settingAt: (_id: string, _r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; value?: unknown; scopedSet?: boolean; env?: { name: string; value: string } | null; error?: string }),
  settingAtGlobal: (_id: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; value?: unknown; flowRoles?: FlowRoleRow[]; env?: { name: string; value: string } | null; error?: string }),
  settingAtSet: (_id: string, _v: unknown, _r: string) => D({ ok: false, error: "not available in the demo" } as { ok: boolean; applied?: boolean; error?: string }),
  termAgentTicket: (_c: string, _p: string, _y: boolean, _t: string) =>
    D({ ok: false, error: "not available in the demo" }),
  terminalImage: (_d: string) => D({ ok: false, error: "not available in the demo" }),
  openShell: (_r: string) => D({ ok: false, error: "not available in the demo" }),
  tmuxStatus: () => D({ ok: false, bin: { available: false, source: "none", path: "", version: null, reason: "demo" }, capability: { available: false, reason: "demo" }, confMode: "append", override: "", overrideActive: false, broken: false, brokenReason: "", restoreEnabled: false, resumeMode: "lazy", prefix: "", terminal: "engine", source: "auto", lastCaptureAt: null, crashLoop: null }),
  tmuxConfSave: (_m: string, _o: string) => D({ ok: false, error: "not available in the demo" }),
  tmuxSettingsSave: (_f: object) => D({ ok: false, error: "not available in the demo" }),
  tmuxReset: () => D({ ok: false, error: "not available in the demo" }),
  tmuxRestoreAction: (_a: string, _m?: string) => D({ ok: false, error: "not available in the demo" }),
  tmuxLiveWindow: (_r: string, _n: string, _p?: string) => D({ ok: true, window: null }),
  tmuxWindows: (_s: string) => D({ ok: false, windows: [] }),
  tmuxWindowOp: (_o: string, _b: object) => D({ ok: false, error: "not available in the demo" }),
  issuesWork: (_repo?: string) => D(demo.issuesWork()),
  issueStart: (_r: string, _n: number, _m: StartMode) => D({ ok: false, error: "not available in the demo" }),
  issueFinish: (_r: string, _n: number, _f?: boolean) => D({ ok: false, error: "not available in the demo" }),
  issueClaim: (_r: string, _n: number, _c?: string) => D({ ok: false, error: "not available in the demo" }),
  issueComment: (_r: string, _n: number, _b: string) => D({ ok: false, error: "not available in the demo" }),
  issueState: (_r: string, _n: number, _c: boolean) => D({ ok: false, error: "not available in the demo" }),
  // Fabricated, like the rest of the demo: a fictional dev machine with the
  // Acme Shop services listening and a plausible load. Clearly a showcase, not
  // this machine — the demo ships to GitHub Pages with no server behind it.
  machinePorts: () => D(demo.machinePorts()),
  machineResources: (l = 40) => D(demo.machineResources(l)),
  machineOrphans: (_f = false) => D(demo.machineOrphans()),
  machineOrphanStop: (_p: number) => D({ ok: false, error: "not available in the demo" }),
  machineDiskClean: (_f = false) => {
    const v = demo.diskDemoVariant();
    if (v === "fail") return Promise.reject(new Error("the scan took too long and was stopped"));
    // An agent preparing a clean: the plan arrives, then the staged request, as it would from the door.
    if (v === "staged") queueMicrotask(() => latchStage({ id: "diskclean.stage", a: { ids: "docker:cache\nworktree:/home/dev/code/orbit-ORBIT-1042\ndocker:volumes-used" } }, "orbit-helper"));
    return D(demo.machineDiskClean(v));
  },
  machineDiskCleanKept: () => D({ report: null }),
  machineDiskCleanRun: (ids?: string[], _at?: number, _d = false) => D(demo.machineDiskCleanRun(ids)),
  machineDiskExplain: () => D({ ok: false, error: "unavailable in the demo" }),
  machineDiskExplainCancel: () => D({ ok: false }),
  // The demo runs on nobody's machine: there is no session to reserve memory in.
  memoryReserve: () => D({ state: "not-applicable", want: 0, levels: [], missing: [], why: "The demo runs no local processes." } as MemoryReserveReport),
  setMemoryReserve: (_action: "apply" | "undo") => D({ ok: false, error: "unavailable in the demo", report: { state: "not-applicable", want: 0, levels: [], missing: [], why: "The demo runs no local processes." } } as MemoryReserveResult),
  machineSpace: (r: string) => D(demo.machineSpace(r)),
  machineKill: (_p: number) => D({ ok: false, error: "not available in the demo" }),
  machineLocks: () => D({ locks: [], scanned: 0, error: "not available in the demo" }),
  machineProcess: (pid: number) => D({ pid, comm: "", cmd: "", cwd: null, ageSec: null, ancestry: [], env: [], error: "not available in the demo" }),
  machineEnv: (_p: number, _k: string) => D({ ok: false, error: "not available in the demo" }),
  machineUnlock: (_p: string) => D({ ok: false, error: "not available in the demo" }),
  filesRead: (_r: string, rel: string, _ref?: string) => D(demo.filesRead(rel)),
  /* No git and no disk here, so there is nothing to write a ref's copy out of.
     Said rather than answered with a path that does not exist: the caller opens
     an editor on whatever comes back. */
  filesTemp: (_r: string, _rel: string, _ref: string) =>
    D({ ok: false as const, error: "the demo has no checkout to read a branch from" }),
  filesExist: (_r: string, rels: string[]) => D({ ok: true, here: rels }),
  filesRefs: (_r: string) => D({ ok: true, local: ["main", "feat/checkout-rewrite"], remote: ["origin/main", "origin/release"], head: "main" }),
  /* The demo has no machine to search — and saying so is the point: an empty
     result list would read as "your home directory is empty". */
  diskPlaces: () => D({ ok: false, home: "", roots: [], places: [], error: "the demo has no machine to search" }),
  volumes: () => D({ ok: false, devices: [], error: "the demo has no machine" }),
  network: () => D({ ok: false, entries: [], error: "the demo has no machine" }),
  remoteConnect: (_u: string) => D({ state: "error", error: "the demo has no machine" } as RemoteStep),
  remoteAnswer: (_s: string, _a: object) => D({ state: "error", error: "the demo has no machine" } as RemoteStep),
  remoteCancel: (_s: string) => D({ state: "error", error: "cancelled" } as RemoteStep),
  volumeAct: (_a: string, _i: string, _p?: string) => D({ ok: false, error: "the demo has no machine" }),
  diskIndexSearch: (_q: string) => D({ ok: false, hits: [], building: false, ms: 0, error: "the demo has no machine to search" }),
  diskFind: (_r: string, _q: string) => D({ ok: false, files: [], dirs: [], truncated: false, via: "", error: "the demo has no machine to search" }),
  /* The demo has no disk to keep a note on and no tmux to run a tab in. Said,
     rather than answered with an empty note that would swallow what was typed. */
  benchNote: (_r: string) => D({ ok: false, text: "", error: "the demo keeps no notes" }),
  benchNoteSave: (_r: string, _t: string) => D({ ok: false, text: "", error: "the demo keeps no notes" }),
  benchEnd: (_r: string, _s: number) => D({ ok: false, error: "not available in the demo" }),
  benchLive: (_r: string) => D({ ok: true, slots: [] as number[] }),
  benchEdit: (_r: string, _p: string) => D({ ok: false, live: false, error: "the demo has no editor to send a file to" }),
};

export const api = IS_DEMO ? demoApi : realApi;

/*
 * Two interfaces stood here and both are gone, for unrelated reasons.
 *
 * `PushDevice` described a Web Push subscription. That whole path was removed
 * — a service worker needs a secure context the phone never had — so there is
 * no device list left to type.
 *
 * `UsageWindow`/`UsageScopedWindow`/`UsagePayload` were not deleted but MOVED
 * and renamed: they are `QuotaWindow` and `ProviderUsage` in shared/types.ts
 * now, because the server and the panel both need them and a type the web
 * owned alone could not be shared. See the note there, which keeps the old
 * name reserved so a future `UsageWindow` cannot silently collide.
 */
