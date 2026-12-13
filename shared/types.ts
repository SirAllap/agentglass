// Shared event + analytics contract between server and web.
// Keep this file dependency-free so both sides can import it.
import type { LaunchMode } from "./launchModes.ts";
import type { NotifyKind, NotifyPrefs } from "./notifyPrefs.ts";
import type { AskedAlert, NotifyPayload } from "./notifyPayload.ts";
import type { CheckUsual } from "./checkBaseline.ts";
import type { InboxAnnotation } from "./pluginUi.ts";
import type { UiCmd } from "./uiActions.ts";

export type HookEventType =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "PermissionRequest"
  | "Notification"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop"
  | "PreCompact";

/** Raw payload posted by the Claude Code hook. */
export interface IngestBody {
  source_app: string;
  session_id: string;
  hook_event_type: HookEventType | string;
  /** Opaque retry key, unique within one source_app + session_id. */
  event_id?: string;
  /** Authoritative cost for this event when the sender already knows it. */
  reported_cost_usd?: number;
  payload?: Record<string, unknown>;
  /** The tmux pane the agent is running in (`%3`), when the sender is inside
   *  one. Only the hook can know this — see panewt.ts. */
  tmux_pane?: string;
  /** What the session is to the app, from its pane's AGENTGLASS_ROLE: the
   *  Lantern's own chat is an observer, never an agent stopped on a person. */
  role?: string;
  /** Optional transcript array (assistant/user messages with `usage`). */
  chat?: unknown[];
  summary?: string;
  model_name?: string;
  timestamp?: number; // ms; server stamps if absent
}

/** A normalized, stored event as returned by the API / WS. */
export interface WatchEvent {
  id: number;
  source_app: string;
  session_id: string;
  event_id?: string | null;
  hook_event_type: string;
  tool_name: string | null;
  tool_use_id: string | null;
  agent_id: string | null;
  agent_type: string | null;
  model_name: string | null;
  /** Coarse vendor for this event's model (providerOf), set at insert. NULL when
   *  the model never resolved. Per-event so a session that switched providers is
   *  attributed to the model that actually produced each event. */
  provider: string | null;
  is_error: number; // 0 | 1
  error_text: string | null;
  duration_ms: number | null; // filled on PostToolUse via pre→post pairing
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  /**
   * Every token class weighted by its own price and expressed in uncached input
   * tokens — one comparable number in place of four kinds of token that differ
   * by up to fifty times in what they cost.
   *
   * Derived on the server, where the price table lives, exactly as `cost_usd`
   * already is. Optional because an older server does not send it: absent means
   * unknown, and a reader must fall back to the raw classes rather than to 0.
   */
  equiv_tokens?: number;
  cost_usd: number;
  summary: string | null;
  timestamp: number; // ms
  payload: Record<string, unknown>;
}

export interface SessionRollup {
  session_id: string;
  source_app: string;
  model_name: string | null;
  /** Directory the session ran in — what a resume needs to run in the right
   *  place. Null for rows recorded before the column existed. */
  project_path?: string | null;
  /** The exact checkout it ran in, when that isn't the repo root — a linked
   *  worktree or a monorepo subdir. This is what tells two agents apart when
   *  several are working the same project on different branches. */
  cwd_path?: string | null;
  /** What this session is called. `custom_title` is a rename by hand and wins;
   *  `ai_title` is the one the agent generated. Both come from the transcript,
   *  so they're absent for hook-only sessions. Use sessionTitle() rather than
   *  reading them directly — the precedence is the whole point. */
  custom_title?: string | null;
  ai_title?: string | null;
  /**
   * The first thing you asked this session to do.
   *
   * Only present when there is no title, because that is the only time it is
   * needed — and it is what stops a list of thirty rows all reading
   * `agentglass:cd3fa401`. Derived from the `UserPromptSubmit` event that is
   * already in the database, so it names sessions recorded long before anyone
   * thought to write a title.
   */
  first_prompt?: string | null;
  /** What this session's edits touched that a reviewer should read first, one
   *  entry per kind and file (see `shared/riskFlags.ts`). Absent when none of
   *  its edits raised anything. */
  risks?: SessionRisk[];
  started_at: number;
  ended_at: number | null;
  last_seen: number;
  event_count: number;
  tool_count: number;
  error_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  /** Weighted tokens in uncached-input units — see WatchEvent.equiv_tokens.
   *  Optional: absent means an older server, not zero. */
  equiv_tokens?: number;
  cost_usd: number;
}

export interface CostByModel {
  model_name: string;
  /**
   * True when at least one raw model id folded into this row has no rate in
   * the price table, so any cost here the provider did not report exactly is
   * a fallback at DEFAULT_PRICE. Optional — an older server does not send it,
   * and absent means unknown rather than false.
   */
  unpriced?: boolean;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  /** Weighted tokens in uncached-input units — see WatchEvent.equiv_tokens.
   *  Optional: absent means an older server, not zero. */
  equiv_tokens?: number;
  cost_usd: number;
  sessions: number;
}

export interface ToolLatencyStat {
  tool_name: string;
  /** Every invocation — the count the totals row and the per-app rollup
   *  also use, so the panels agree. */
  calls: number;
  /**
   * How many of those calls the percentiles were actually computed from.
   *
   * A percentile is only as good as its sample, and a Post without a paired
   * Pre contributes a call but no duration — normal for the OTLP-logs path
   * and for hook payloads with no tool_use_id. So "200 calls · p95 5ms"
   * could be five milliseconds measured twice, and nothing on the wire said
   * so. Optional: an older server does not send it, and a missing value
   * means unknown, not zero.
   */
  timed?: number;
  errors: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  avg_ms: number;
  total_ms: number;
}

export interface TimeBucket {
  t: number; // bucket start, ms
  events: number;
  errors: number;
  cost_usd: number;
  tokens: number;
}

/**
 * One UTC day of the fleet, from the retention rollup, the live events, or
 * both — the day the prune's cutoff falls in is split across the two and is
 * only whole once they are added.
 *
 * Day-grained on purpose. Everything here survives being folded into a daily
 * summary; a percentile does not (a mean of p95s is a p95 of nothing), so the
 * mean is the only latency this shape can honestly carry.
 */
export interface UsageDay {
  /** YYYY-MM-DD, UTC. */
  day: string;
  events: number;
  tool_calls: number;
  tool_errors: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  /** Weighted tokens in uncached-input units — see WatchEvent.equiv_tokens.
   *  Optional: absent means an older server, not zero. */
  equiv_tokens?: number;
  cost_usd: number;
  sessions: number;
  /** Mean tool duration, ms. */
  avg_ms: number;
}

/** The daily series plus what it is honest about: where day summaries end and
 *  whole events begin, and how long events are kept in the first place. */
export interface UsageHistory {
  days: UsageDay[];
  /** UTC day the retention boundary falls in; null when nothing is pruned. */
  seam_day: string | null;
  /** AGENTGLASS_RETENTION_DAYS. 0 means events are never pruned. */
  retention_days: number;
  /** Oldest day the rollup holds, or null when it is empty. */
  rollup_from: string | null;
}

/** Named `QuotaWindow`, not `UsageWindow`: that name used to belong to the
 *  Anthropic-specific `{ utilization, remaining, resets_at }` in
 *  web/src/lib/api.ts. Two differently-shaped types under one name, in a
 *  file that consumed both, was a trap. That shape and its last consumer
 *  were deleted once this feature replaced them, but the distinct name is
 *  kept so a future `UsageWindow` cannot silently collide again. */
export type QuotaWindow = {
  /** "5h", "weekly" — derived from the provider's window length. */
  label: string;
  /** Window length in minutes, so consumers can order short-before-long
   *  without parsing the label back into a number. */
  minutes: number;
  usedPercent: number;
  /** ISO 8601, or null when the provider does not say. */
  resetsAt: string | null;
};

export type ProviderUsage = {
  provider: "anthropic" | "codex" | "opencode" | "antigravity";
  /** How the provider is named on screen. */
  label: string;
  available: boolean;
  windows: QuotaWindow[];
  /** Plan name where the provider reports one ("plus", "max"). */
  plan?: string;
  /** When this reading was taken, epoch ms. Live for Anthropic; the last
   *  recorded turn for Codex. Absent when there is no reading. */
  observedAt?: number;
  /** Why there is nothing, when there is nothing. Rendered to the user, so it
   *  is a sentence rather than an error code. */
  note?: string;
  /** Set when a plugin lists several logins for this provider: which one this
   *  row reads. Label and plan are the plugin's user-chosen words, never an
   *  email or an id. */
  account?: { label: string; plan: string; active: boolean };
  /** Set on a row for an account the person added here (not a plugin's): its
   *  id, label and the NAME of the source it reads. Never a credential. */
  ownAccount?: { id: string; label: string; source?: string };
  /** Where the numbers come from, in the provider's own words. OpenCode Go says
   *  "this PC": its windows are computed from the turns agentglass ran here,
   *  which under-read the console's own count. */
  source?: string;
  /** The console's reading, when the person asked for it. Never the main
   *  number: it is a calibration line under the local ones. */
  calibration?: { at: number; windows: QuotaWindow[] };
  /** Tokens per UTC day from the same recorded steps, newest last. */
  daily?: { day: string; tokens: number }[];
  /** A dollar total when the provider has numbers but no quota windows — the
   *  per-model totals from the engine's own stats. Never a substitute for a
   *  window: the chip names it as a spend, with the span it covers. */
  spend?: { usd: number; window: string };
  /** Whether a console key is stored. Set/unset only: the key itself never
   *  travels to a browser. */
  usageKey?: boolean;
  /** Why the last console read failed, when one did: a sentence, never a number. */
  usageNote?: string;
};

export interface SkillUsage {
  skill: string;
  calls: number;
  /** Cost attributed to this skill (events charged to the running skill). */
  cost_usd: number;
  last_used: number;
  /** Run counts across the window, oldest bucket first. */
  buckets: number[];
}

export interface AppUsage {
  source_app: string;
  events: number;
  sessions: number;
  tool_calls: number;
  cost_usd: number;
  tokens: number;
}

export interface TypeCount {
  hook_event_type: string;
  count: number;
}

/** A skill or slash-command discovered on disk, joined with its recorded usage. */
export interface SkillInfo {
  name: string;
  kind: "skill" | "command";
  description: string;
  argument_hint: string | null;
  /** Canonical origin: "user" or the project dir name (e.g. "shop-api"). */
  source: string;
  /** How many locations define it (worktree copies collapse into one entry). */
  copies: number;
  path: string;
  /** When the skill was ADDED: git first-commit date where available,
   *  otherwise the oldest file mtime across copies (checkout mtimes cluster,
   *  so git dates are strongly preferred for "newest" sorting). */
  added: number;
  /** Runs recorded in the events DB (bounded by retention). */
  calls: number;
  last_used: number | null;
  /** Cost attributed to this skill's runs (bounded by retention). */
  cost_usd: number;
  /** Derived grouping for discovery (e.g. "testing & QA", "PRs & review"). */
  category: string;
  /** The "Use when…" sentence extracted from the description, if present. */
  when_to_use: string | null;
}

export interface StatsSummary {
  totals: {
    events: number;
    sessions: number;
    tool_calls: number;
    /** Every errored event, whatever kind — the honest "how much went wrong". */
    errors: number;
    /**
     * Errors that were a tool call failing. The only numerator `tool_calls` is
     * a legitimate denominator for: `errors` also counts LLM spans and
     * notifications, which never enter `tool_calls`. Optional so an older
     * server's payload still renders — treat a missing value as unknown, not 0.
     */
    tool_errors?: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_creation_tokens: number;
    cache_read_tokens: number;
    /** Weighted tokens in uncached-input units — see WatchEvent.equiv_tokens.
     *  Optional: absent means an older server, not zero. */
    equiv_tokens?: number;
  };
  by_model: CostByModel[];
  tool_latency: ToolLatencyStat[];
  timeline: TimeBucket[];
  top_skills: SkillUsage[];
  by_app: AppUsage[];
  by_type: TypeCount[];
  /** Event counts by day-of-week × hour (length 168 = 7*24), local time. */
  heatmap: number[];
  window_ms: number;
  /** Wall-clock ms when the server process started — what the header's
   *  uptime counts from. Absent in demo mode, where nothing is "up". */
  server_started_at?: number;
  /** The price catalogue currently used for locally estimated spend. */
  pricing?: {
    source: "bundled" | "live" | "user";
    updated_at: string;
    provider?: "litellm";
  };
  /**
   * AGENTGLASS_RETENTION_DAYS, so the window chips can tell the truth.
   *
   * Every number in this object comes from the events table, which is pruned
   * at that many days — so a window longer than it is answered with less data
   * than its own label claims. 0 means nothing is pruned and every window is
   * exactly what it says. Absent in demo mode's older payloads.
   */
  retention_days?: number;
}

/** One tmux window, as tmux itself reports it. The panel renders these as its
 *  own tabs; tmux stays the source of truth for which is active. `flags` is
 *  tmux's own marks (`*` current, `-` last, `!` bell, `#` activity, `Z` zoomed),
 *  passed through rather than interpreted server-side. */
export interface TmuxWindow {
  /** tmux's own id for the window (`@3`). Stable for the window's whole life,
   *  which the index is not: killing a window renumbers the ones after it when
   *  `renumber-windows` is on. Commands target this; the index is for display. */
  id: string;
  index: number;
  name: string;
  active: boolean;
  flags: string;
  /** The name agentglass gave this window, pinned in `@agx-given`; a rename by
   *  hand changes `name` and leaves this. */
  given?: string;
  /** The card this window was opened for, pinned in `@agx-card`. */
  card?: string;
  /** tmux's own description of how the window is split (`#{window_layout}`),
   *  kept so a restore brings it back split the same way. */
  layout?: string;
  /**
   * A prompt tmux would have drawn, handed to the panel instead.
   *
   * While the panel owns the status line there is no row for tmux to draw a
   * command prompt into, so `prefix ,` and `prefix .` set a window option here
   * rather than prompting. The server reads it on its next sweep, clears it,
   * and the panel opens its own input on that window. Absent almost always —
   * it exists for the one sweep between the keystroke and the panel reacting.
   */
  ask?: "rename" | "move";
  /**
   * A phone is looking at a pane in this window right now.
   *
   * Not something tmux reports — it is read back off our own grouped sessions,
   * which are named after the pane they joined. It is here because a phone is
   * otherwise completely invisible from the desk: it shares the window, so what
   * it does (a reflow, a moved cursor, a pane that scrolls on its own) arrives
   * with nothing to attribute it to. Absent, rather than false, when nobody is.
   */
  phone?: boolean;
  /**
   * What the agent in this window is doing — the most urgent of its panes'
   * (see `shared/windowStatus.ts`).
   *
   * Derived server-side from the agents' own events, not from tmux's activity
   * flag: the flag fires on any output — an agent still working, nvim
   * redrawing, every window at once when the desk re-attaches — none of which
   * is a state. `done` means a turn ended and the desk has not looked at this
   * tab since; looking makes it `idle`. Absent when no pane in the window holds
   * an agent, which is a different answer from `idle`.
   */
  status?: import("./windowStatus.ts").WindowStatus;
  /**
   * The tab group this window was put in by hand — tmux's `@agx-group` window
   * option. Absent means "group it by its folder", which is the default.
   */
  group?: string;
  /** Pinned first in its group — the `@agx-pin` window option. */
  pinned?: boolean;
  /** The active pane's directory. */
  cwd?: string;
  /**
   * The project that directory belongs to — the main checkout's root, so every
   * worktree of one repository answers the same. Null when the directory is in
   * no repository; absent while the server is still finding out (one sweep).
   */
  repo?: string | null;
  /**
   * How big tmux is drawing this window right now.
   *
   * Here because `phone` cannot answer the question the desk actually has. A
   * phone that attached without asking for a fit costs the desk nothing, so a
   * notice fired on `phone` would cry wolf on the common case; the observable
   * that matters is *this window is narrower than my terminal*, and it is this
   * pair against the client size on the same frame.
   *
   * Compare COLUMNS only. Measured: a 200x50 client gives a 200x49 window
   * because tmux spends a row on the status line, so a rows comparison
   * false-positives by one on every desk that has a bar.
   *
   * Absent, rather than 0, when tmux did not answer with a size — a 0 reads as
   * "narrower than everything" and would put the notice on a window nobody has
   * touched. Guard for it (`w.cols && w.cols < client.cols`) rather than
   * defaulting it.
   */
  cols?: number;
  rows?: number;
  /**
   * The window's process has exited and tmux kept the pane (`remain-on-exit
   * failed`): a corpse with a status line. `exit` is the status it left and
   * `diedAt` when, in ms. Read off the active pane in the call that already
   * lists the windows; absent while the pane is alive.
   */
  dead?: boolean;
  exit?: number;
  /** The signal that killed it (`pane_dead_signal`), when one did; `exit` is then 0 and says nothing. */
  signal?: number;
  diedAt?: number;
  /**
   * Rebuilt by the last restore after a reboot and not yet acted on. The pane
   * is a plain shell with the old scrollback; nothing was started for it.
   * `was` names the agent the pane was running before (its title), `resume`
   * the conversation id a Resume would continue, and `restoredAt` stamps the
   * restore so a dismissal can never outlive the next one. The mark is cleared
   * by Resume and Plain shell; Not now puts it away with `restoredDismissed`
   * and leaves it, so the window keeps its card.
   */
  restored?: boolean;
  was?: string;
  resume?: string;
  restoredAt?: number;
  /**
   * The person put the restore banner away. The mark and its card stay; the
   * desk is simply not announced again until the next restore.
   */
  restoredDismissed?: boolean;
  /**
   * A project's orchestrator seat is sitting in this window right now —
   * joined server-side on the seat's `adoptedPane` via `windowOfPane`, not a
   * field tmux reports. Absent, rather than false, when nobody is seated here.
   */
  seat?: boolean;
}

/**
 * A tmux pane in the window on screen, and where it sits on the grid.
 *
 * Reported because the app cannot see it any other way. tmux draws its splits
 * INSIDE one terminal — a single xterm, one DOM element — so from the browser
 * there is nothing to hover: no element per pane, no boundary, no hit test.
 * With the geometry in hand the pointer's cell answers "which pane is this",
 * and tmux is told to select it.
 *
 * Bounds are inclusive cell coordinates in the window's own grid, exactly as
 * tmux reports them, and that grid is the terminal's — so a cell in the xterm
 * is a cell here with no conversion.
 */
export interface TmuxPane {
  /** tmux's own id (`%7`), which is what `select-pane` takes. */
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  active: boolean;
  /**
   * The window has a pane zoomed.
   *
   * Carried on every pane because it invalidates all of their geometry at once:
   * a zoomed pane covers the window while the others still report the bounds
   * they had, so more than one pane claims the same cell and "which pane is
   * under the pointer" has no answer worth acting on.
   */
  zoomed: boolean;
}

/**
 * The /terminal/pty protocol, server → client.
 *
 * The newest wire in the app and, until this, the only one with no contract at
 * all: the server hand-rolled each frame inside `ctl()`, the desk declared a
 * bag of optional fields at its `onmessage`, and the phone declared a DIFFERENT
 * bag at its own. Three descriptions of one protocol, and only ever two of them
 * were edited together — which is not a hypothesis. `TmuxWindow` above is the
 * payload of the `tmux` frame and has been in here all along; the frame that
 * carries it was not.
 *
 * What that cost, concretely: rename `by` on the `pane` frame, or fold `cols`
 * and `rows` into a `size` object, and the server and the desk stay green while
 * the phone silently loses its "you are seeing 80 of 200 columns" hint and
 * keeps a fitted UI over a window that is no longer fitted — the exact failure
 * TerminalView.tsx's own comment records as having shipped once.
 *
 * A discriminated union rather than one wide interface, so each end must narrow
 * on `t` before it can read a field, and so a field can only be read from the
 * frame that actually carries it.
 *
 * Binary frames are not in here and cannot be: they are raw pty bytes with no
 * envelope, which is the point of them.
 */
export type PtyServerFrame =
  /**
   * The shell is up. Sent exactly once per socket.
   *
   * `pane` is the tmux window's REAL size and is present only for a pane
   * attach: a phone needs it to know it is looking at a slice, because without
   * a fit tmux renders at the desk's width and the columns past the phone's own
   * never arrive. `resize` is false on the backends with no pty behind them,
   * where there is no TIOCSWINSZ to make. `engine` says the shell is the app's
   * own tmux, whose `tmux` frame with the window list follows within a sweep.
   */
  | { t: "ready"; mode: "pty" | "pipe"; shell: string; cwd: string; resize: boolean; engine?: boolean; noTmux?: boolean; pane?: { cols: number; rows: number } }
  /**
   * The window changed size under an attach that is already open.
   *
   * The second writer of what `ready.pane` said once. `fit` is whether this
   * client is still the one the window is sized to, and `by` is who moved it.
   *
   * `"phone"` is this client's own width control coming back as a fact. It is
   * not bookkeeping: `window-size largest` means the window is as wide as the
   * widest client, so asking for 60 columns moves the real window ONLY when
   * nothing wider is attached — and nothing used to say which of those had
   * happened. The screen inferred it by comparing the one size it had ever been
   * told against the width it was asking for when it was told, and at a fresh
   * attach those are equal for a reason that has nothing to do with this phone:
   * an 80-column desk and an 80-column default. So a phone at 60 in front of an
   * 80-column desk claimed the window was 60 "for the computer too" while
   * twenty columns were falling off the right. Answering with the window's real
   * size after every resize is what makes the claim checkable instead of
   * guessed.
   */
  | { t: "pane"; cols: number; rows: number; fit: boolean; by: "desk" | "phone" }
  /**
   * tmux, as the server's twice-a-second sweep sees it.
   *
   * `session`, `prefix` and `client` ride only on the active frame — there is
   * no session to name when tmux has gone — so they are optional here and the
   * inactive frame is `{ active: false, windows: [], panes: [] }`.
   */
  | {
      t: "tmux"; active: boolean; windows: TmuxWindow[]; panes: TmuxPane[]; session?: string | null;
      /**
       * The pane tmux has selected in the window on screen — the one this
       * client is looking at, split or not.
       *
       * `panes` is geometry to choose between, so it is empty for a window that
       * is not split. This is identity, and it is reported either way: a tab is
       * one pane, and the bar over a worker's tab looks its row up in
       * `/agents/named` by this id.
       */
      pane?: string;
      prefix?: string[]; client?: { cols: number; rows: number } | null;
      /** The tmux socket this shell is on; quoted by the "Can't reach tmux" card. */
      socket?: string;
      /**
       * Every session on this socket with a window in it.
       *
       * The tab strip shows the session its own client is attached to, so a
       * window opened elsewhere is invisible — and switching the client onto
       * it takes somebody's own four windows off the screen. This is what lets
       * the strip OFFER the others instead: the person chooses.
       */
      sessions?: { id: string; name: string; windows: number; locked?: boolean; /** When tmux made it, seconds since the epoch. */ created?: number }[];
      /** This shell is on agentglass's OWN tmux, not the machine's. The panel
       *  hides "Use tmux's bar" there: that server keeps its status line off by
       *  design — the config gate refuses any config that turns it on — so the
       *  button would offer a bar that cannot arrive. */
      engine?: boolean;
      /**
       * A tmux popup — the scratch — is drawn over this terminal right now.
       *
       * A popup is a second client on the same server and tmux paints it INTO
       * this screen: same windows, same panes, same geometry, different pixels.
       * So anything the app draws on a pane has to stand down while it is up,
       * or it hovers over a popup on a pane nobody can see.
       */
      popup?: boolean;
      /** Phones attached to this tmux on a mirror session of their own. The
       *  panel says so quietly; nothing else on the desk changes. */
      phones?: number;
    }
  /**
   * A window this socket was asked to open, and the pane it landed on.
   *
   * Answered rather than left to the poll, because the poll cannot tell the
   * caller WHICH tab is theirs. `/terminal/panes` is re-read every couple of
   * seconds and a phone that guessed "the newest one" would open whatever the
   * desk happened to create in the same beat. The id is the only unambiguous
   * answer, and it is what lets a `+` land the user inside the thing they just
   * asked for instead of next to it.
   *
   * `cwd` is the directory the window was actually opened in — the project
   * root, not the pane's subdirectory — so a client can say where it went
   * without asking a second question.
   */
  | { t: "opened"; pane: string; window: string; cwd: string; session: string }
  /**
   * That window did not open, and why — which is NOT a `fatal`.
   *
   * `fatal` means this socket is over: the client paints "Disconnected" and the
   * pane it was showing goes with it. A `+` that could not work out which
   * project the pane is in has broken nothing, and answering it with the frame
   * that tears the terminal down would turn a button that did not work into a
   * terminal that died.
   */
  | { t: "openfail"; error: string }
  /** The answer to a `cmd: "issue"`: `n` is the request number the client sent. */
  | { t: "issue"; n?: number; ok: boolean; error?: string; reused?: true }
  /** The shell ended by itself. The socket closes right behind this. */
  | { t: "exit"; code: number | null }
  /** The server is refusing, and saying why — "that pane is gone", a disabled
   *  terminal, a shell that would not spawn. The one control frame the phone
   *  puts on screen verbatim, because it is an answer somebody can act on. */
  | { t: "fatal"; error: string };

/**
 * The /terminal/pty protocol, client → server.
 *
 * Everything under `t: "tmux"` is something a keybinding could already do, so
 * none of it adds capability to a socket that already carries a shell. Note
 * what is NOT here: a command string. The client sends a pull request number,
 * or a directory and a boolean, and the server builds what actually executes —
 * see ptyMessage, where that division is the security boundary.
 */
export type PtyClientFrame =
  /** Keystrokes, straight to the shell's stdin. */
  | { t: "in"; d: string }
  /** This client's grid. Also reflows the tmux window when the attach asked
   *  for a fit — see `fitWindow`. */
  | { t: "resize"; cols: number; rows: number }
  /** Show or hide tmux's own status line while the panel is drawing its own. */
  | { t: "tmux"; cmd: "status"; visible?: boolean }
  /** The browser tab this panel lives in went hidden or came back — see
   *  `document.hidden` in TerminalPanel.tsx. Lets the server pause the 500ms
   *  tmux tab-strip sweep for a tab strip nobody can see, without touching
   *  the session itself. */
  | { t: "visible"; hidden: boolean }
  /** Focus-follows-mouse inside tmux. The narrowest command here on purpose:
   *  it is the only one sent without a click behind it. */
  | { t: "tmux"; cmd: "selectpane"; pane: string }
  /**
   * Move the pane's scrollback by `lines` — negative back into history.
   *
   * A COUNT, not a key. That distinction is the whole of it: a finger on a
   * phone used to be turned into wheel events, and xterm answers a wheel on the
   * alternate screen with no scrollback by sending a CURSOR KEY — measured
   * through the shipped page against a real pane running `cat -v`, one drag
   * delivered 53 of them, a mix of ESC[B and ESC O B. At a shell those walk
   * history onto the prompt; in an agent's TUI they move the selection, and one
   * of the things they can move is an Allow/Deny gate. A scroll must never be
   * able to become a keystroke a program can act on, so when nothing is
   * listening for a mouse the page stops synthesising input altogether and asks
   * for this instead. The server drives tmux's own copy mode, which is exactly
   * what tmux does for a wheel when it HAS the mouse — the same intrusion on the
   * shared pane, reached without putting bytes on the pane's stdin.
   */
  | { t: "tmux"; cmd: "scroll"; lines: number }
  /** Open a review of pull request `number` in a window of the user's tmux.
   *  A NUMBER and a directory: the prompt and the binary are the server's.
   *  `recipe` names which entry of the Review menu — an ID the server looks up
   *  in its own catalogue, never the prompt itself, so this socket still cannot
   *  choose the text that reaches the agent. `card` is the tracker id the panel
   *  read off the branch, which the server has no way to work out. */
  | { t: "tmux"; cmd: "review"; number: number; root: string; recipe?: string; card?: string; mode?: LaunchMode }
  /** Start work on an issue in a window of the user's tmux. `agent` opens the
   *  CLI in it, `yolo` buys exactly one flag, and `title` is data that
   *  `sessionTitle` sanitises before it reaches an argv array. */
  | { t: "tmux"; cmd: "issue"; n?: number; cwd: string; name?: string; prompt?: string; agent?: boolean; yolo?: boolean; mode?: LaunchMode; title?: string; model?: string; effort?: string; kind?: string; reuse?: boolean; cardId?: string; subject?: string }
  /** The tab strip's four window commands, plus take-over. Kept in step with
   *  `TmuxAction` in server/src/tmuxctl.ts, which is what runs them. */
  /** `fit` sizes the tmux window to THIS client — see tmuxctl.ts, and the
   *  reason it exists: with a bigger client attached, `window-size largest`
   *  leaves the bottom of the pane below the panel. */
  /**
   * A new window running the agent, in the project the attached pane is in.
   *
   * The client sends no path and no command — not as a convenience, but because
   * this is the one frame on this socket that starts a program with the
   * permission prompts turned off, and a directory from the client would make
   * "where" a thing the UI could choose. The server reads
   * `#{pane_current_path}` off the pane this socket is attached to and rolls it
   * up to that checkout's git root, which is what "the project I am working in"
   * means on a machine whose windows live in worktrees. A `new-window` with no
   * `-c` lands in the session's default directory — the home directory on this
   * machine — and a phone that opens the agent in `~` has opened it in the
   * wrong repository, silently.
   *
   * `yolo` buys exactly one flag, the same division `cmd:"issue"` already
   * makes. It is a boolean rather than a string for that reason.
   */
  | {
      t: "tmux"; cmd: "agent"; yolo?: boolean; mode?: LaunchMode;
      /**
       * Which CLI, as an id from shared/agentKinds.ts.
       *
       * Absent means Claude, which is what this frame meant before the phone
       * had a menu — so every caller that predates it stays right without
       * passing a constant. Validated against the table on arrival: it decides
       * which executable runs, so it is an id or it is refused, never a string
       * that reaches a lookup.
       */
      kind?: string;
    }
  /**
   * Bring a past session back — the picker's "open this one".
   *
   * `id` is a transcript's name and `cwd` the checkout it ran in; both come
   * from `/agent/sessions`, and both are checked again on arrival because this
   * socket is reachable from a browser and they end up on a command line.
   * `split` puts it beside what is on screen instead of in a window of its own,
   * and `yolo` is the only flag the client may ask for — the binary and every
   * other argument are the server's.
   */
  | { t: "tmux"; cmd: "resume"; id: string; cwd: string; split?: boolean; yolo?: boolean; mode?: LaunchMode }
  /* `session` shows another tmux session in this strip. It is a `switch-client`,
     the same call the app used to make BY ITSELF when it opened a window
     elsewhere — which took four windows of somebody's own work off their screen.
     Asked for by a person it is the opposite: they know where they are going,
     and the strip they came from is one choice away. */
  /* `group` sets or clears a window's `@agx-group` (no `name` clears it);
     `pin` sets or clears `@agx-pin`, switched by `after`. */
  | { t: "tmux"; cmd: "select" | "new" | "kill" | "rename" | "move" | "takeover" | "fit" | "session" | "endsession" | "locksession" | "group" | "pin" | "restored" | "reopen" | "restart"; window?: string; name?: string; given?: string; card?: string;
      /** `restored` only: "resume" starts the agent the window was running, "dismiss" drops the card, "notnow" puts the banner away and keeps every card. */
      how?: "resume" | "dismiss" | "notnow";
      /** `fit` only: the asking panel's own grid. Range-checked on the server —
       *  it ends up in a `resize-window`, so it is a number to validate rather
       *  than to trust. */
      cols?: number; rows?: number;
      /** `move`: land AFTER the named window instead of before it. What the
       *  trailing drop zone at the end of the tab strip sends — it is the only
       *  way to make a window the last one. `pin`: pin (true) or unpin. */
      after?: boolean;
      /** `new` only: the project the panel is showing, so the tab opens in it.
       *  Without it tmux starts the window in the SESSION's directory, which is
       *  wherever the server happened to be launched from — for a desktop build
       *  that is the install checkout, so every new tab landed in agentglass's
       *  own tree instead of the repository on screen. Checked on the server
       *  against the workspace before it reaches a command line. */
      root?: string };

/**
 * Every key any member of a union carries, and what that key can hold.
 *
 * Generic on purpose and not written against `PtyClientFrame` directly: a
 * conditional type only distributes over a naked TYPE PARAMETER, so the
 * concrete-union spelling of this quietly collapsed to `keyof (A | B | …)` —
 * the keys COMMON to every frame, which is `t` and nothing else. Measured: the
 * server stopped compiling on fifteen lines that read a field the wire has
 * carried all along.
 */
type UnionKeys<T> = T extends unknown ? keyof T : never;
type UnionValue<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;

/**
 * A client frame as it comes off the socket: every field a maybe.
 *
 * Deliberately NOT `PtyClientFrame` itself, and this is a rule about the server
 * rather than a convenience. `JSON.parse` returns whatever a client felt like
 * sending; asserting it into the union above would tell the compiler that
 * `msg.d` is a string and `msg.cwd` is a path, and every runtime guard on this
 * socket would stop being required by anything. This socket is reachable from
 * the UI, so those guards are the whole defence.
 *
 * Derived from the union rather than written out again, because a second list
 * of the same field names is precisely what this contract exists to delete: a
 * rename in `PtyClientFrame` takes the key out of here, and the server stops
 * compiling at the line that reads it.
 */
export type PtyClientMessage = { [K in UnionKeys<PtyClientFrame>]?: UnionValue<PtyClientFrame, K> };

/** A tool call waiting at the gate, awaiting a remote approve/deny. */
export interface PendingGate {
  id: string;
  source_app: string;
  session_id: string;
  tool_name: string;
  summary: string;
  created: number;
  /**
   * Who is asking, in words — "agentglass · scratch:1 «AI»".
   *
   * Composed on the server because only the server can: the checkout comes from
   * the pane note the hook recorded, and the window name from tmux. The client
   * was building `${source_app}:${session_id.slice(0, 8)}` instead, which is a
   * project name and eight characters of a UUID and identifies nothing on a
   * machine with thirty worktrees of that project.
   */
  where?: string;
  /** The tmux pane it is running in, so the notification has somewhere to go. */
  pane?: string;
}

/** A gate request that has been resolved. `resolution` is who resolved it:
 *  a human from the dashboard, the timeout, a restart that found the window
 *  already closed, or a rule in config.json that denied it on arrival. The
 *  last three are why this record exists — an outcome nobody chose is exactly
 *  the one that must not disappear. */
export interface GateRecord extends PendingGate {
  expires: number;
  decision: "allow" | "deny";
  reason: string | null;
  resolution: "human" | "timeout" | "restart" | "rule" | null;
  decided_at: number | null;
  /** *Which* human — a paired device's name, or the address the answer came
   *  from. NULL when nobody decided: a timeout is not an actor, and neither is
   *  a restart. Also NULL on rows written before the column existed, which is
   *  why an absent value is never read as "this machine". */
  decided_by: string | null;
  /** 1 when it was denied on timeout whatever the machine's policy — an
   *  outward action. Absent on rows from before the column existed. */
  fail_closed?: number;
  /** The hold's own line, when it had one. */
  note?: string | null;
}

/**
 * One write the cockpit performed, kept.
 *
 * `actor` is the most the server can honestly assert. A paired device has its
 * own credential and the name somebody accepted when they paired it, so it is
 * named — "iPhone · 3f9c21", with the device id because an unnamed phone
 * defaults to "A device" and two of those must not read as one. Otherwise it is
 * a place rather than a person: `local` for the loopback caller — this
 * machine's dashboard — and the address for anything else.
 */
export interface ActionRecord {
  id: number;
  at: number;
  actor: string;
  /** The route, which is the verb: `/git/discard`, `/docker/rm`, `/gate/deny`. */
  action: string;
  /** What it was done to, already shortened for a list. Empty when there is
   *  nothing more specific than the route itself. */
  target: string;
  ok: boolean;
  /** The server's error text when it failed. */
  detail: string | null;
}

export interface Insight {
  id: string;
  severity: "info" | "warn" | "bad";
  kind: "loop" | "spend" | "errors" | "burn" | "cache";
  title: string;
  detail: string;
  session: string | null; // "source_app:session8"
  ts: number;
}

/** A runtime resource that lives outside every working tree. */
export type CollisionKind = "port" | "postgres" | "redis" | "sqlite" | "socket" | "datadir" | "env" | "compose";

/** One live session's side of a collision: where it runs and what it did. */
export interface CollisionParty {
  source_app: string;
  session_id: string;
  /** The checkout it runs in — the thing that is supposed to keep it apart. */
  checkout: string;
  /** How it touched the resource: a command it ran, a file tool it pointed at
   *  the path, or a process in its checkout that is listening on the port. */
  via: "command" | "file" | "listening";
  /** The command, path or listener, credentials masked. */
  evidence: string;
  ts: number;
}

/** Two or more live sessions, in different checkouts, on one resource. A
 *  possibility read out of what they ran, never a verdict. */
export interface Collision {
  kind: CollisionKind;
  /** The resource as a person names it: "port 3000", "postgres localhost:5432/acme_dev". */
  resource: string;
  parties: CollisionParty[];
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[]; // each begins with " ", "+" or "-"
}
/**
 * One changed file, as the Diff view lists it. No diff text.
 *
 * This exists because the view used to list `FileChange`, which describes
 * something else entirely: one agent's Edit call, with a database id, a session,
 * a tool name and the timestamp of the hook that recorded it. A file that git
 * says has changed has none of those, so every field was invented — the stamp
 * became "when the server was asked", the session became the literal string
 * "staged", and the id became a hash of the two. Every one of those inventions
 * turned into a bug the reader could see: times that were all the current clock,
 * groups called `git:unstaged`, and an id that changed when you ran `git add`,
 * which threw away the selection and the review tick with it.
 *
 * So: a row says what changed, where, how much and WHEN, and nothing about who
 * observed it. The diff text is a second request (`FileDiff`), because the list
 * is 400 rows and the reader is looking at one — carrying the hunks in the row
 * was 89% of a megabyte re-fetched every four seconds.
 */
export interface ChangeRow {
  /** `${repoRoot}\0${path}`. Stable across staging, across polls, across edits,
   *  and unique between two worktrees holding the same relative path — which is
   *  the whole reason a hash of anything else was wrong. */
  key: string;
  repoRoot: string;
  /** The branch the checkout is on, so the list can head a section with the
   *  thing the work is called rather than a folder name. */
  branch: string;
  /** Relative to `repoRoot`. Absolute paths are a rendering decision, not a
   *  storage one, and every consumer wants the short form. */
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "typechange";
  /** In ONE row. `git status` reports a partially staged file as two states of
   *  one file; the old list emitted two rows with nothing to tell them apart. */
  staged: "none" | "partial" | "full";
  /** Where a rename came from. Computed before and never rendered, which made a
   *  rename look like a brand-new file with an empty diff. */
  oldPath?: string;
  additions: number;
  deletions: number;
  /** Both mean "there is no text to show", and both are things the panel has to
   *  SAY rather than answer with a blank pane and "0 hunks". */
  binary: boolean;
  tooBig: boolean;
  /** When the file changed. Working: the file's mtime. Committed: the commit's
   *  own date. Never the time of the request. */
  changedAt: number;
  ignored: boolean;
  outside: boolean;
  /** Committed mode only: which commit this row came from. */
  commit?: { hash: string; subject: string; author: string; at: number };
}

/** The other half: the text of one file's diff, fetched when a row is opened. */
export interface FileDiff {
  key: string;
  /** Changes whenever the content does — mtime+size while uncommitted, the
   *  commit hash once committed. The client keys its cache on this, so a row
   *  that has not changed is never re-fetched, and one that has cannot be
   *  served stale. */
  sig: string;
  hunks: DiffHunk[];
  /** The diff was cut off — a generated file with 40k changed lines is not
   *  something to render, and pretending it rendered is worse. */
  truncated: boolean;
  binary: boolean;
  error?: string;
}

/** What `/git/changes-v2` answers. `truncated` counts rows NOT sent, so the
 *  view can say so instead of silently ending a worktree short. */
export interface ChangeRowsResult {
  rows: ChangeRow[];
  truncated: number;
  /** Repos that failed to read, by root — one broken checkout must not empty
   *  the list for the other eighteen. */
  failed?: string[];
  /** Who is writing into each listed checkout: the live sessions whose edits
   *  landed there. More than one is a section that is several authors' work
   *  and cannot say which hunk is whose. Working mode only; absent from an
   *  older server, which is not the same as nobody. */
  authors?: TreeAuthorsInfo[];
}

/** One working tree and its live authors. See server/src/sharedtree.ts. */
export interface TreeAuthorsInfo {
  root: string;
  /** Newest writer first, each with the name the rest of the app gives it. */
  sessions: { id: string; name: string }[];
  /** Paths relative to `root` that more than one of them edited — the files
   *  whose diff is genuinely approximate as attribution — each with the names
   *  of exactly the sessions that edited it. */
  overlap: { path: string; sessions: string[] }[];
}

/** One thing that happened in a session, in order — a message or a tool run.
 *
 *  The conversation used to be prompts and assistant replies only, which left
 *  out everything the agent actually *did*: the file it edited, the command it
 *  ran, the search it made. That is most of the work, and without it the panel
 *  can't replace the terminal you'd otherwise read it in. */
export interface TimelineEntry {
  kind: "message" | "tool";
  ts: number;
  /** kind === "message" */
  role?: "user" | "assistant";
  text?: string;
  /** kind === "tool" */
  tool?: string;
  /** What it acted on: a file path, a command, a URL, a query. */
  target?: string | null;
  /** A Bash tool's own description of its intent, when it gave one. */
  note?: string | null;
  is_error?: boolean;
  duration_ms?: number | null;
  /** Links a tool run to its diff in `changes`, so an edit can show what it
   *  changed rather than only that it happened. */
  tool_use_id?: string | null;
  /** Which subagent produced this, when it wasn't the main thread.
   *
   *  Subagent turns report the *parent's* session id, so everything a fleet of
   *  them does lands on one timeline. Without this tag those runs are
   *  indistinguishable from the main thread's, and four agents working in
   *  parallel read as one very busy one. */
  agent_id?: string | null;
  agent_type?: string | null;
  /** What the tool answered, trimmed. Seeing only what an agent *ran* and never
   *  what came back is what still sends you to the terminal — a failing test and
   *  a passing one look identical without it. */
  output?: string | null;
  /** True when `output` is only the head of a longer result, so the UI can say
   *  so instead of implying the command was that quiet. */
  output_clipped?: boolean;
}

export interface SessionDetail {
  session_id: string;
  source_app: string;
  model_name: string | null;
  /** Where it ran — a resume has to start in the same directory. */
  project_path?: string | null;
  /** The linked worktree / subdir it actually ran in, if not the repo root. */
  cwd_path?: string | null;
  /** See SessionRollup — same fields, same precedence. */
  custom_title?: string | null;
  ai_title?: string | null;
  /**
   * The first thing you asked this session to do.
   *
   * Only present when there is no title, because that is the only time it is
   * needed — and it is what stops a list of thirty rows all reading
   * `agentglass:cd3fa401`. Derived from the `UserPromptSubmit` event that is
   * already in the database, so it names sessions recorded long before anyone
   * thought to write a title.
   */
  first_prompt?: string | null;
  started_at: number;
  ended_at: number | null;
  last_seen: number;
  events: number;
  tools: number;
  errors: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  /**
   * Weighted tokens in uncached-input units — see WatchEvent.equiv_tokens.
   *
   * The cache classes are not on this shape and never were, which is the whole
   * reason this pane's "Tokens" stat was input+output: not a decision, just the
   * two columns the query happened to select. They are summed in the query now
   * and weighted into this one figure rather than added to the type, since four
   * numbers here would only recreate the problem one field along.
   */
  equiv_tokens?: number;
  summary: string | null;
  tool_mix: { tool: string; n: number }[];
  subagents: { agent_id: string; agent_type: string; events: number }[];
  conversation: { role: "user" | "assistant"; text: string; ts: number }[];
  /** Messages and tool runs interleaved in time — what actually happened. */
  timeline: TimelineEntry[];
  changes: FileChange[];
}

export interface FileChange {
  id: number;
  timestamp: number;
  source_app: string;
  session_id: string;
  tool: string;
  file_path: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  /** git ignores this path. The list hides these by default — an agent's edit
   *  to build output is recorded like any other, and on a busy session that
   *  buries the edits worth reviewing. Absent means "not asked" / "unknown",
   *  which is never hidden. */
  ignored?: boolean;
  /** This path is not in the open project — not the scoped repo, and not any of
   *  its linked worktrees. A session of this project still writes notes and
   *  scratch files elsewhere, and those are recorded like any other edit; they
   *  are just not what you opened a project-scoped diff to read. Hidden by
   *  default, on the same terms as `ignored`. Absent (and always so on an
   *  unscoped instance, where there is no project to be outside of) means never
   *  hidden. */
  outside?: boolean;
  /** What this edit touched that a reviewer should read first — a secret, a CI
   *  definition, a lockfile, a migration, auth code, a large deletion — each
   *  with a one-line reason. Computed by `shared/riskFlags.ts` from the path and
   *  the added lines; absent on a change nobody ran the rules on (a commit from
   *  the log), which is "not checked", never "clean". */
  risks?: RiskFlag[];
}

export type RiskKind = "secret" | "ci" | "deps" | "migration" | "auth" | "deletion";
export interface RiskFlag {
  kind: RiskKind;
  /** One sentence, checkable against the diff: "an AWS access key was added". */
  reason: string;
  /** The line in the new file, when the rule matched a line rather than a path. */
  line?: number;
}
/** A session's flags, one per kind and file. */
export interface SessionRisk extends RiskFlag {
  file: string;
  /** The change it came from, so a diff that lists only the newest changes can
   *  still fetch the flagged one. */
  change?: number;
}

/** A tool call the server sees as still running: a PreToolUse with no matching
 *  Post yet, in a session that hasn't stopped. This is the authoritative "what's
 *  open right now" — independent of whether the Pre still lives in the client's
 *  bounded event buffer, which it may not on a busy fleet or after a reload. */
export interface OpenToolCall {
  session_id: string;
  source_app: string;
  tool_name: string;
  since: number; // ms — the PreToolUse timestamp
  /** The file this tool's own input said it would touch, when it named one.
   *  Null for Bash and for anything that writes nowhere in particular. */
  target?: string | null;
  /** When this session last showed evidence of being alive: the transcript
   *  growing, or the file above changing. Independent of the hook stream, which
   *  by definition has gone quiet while a call is open. Absent when there was
   *  nothing to read. */
  evidenceAt?: number;
  /** Which evidence the timestamp came from. `none` means no source was
   *  readable — deliberately not the same claim as "nothing happened". */
  evidenceKind?: "transcript" | "target" | "dir" | "none";
  /** The directory this call is running in, for tools whose only possible
   *  evidence is that something moved in it. */
  dir?: string | null;
  /** What the evidence supports. Absent from a server too old to send it, which
   *  the client reads as `unknown` rather than as good news. */
  liveness?: Liveness;
}

/**
 * What the evidence says about a running tool call.
 *
 * `unknown` is a real answer and is rendered as one: a WebFetch and a `curl`
 * leave nothing local behind, and claiming a hang we cannot see is how a
 * five-minute timer lost its credibility in the first place.
 *
 * `lost` is not a hang either — it is our own bookkeeping failing. The CLI
 * wrote more transcript after this call opened, so the result arrived and the
 * Post event did not.
 */
export type Liveness = "working" | "stuck" | "lost" | "unknown";

/**
 * The workspace views, in the rail's canonical order. Source of truth for the
 * *type*; the UI (web/src/components/workspace/views.ts) attaches the icons,
 * labels and hotkeys and re-exports this so both sides name one set.
 */
export type ViewId = "dash" | "git" | "diff" | "pr" | "docker" | "term" | "browser" | "tasks" | "agents" | "plugins" | "flightPlan" | "skills" | "manifest";

/**
 * A UI-navigation command from an external controller (a Stream Deck, a phone),
 * delivered to every client over the /stream socket (see the server's
 * POST /control). It drives only client-side view state — open a view, toggle
 * the workspace, cycle the theme — and executes nothing, which is why it can
 * ride the same read-only socket the dashboard already holds.
 */
export type ControlCmd =
  | { cmd: "view"; to: ViewId | "lantern" | "seat" | "chair" | "orchestrator" }
  | { cmd: "workspace"; open?: boolean }
  | { cmd: "esc" }
  | { cmd: "open"; what: "skills" | "help" | "palette" }
  /** The file finder (Ctrl+Shift+P) on one absolute path, the way a click on
   *  that path in a terminal opens it. `kind` is the server's reading of the
   *  spelling the caller sent: a trailing slash is a folder, anything else a
   *  file. The finder is always reading, so there is no mode. */
  | { cmd: "open"; what: "finder"; path: string; kind: "file" | "dir" }
  | { cmd: "theme"; dir?: 1 | -1; name?: string }
  | { cmd: "zoom"; dir: 1 | -1 | 0 }
  /** Any door in shared/uiActions.ts, by id. The older spellings above are
   *  aliases of entries there; this is the general one. */
  | UiCmd;

/** An agent asking the built-in browser to do one thing. Answered by whichever
 *  window is showing it, over POST /browser/result — see browserdrive.ts. */
/** What the Agent browser pane reports. Mirrors browseruse.ts, which explains
 *  why a symlink and a copy need different words for being broken. */
export interface BrowserUseStatus {
  cli: { state: "installed" | "dangling" | "missing"; path: string; target: string | null };
  skill: { state: "current" | "stale" | "missing" | "unshipped"; path: string; shipped: string | null };
  windows: number;
  desktop: boolean;
}

/** One open lane, as the Browser panel's quiet row and `lane list` show it. */
export interface LaneRow {
  id: string;
  /** Who opened it — self-asserted, like every `as`. */
  as?: string;
  container: "private" | "shared" | "named" | "ephemeral";
  name?: string;
  /** Signed in from the login vault: the box's name as Settings shows it ("Zen — Ubuntu"). */
  vault?: string;
  /** The same vault's internal id, for anything that reads it. */
  vaultId?: string;
  created: number;
  lastAsk: number;
}

/** A lane's one tab, as Electron main reads it off the lane's window. */
export interface LaneTab { id: string; url: string; title: string }

/** Guide mode, relay and observer to panel: what to draw for a guided tab.
 *  The relay sends `start`, each `point` (or `wait` for a wait-click step) and
 *  `end` with the ask it forwards, as `args.activity`; the observer in Electron
 *  main sends further `point`/`wait` with a new `target.rect` or `clicked`, and
 *  `navigated` when the page changed under the step. */
export interface GuideActivity {
  kind: "guide";
  tab: string;
  /** `say`: new words on the card on screen (`guide say`, or a run's lost sentence). */
  phase: "start" | "point" | "wait" | "say" | "end";
  step?: { n: number; m: number };
  /** Only on the relay's `start` and on a `point`/`wait` that begins a step. An
   *  observer report (`target`, `clicked`, `navigated`) never carries it, and
   *  the panel never makes a step of one. */
  say?: string;
  /** With `say` only: text the card shows with a Copy button, written to the
   *  clipboard on the person's own click. Plain text, never markup. */
  copy?: string;
  /** With `say` only: a draft for the target text field, put there only on the
   *  person's own click on the card's "Insert suggestion". Plain text. */
  suggest?: string;
  /** With `say` only: what the page is about (`point --summary`, a plan's
   *  summary step), shown on the card before the person acts. Plain text. */
  summary?: string;
  waitClick?: boolean;
  target?: { rect: { x: number; y: number; w: number; h: number } };
  clicked?: boolean;
  navigated?: { url: string };
  /** Only on `start`: who guides (the caller's --as name), shown in the panel. */
  agent?: string;
  /** Only on `start`: a `guide run`, so the card offers Resume after a Stop. */
  run?: boolean;
  /** With `say`: the step's target is not on this page; the card offers Back and Stop. */
  lost?: boolean;
  /** With `lost`: the step only waits for OK, so the card offers Skip (its OK) besides Back and Stop. */
  skip?: boolean;
}

export interface BrowserAskFrame {
  id: string;
  /** Kept in step with BrowserOp in server/src/browserdrive.ts by hand, and the
   *  compiler notices when it drifts: the server assigns one to the other. */
  op:
    | "open" | "read" | "markdown" | "extract" | "links" | "count" | "search"
    | "interactive" | "forms" | "attr" | "screencast"
    | "click" | "type" | "wait" | "shot"
    | "back" | "forward" | "scroll" | "press" | "text"
    /* The tab verbs. The panel has had tabs since it had a panel; these are
       what let an agent reach them — see BrowserOp for why `open` still
       replaces the current view. */
    | "tabs" | "tab" | "newtab" | "closetab"
    | "console" | "network" | "resize" | "zoom" | "html" | "waitfor" | "observe"
    | "eval" | "select" | "reload" | "cookies" | "frames" | "done"
    /* §3's actionability half: click's other verbs, and a whole form as one
       call. See browserDrive.ts's `actionable()` for the gate all but
       focus/blur share. */
    | "dblclick" | "rightclick" | "hover" | "focus" | "blur" | "check" | "fill"
    /* §4 of the browser spec, the two verbs it names as the thing that
       unblocks everything else after `eval`. `addInitScript` runs before the
       page's own scripts, on every navigation, until removed or replaced by
       name; `expose` is a name the page can call back into, read back with
       `exposed`. */
    | "addInitScript" | "expose" | "exposed"
    /* §5: the DevTools protocol relayed whole, plus the two readings the spec
       names — which listeners a node has and where they come from, and which
       lines of JS and CSS actually ran. `cdp` counts as ACTING, because the
       protocol can navigate, click and evaluate. */
    | "cdp" | "listeners" | "coverage"
    /* §9: which isolated contexts exist. Tabs share a session, so "two actors
       at once" — one watching a panel while the other changes its state — is
       exactly what tabs alone cannot do; profiles are the isolation, and the
       panel has had them all along. */
    | "profiles"
    /* §10: "this page, as a phone, in Tokyo, in dark mode" is one thought, so
       it is one verb. Not cosmetic — colour scheme, timezone and language
       change what a real app renders. */
    | "emulate"
    /* §1: wait for something to happen instead of asking twenty times. The
       polling moves to the server, where it costs a loop instead of a process
       start and a context entry per turn. */
    | "events"
    /* §12: N frames at an interval, straight to disk and optionally a GIF —
       the thing that gets assembled by hand with ffmpeg today. */
    | "record"
    /* §11: click something that starts a download and wait for the file —
       never dispatched to the panel itself (the polling and the filesystem
       live server-side, same as `record`), listed here for the same reason
       `record` and `events` are: the ask is still typed against this union
       on its way through the relay. */
    | "download"
    /* §16's audit log, and §12's "export the session as an executable script"
       — the same list read twice. A GET route nothing outside the app could
       reach is not an exportable log. */
    | "audit"
    /* §5's debugger as one verb with an action. The protocol is reachable
       whole through `cdp`; this wraps the part that is genuinely awkward
       there — a pause is an EVENT, and reading a paused frame's scope is a
       three-call chain whose arguments come out of the previous answer. */
    | "debug"
    /* §13: the browser's own settings as an API — proxy, certificates, cache
       policy, blocking per origin — rather than as a screen only a person can
       reach. */
    | "settings"
    /* §3 and §11: a drag is a pointer sequence, not two clicks; a file input
       cannot be filled from script at all and needs the shell. */
    | "drag" | "upload"
    /* §7 and §10: the rest of a session (a login is as often a token in
       localStorage as a cookie), permissions granted by API rather than by a
       dialog nobody can click, and print-to-PDF. */
    | "storage" | "permission" | "pdf"
    /* §6: the other half of a broken API is a SLOW one, and a HAR is the
       evidence that outlives the session. */
    | "throttle" | "har"
    /* §12: DOM, network and console against one timeline, navigable
       afterwards — what happened, as an artefact rather than a reconstruction. */
    | "trace"
    /* The inspector panel itself: open it, change its panel, scale it, or
       photograph it. The last one is the point — Console and Network answer as
       data through CDP, while Elements, Sources and Application answer as
       nothing at all, so their pixels are the only reading of them there is. */
    | "inspect"
    /* §2: the tree of one subtree instead of the page — a modal is fifteen
       nodes inside three hundred, and the rest is paid for every turn. */
    | "region"
    /* The dev loop in one call: load or reload, wait for quiet, and say
       whether it broke — errors from the start of the load included. */
    | "checkup"
    /* Arm the answer to the page's next confirm/prompt (the default is yes). */
    | "dialog"
    /* Give the tab to the person for a CAPTCHA, a 2FA code or a consent. */
    | "handoff"
    /* Guide mode: the agent points and talks, the person clicks. */
    | "guide" | "point"
    /* Measurement as data: web vitals with ratings, and an accessibility scan. */
    | "vitals" | "a11y"
    /* What a page offers an agent (WebMCP), and running one of its tools.
       Behind AGENTGLASS_BROWSER_WEBMCP=1 on the server. */
    | "tools" | "call-tool"
    /* §11: the clipboard through the route that works, and the page as one
       file that still renders offline. */
    | "clipboard" | "save"
    /* §6: extra headers for the session, not for one call — a page makes
       dozens of requests and a header on the one you named proves nothing. */
    | "headers"
    /* §6: pause a request at the network level and decide what happens to it —
       which catches what the page did not make through fetch. */
    | "intercept"
    /* §8: three minutes of real waiting, measured, for one screenshot of a
       thirty-second timer. `advanceMs` is `Emulation.setVirtualTimePolicy`;
       `seal` and `freezeAnimations` are the rest of what a REPEATABLE capture
       needs alongside the jump, in the same verb rather than three calls a
       caller has to remember to make together every time. */
    | "clock"
    /* §6: force a 404, a 500 or a hang on requests matching a URL pattern —
       "the board freezes when the API is down" could only be proved in a
       unit test without this. A lie told to the page on purpose, so every
       faked row in `network`/`observe` carries `fake: true` rather than
       looking like a real failure. */
    | "fake"
    /* One line: window open, panel mounted, page alive — see §15 of the
       browser spec. Answered even when there is nothing to drive, which is
       the point of it. */
    | "lane"
    | "health";
  args: Record<string, unknown>;
}

/**
 * How far the understudy is allowed to go for one class of decision.
 *
 * A ladder, not a switch, and nothing on it ever climbs itself. `shadow` is
 * the whole of v1: the understudy writes down what it would have done and is
 * scored against what actually happened, and that is all it does. `guided`
 * would mean it proposes and a human presses; `auto-undo` that it acts where
 * the act is reversible and says so; `auto` that it acts. The last three exist
 * in the type today because the scorecard has to be able to SAY which rung a
 * class is being offered, and a promotion that has to invent its own vocabulary
 * later is a promotion nobody can review now.
 */
export type UnderstudyMode = "shadow" | "guided" | "auto-undo" | "auto";

/**
 * ═══ THE TWO AXES ═══
 *
 * "Directed / supervised / autonomous" was the first shape of this and it is
 * one dial doing two jobs. How much INITIATIVE a thing takes and how much
 * REACH it has are independent questions, and collapsing them makes two
 * perfectly sensible settings inexpressible: "only speaks when spoken to, but
 * may push to a shared branch" and "starts work by itself, but can never
 * produce anything more than a draft" are both things a person might want, and
 * neither survives a single scale.
 *
 * They are also different KINDS of question. Initiative is a matter of taste —
 * how much interruption you want. Reach is a matter of blast radius, and it is
 * the one that decides whether a mistake costs a keystroke or a job. Putting
 * them on one dial means every time you want a bit more help you also buy a bit
 * more danger, which is exactly the trade nobody should be forced into.
 *
 * So: a stance, a reach, and the floor of the two.
 */

/**
 * INITIATIVE — who starts, and who says yes.
 *
 * Seven rungs rather than three, because the interesting distinctions all live
 * in the middle. The gap between "it mentions what it would do" and "it
 * prepares the work and waits" is the difference between a hint and a queue,
 * and that is precisely the granularity a person wants when they are deciding
 * how much of their attention to sell.
 *
 *  off        Records nothing at all. Not a pause — the seams do not fire.
 *  watching   Records and predicts silently. Scored, says nothing. (v1's only rung.)
 *  asked      Answers when you ask it. Starts nothing.
 *  offering   Volunteers in place — "I would do X here" — where the decision is
 *             already being made. Nothing queues, nothing waits, ignoring it
 *             costs nothing.
 *  queued     Prepares the work for real and puts it in a queue. Every item
 *             waits for a person to approve it, one at a time.
 *  undo       Does it, captures the undo FIRST, and tells you. You audit after
 *             rather than before.
 *  acting     Does it.
 *
 * The rungs are ordered and the order is load-bearing: a class may sit at or
 * below the global stance and never above it.
 */
export type UnderstudyStance =
  | "off"
  | "watching"
  | "asked"
  | "offering"
  | "queued"
  | "undo"
  | "acting";

export const STANCES: readonly UnderstudyStance[] = [
  "off", "watching", "asked", "offering", "queued", "undo", "acting",
];

/**
 * REACH — what it is allowed to touch, whatever its stance.
 *
 * A hard cap and a separate decision. Each rung strictly contains the ones
 * before it, so this is a ceiling and not a menu.
 *
 *  read      Looks. Produces nothing that outlives the answer.
 *  draft     Produces text — a commit message, a PR body, a reply — that goes
 *            nowhere until a person takes it. The safe default for real help.
 *  own       May change files inside a worktree IT created. Nothing it did not
 *            make, and nothing anybody else is standing in.
 *  shared    May touch a branch other people use. Gated on the safety seals,
 *            because this is the first rung where a mistake reaches somebody
 *            else's afternoon.
 *  outward   Text may reach another human, or a system of record. Refused in
 *            this build at the route table, not here — a push, a task-tracker
 *            write, a review posted under the user's name. This rung exists so
 *            the refusal has a name, not so it can be selected.
 */
export type UnderstudyReach = "read" | "draft" | "own" | "shared" | "outward";

export const REACHES: readonly UnderstudyReach[] = ["read", "draft", "own", "shared", "outward"];

/** Where the pair currently sits, plus the per-class exceptions. */
export interface UnderstudyPosture {
  stance: UnderstudyStance;
  reach: UnderstudyReach;
  /**
   * Per class, a stance no higher than the global one.
   *
   * The point of the override is asymmetric: it exists to hold a class BACK.
   * A person who is happy for commit messages to be queued is not thereby happy
   * for merges to be, and the honest way to say that is one dial for the mood
   * and thirteen brakes for the specifics.
   */
  perClass: Record<string, UnderstudyStance>;
  /** The highest rung this build can reach at all, whatever is selected. */
  ceiling: UnderstudyStance;
  /** The highest reach this build allows, whatever is selected. */
  reachCeiling: UnderstudyReach;
}

/** One place the understudy may be taught from. */
export interface UnderstudySource {
  id: string;
  /** What it is, for a person: "Your conventions", "Project memory". */
  label: string;
  /** Where it lives. Shown so nobody has to guess what was read. */
  path: string;
  kind: "rules" | "precedents";
  /** Files found. 0 means the path exists and holds nothing we can read. */
  files: number;
  /** Rough size, bytes, for the ones worth warning about. */
  bytes: number;
  /** Present on disk right now. */
  found: boolean;
  /** The user has said yes to this one. Nothing is read without it. */
  allowed: boolean;
  /** Discovered by us, or typed in by the user. */
  added: boolean;
  /** Why it is worth reading, in one sentence, for the consent screen. */
  what: string;
  /**
   * Filed in the CLOSED partition rather than the open one.
   *
   * Not a judgement about whose work it is — it is all the user's work. It
   * decides where a row may travel: retrieval never crosses a partition, so a
   * prediction bound for a public repository can never surface something that
   * came out of a private one. That is the protection, and it is about where a
   * name may end up rather than about who did the work.
   */
  sensitive: boolean;
  /** In the set we would suggest starting from. Deliberately conservative. */
  recommended: boolean;
}

/** What an ingest run did, kept so the panel can say what it learned. */
export interface UnderstudyLearned {
  at: number;
  /** Rules compiled, and how many carry enough precedents to be backed. */
  rules: number;
  backed: number;
  /** Precedents banked. */
  precedents: number;
  /** Files read, and files skipped because the exclusion list matched. */
  filesRead: number;
  filesSkipped: number;
  /** Windows refused because a private term was found in them. */
  quarantined: number;
  /** Per source, what came out of it. */
  bySource: { id: string; label: string; rules: number; precedents: number; skipped: number }[];
}

/**
 * Why a class might never climb, regardless of how well it scores.
 *
 * `earn` is the ordinary case: agreement is measured and the class becomes
 * eligible to be offered. `key` is a class whose act is answering on somebody
 * else's behalf — a permission prompt — which stays in shadow for the whole of
 * v1 no matter what it scores. `sealed` is a class that stays in shadow for
 * ever by decision rather than by score, because the thing it would touch is
 * somebody else's record of what the work is.
 *
 * The distinction is kept in the data rather than in the panel's head, because
 * "this one is at 0.81 and still shadow" is the question the scorecard will be
 * asked most often, and the answer has to be visible next to the number.
 */
export type UnderstudyLock = "earn" | "key" | "sealed";

/** One class of decision, as the scorecard shows it. */
export interface UnderstudyClassRow {
  /** `C1`…`C13`. Stable — it is the key the ledger rows are filed under. */
  id: string;
  label: string;
  lock: UnderstudyLock;
  /** Where the class actually is. In v1 this is `shadow` for all thirteen. */
  mode: UnderstudyMode;
  /**
   * The thresholds are met and a human could be asked to promote it.
   *
   * Being offered is not being on, and the wording is load-bearing: nothing in
   * the understudy flips itself, so this flag is the strongest statement the
   * server ever makes about autonomy.
   */
  offered: boolean;
  /**
   * Scored decisions — the denominator. Only rows whose provenance was `typed`
   * or `clicked` count. An agent tolerating something is not the user agreeing
   * with it, and counting it would let the understudy grade its own homework.
   */
  n: number;
  /** Of those `n`, how many the prediction matched. */
  hits: number;
  /** `hits / n`, or 0 when `n` is 0. The honest ratio, which is not the gate. */
  raw: number;
  /** wilsonLower(hits, n) — see shared/wilson.ts. This is the gate. */
  lb: number;
  /**
   * Credit the class has banked: agreements in a row since the last differ.
   *
   * Nothing spends it — it is a reading, not a currency. It is here because a streak
   * is the part of the record a person actually reads — "it has been right the
   * last forty times" lands where a bound of 0.63 does not.
   */
  bank: number;
  /**
   * Why it is not being offered, as finished sentences the panel prints
   * verbatim — one per reason, in the order a reader should meet them: the lock
   * first when there is one, then too few decisions, then the raw rate, then
   * the bound.
   *
   * This field was specified as short categorical codes, on the reasoning that
   * a panel which has to parse a sentence to draw a chip draws the wrong chip
   * in another language. That reasoning is right and it is why the codes are
   * still here — they are just not in THIS field. `n`, `hits`, `raw`, `lb`,
   * `mode`, `offered` and `lock` sit on the same row, and every chip the panel
   * draws is drawn from those. Nothing parses `blocked`.
   *
   * What is left over once the chips are drawn is the explanation, and an
   * explanation assembled in the panel would have had to re-derive the
   * thresholds to phrase itself — putting `80`, `0.70` and `0.60` in the
   * renderer, which is exactly the duplication `understudy-no-thresholds.test.ts`
   * exists to forbid. The server owns the gate, so the server owns the sentence
   * that says why the gate is shut, and the panel stays a thing that cannot
   * disagree with it.
   */
  blocked: string[];
  /**
   * The two gates, already decided, so the panel can DRAW them.
   *
   * A class is offered when it has enough of the user's own decisions and
   * agrees with him often enough and the interval around that agreement is
   * tight enough. Showing only the total made the most informative state in the
   * feature unreadable — a class with plenty of data that is still refused
   * because it does not think like him — so the row draws a track per gate.
   *
   * Every one of these four is computed on the server for the same reason
   * `blocked` is: a track the panel filled in by comparing `n` to 80 itself
   * would be the thresholds living in two places, which is what
   * understudy-no-thresholds.test.ts exists to prevent. The panel is handed the
   * bar, told whether it was cleared, and draws exactly that.
   */
  countMet: boolean;
  /** The number of scored decisions this class needs. The bar, not a constant. */
  countBar: number;
  agreementMet: boolean;
  /**
   * What "your usual" would have scored on exactly the same rows.
   *
   * The number that decides whether any of this is worth keeping. A class where
   * somebody does the same thing nine times in ten is a class where a constant
   * scores 0.9 — and a predictor that also scores 0.9 has learned nothing about
   * the person, only that they have a setting. The GAP is the model's share.
   */
  baseRaw: number;
  baseN: number;
  /**
   * Where the agreement bar sits on a 0–100 track, for the notch. Null when the
   * class has no agreement gate to clear.
   */
  agreementBarAt: number | null;
}

/**
 * Everything the understudy view draws, in one frame.
 *
 * Pushed over the single /stream socket like every other frame here — panels
 * do not open their own sockets — and it carries the whole scorecard rather
 * than a delta, because the scorecard is thirteen rows and a diff of thirteen
 * rows costs more to reason about than it saves on the wire.
 */
export interface UnderstudyFrame {
  /** When the server computed this, epoch ms. */
  asOf: number;
  /**
   * Something stopped the understudy and it is recording nothing.
   *
   * Separate from `enabled` on purpose: `enabled` is a preference the user
   * expressed, `halted` is a fact about the process. A view that shows an empty
   * scorecard has to be able to say which of the two it is looking at.
   */
  halted: boolean;
  enabled: boolean;
  /** The ceiling no class may pass, whatever it has earned. `shadow` in v1. */
  level: UnderstudyMode;
  classes: UnderstudyClassRow[];
  /**
   * The whole scorecard as one number: agreements over scored decisions,
   * across every class, as a percentage. `null` when nothing is scored yet.
   *
   * Computed HERE and not in the panel, for the reason
   * web/test/understudy-no-thresholds.test.ts exists: a panel that divides
   * `hits` by `n` itself is a second opinion about what agreement means, and
   * the two agree right up until somebody changes which rows count. The
   * denominator is already narrower than it looks — only decisions the person
   * typed or clicked are scored at all.
   *
   * The RAW ratio, deliberately, not the interval's lower bound. The bound is
   * the gate and it belongs per class, where a promotion is decided; this is
   * the honest headline, and the feature is named after it.
   */
  agreement: number | null;
  /**
   * How many more scored decisions the nearest class needs before it could be
   * offered — the smallest remaining gap across the classes that can still
   * earn one. `null` when none can, or when they all already have.
   */
  toNextRung: number | null;
  /**
   * How the seal discipline is holding, counted over the same window.
   *
   * The seal is what makes a score mean anything: the situation is hashed and
   * written before the user can answer it, so a prediction cannot be fitted to
   * an answer already known. These four numbers are how you check that from
   * outside. `late` predictions are kept and scored — dropping them would
   * quietly select for the easy situations — and `unsealed` actuals are
   * counted precisely because they are the failure that flatters the score.
   */
  seals: {
    /** Situations sealed. */
    sealed: number;
    /** Of those, how many got a prediction at all. */
    predicted: number;
    /** Predictions that landed after the user had already answered. */
    late: number;
    /** Actuals that arrived with no seal in front of them. */
    unsealed: number;
    /*
     * WHEN each failure last happened, 0 for never — the difference between a
     * hole and a scar.
     *
     * A coverage gap poisons its counter for as long as the window is wide,
     * and until these existed nothing on the panel could tell a seam that is
     * still broken from one that was fixed hours ago. Both showed the same red
     * number, so the honest indicator became one people learn to ignore, which
     * is the worst thing a safety indicator can become.
     */
    lastUnsealed: number;
    lastLate: number;
  };
}

/*
 * The backtest: the same measurement, taken from decisions already made.
 *
 * The live scorecard needs eighty scored decisions per class, which is weeks of
 * ordinary work. A git history already holds hundreds of real ones, dated, in
 * the same categorical shape — so they are replayed oldest-first, each predicted
 * from strictly what came before it.
 *
 * It is reported BESIDE the live figure and never merged into it. The live one
 * counts what the person typed or clicked; this counts what they had already
 * done. Two populations, two claims, and averaging them would destroy both.
 */
export interface UnderstudyBacktestClass {
  cls: string;
  n: number;
  /** How often the model matched what they actually did. */
  raw: number;
  /** How often the dumbest possible rule would have matched. */
  base: number;
  /** The difference — the only part of `raw` that belongs to the model. */
  edge: number;
  declined: number;
}

export interface UnderstudyBacktest {
  at: number;
  repos: string[];
  decisions: number;
  classes: UnderstudyBacktestClass[];
}

/*
 * A drafted action, waiting on a person.
 *
 * The whole thing is written down before anybody agrees to it — the route, the
 * body that would be sent, why, and the evidence it stood on — because the
 * question this answers is not "would it have guessed my answer" but "would it
 * have done the right thing", and that cannot be answered from a percentage.
 */
export interface UnderstudyProposalEvidence {
  kind: "rule" | "precedent";
  text: string;
  from: string;
}

export interface UnderstudyProposal {
  id: number;
  cls: string;
  label: string;
  title: string;
  route: string;
  method: string;
  args: Record<string, unknown>;
  /** What it is about — the branch, the number — not what it would send. */
  subject: string;
  repo: string;
  partition: string;
  why: string;
  evidence: UnderstudyProposalEvidence[];
  confidence: number;
  createdAt: number;
  state: "pending" | "approved" | "discarded" | "done" | "failed";
  decidedAt: number | null;
  decidedBy: string;
  result: string;
}

/** The one frame a `/stream` client sends: its own name, so the server can
 *  address a browser ask to this window alone. */
export interface WsClientHello { type: "hello"; clientId: string; browser: true }

/** What a read mark is about. `card` is in the API and the table; nothing on
 *  the desk keeps a card's read state yet, so nothing writes one. */
export type MarkKind = "pr" | "inbox" | "card";

/** One read mark as the server holds it. `seenAt` is "read up to" for a pull
 *  request or a card (0 = marked unread); `state` is an inbox thread's shelf,
 *  `saved`, `done` or `""`. `updatedAt` is the server's clock. */
export interface MarkRow {
  kind: MarkKind;
  key: string;
  seenAt: number;
  state: string;
  updatedAt: number;
}

/** A change to a mark. `seenAt` only ever moves a mark forward; `clear` is the
 *  one way back. `ifAbsent` writes an inbox shelf only where the server has no
 *  row, so a browser's first sync never overrides what another device said. */
export type MarkOp =
  | { kind: "pr" | "card"; key: string; seenAt: number }
  | { kind: "pr" | "card"; key: string; clear: true }
  | { kind: "inbox"; key: string; state: "saved" | "done" | ""; ifAbsent?: boolean };

/** WebSocket frames. */
export type WsFrame =
  | { type: "initial"; data: WatchEvent[]; openTools?: OpenToolCall[] }
  | { type: "browser"; data: BrowserAskFrame }
  /** The open lanes, pushed whenever one opens, closes or starts working; `show`
   *  names the lane an agent asked to bring forward in the Browser pane. */
  | { type: "lanes"; data: { lanes: LaneRow[]; show?: string } }
  /** A pane's directory or a window may have changed (tmux said so): re-read `pane-dirs` now. */
  | { type: "panedirs" }
  /** The open-tool list again, with fresh evidence. Pushed on a timer while any
   *  call is open: evidence is a claim about *now*, and one taken at connect
   *  time is worth nothing thirty seconds later. */
  | { type: "openTools"; data: OpenToolCall[] }
  | { type: "event"; data: WatchEvent }
  | { type: "session"; data: SessionRollup }
  /** Something mutated a repository. Carries no payload on purpose: the panels
   *  each need a different slice of git state, so they re-read what they show
   *  rather than the server guessing which of them cares about what. */
  | { type: "git" }
  /** A flight plan, a Preflight run or a project's hold changed. Carries nothing: the view re-reads what it shows. */
  | { type: "flight-plan" }
  /** The desktop's theme changed. Carries nothing: the client reads
   *  `/desktop/palette`, as it does at boot, instead of polling it. */
  | { type: "desktop-palette" }
  | { type: "tasks" }
  /** A volume appeared, went, mounted, unmounted, locked or unlocked. Carries nothing: the finder re-reads `/finder/devices`. */
  | { type: "devices" }
  /** The list of pending gate holds changed (one arrived, was decided, timed
   *  out, or was answered by a rule). Carries no payload: the client re-reads
   *  `/gate/pending`, which replaces a two second poll of it. */
  | { type: "gate" }
  /** A pull request event reached a repository with Polaris on. No payload: an open Polaris card or section re-reads. */
  | { type: "polaris"; baseFixed?: { base: string; tipSha: string; canSync: number } }
  /** A pull request's checks all finished. One frame per PR per verdict — the
   *  server holds the latch, so a suite of sixty-one checks sends one of these,
   *  not sixty-one. */
  | { type: "ci"; data: CiVerdict }
  /** The whole list of notify watches, after any change to it. Tiny, so it is
   *  sent whole: one datum, and the board and the detail both read it. */
  | { type: "prwatch"; data: PrWatchState }
  /** A notify watch fired. One frame per firing; the client raises the popup. */
  | { type: "prwatchfire"; data: PrWatchFire }
  /** A notification the person asked for is waiting on them: every window draws its banner.
   *  `askedclosed` is the same alert answered in one window, and every other takes it down. */
  | { type: "askedalert"; data: AskedAlert }
  | { type: "askedclosed"; data: { id: string } }
  /** The notify watch read a pull request's checks and they differ from the last
   *  read it sent. The open detail and the board take them as their own: the
   *  watch's answer must not be fresher than the screen it sits on. */
  | { type: "prchecks"; data: PrChecksRead }
  /** A live tab was re-rooted (recwd, enlist, role switch with a cwd): the footer re-reads its pane and repo list now, not on the next poll. */
  | { type: "tabroot"; data: { paneId: string; name: string; cwd: string } }
  /** Somebody said something on a pull request you have a stake in. One frame
   *  per pull request per poll — the server holds the latch, exactly as it does
   *  for `ci` — and never a bot. See PrTalkNote. */
  | { type: "talk"; data: PrTalkNote }
  /** A ClickUp card of yours was assigned or moved — see CardNote. */
  | { type: "card"; data: CardNote }
  /** One of agentglass's own push alerts (a gate hold, a permission wait, a tool
   *  error) — the same thing the server would hand to notify-send. Broadcast so a
   *  connected client can raise a NATIVE OS notification, which Electron routes to
   *  the OS on macOS and Windows too, not just Linux. */
  | { type: "alert"; data: AlertNote }
  /** A UI-navigation command from POST /control, rebroadcast to every client.
   *  It changes what is *shown*, never the fleet. `rid` is present when the
   *  sender is waiting for an answer: the window replies with POST
   *  /control/result carrying the same id. `present` and `as` say how to show
   *  it and who asked (shared/uiActions.ts presentOf). */
  | { type: "control"; data: ControlCmd; rid?: string; present?: "quiet" | "now"; as?: string; level?: 1 | 2 | 3;
      /** Set by the server alone, on a settings.set the person approved (or one the
       *  person's own switch lets through): the window then applies an escalation
       *  class setting it would otherwise answer NEEDS_APPROVAL to. Never read
       *  from a /control body: the frame is built here, the body is parsed into `data`. */
      grant?: true;
      /** With `grant`: the value the person's card was read against. The window
       *  applies the grant only while it still holds this. */
      expect?: string | number | boolean }
  /** The settings requests waiting for the person changed: re-read GET /settings/requests. */
  | { type: "settings-requests" }
  /** The automatic cleanup started, advanced or finished a pull request: re-read GET /cleanup/auto. */
  | { type: "cleanup-auto" }
  /** The disk report on the kept scan started, finished or failed: re-read GET /machine/disk-clean/kept. */
  | { type: "disk-explain" }
  /** The understudy scorecard, recomputed and pushed whole. It reports what
   *  the understudy WOULD have done and how often that matched; it commands
   *  nothing, which is why it rides the same read-only socket. */
  | { type: "understudy"; data: UnderstudyFrame }
  /** A plugin redrew a panel or wrote notes on a pull request. Only where to
   *  look again — the contents are fetched over the token. See plugin-ui.ts. */
  | { type: "plugin"; data: { kind: "panels"; plugin?: string; panel?: string } | { kind: "pr"; repo: string; number: number } }
  /** Notification prefs changed — on this device, or from another one open on
   *  the same server. Whole object, not a diff: it is small, and a diff would
   *  need its own merge rule the day two tabs edit at once. */
  | { type: "notify-prefs"; data: NotifyPrefs }
  /** Desktop DND was set from agentglass (another tab or device included). */
  | { type: "notify-dnd"; data: { supported: boolean; on: boolean } }
  /** A long plan window reached the alert level. Decided once on the server
   *  (see paceAlert.ts there); each client words it in its own working hours. */
  | { type: "pace-alert"; data: PaceAlert }
  /** Read marks that moved, on any device. Only the rows that changed — a
   *  batch that changed nothing sends no frame at all. */
  | { type: "marks"; data: MarkRow[] };

export interface PaceAlert {
  provider: string;
  /** The provider's display name. */
  providerLabel: string;
  /** The window's label, e.g. "weekly". */
  label: string;
  usedPercent: number;
  /** The window's length. */
  minutes: number;
  /** Epoch ms. */
  resetsAt: number;
  alertAt: number;
}

export interface AlertNote {
  title: string;
  body: string;
  /** freedesktop urgency: 0 low, 1 normal, 2 critical. */
  urgency: 0 | 1 | 2;
  /**
   * The tmux pane the agent this is about is sitting in, when one is known.
   *
   * What makes the notification somewhere to go rather than something to read.
   * Recorded by the hook that fired the event, so it travels WITH the news
   * instead of being guessed from it afterwards.
   */
  pane?: string;
  /**
   * A reminder the user set, as opposed to news about the fleet.
   *
   * The difference is not decoration: everything else behind the bell is
   * something that HAPPENED and can be read whenever — a branch fell behind, a
   * tool failed, somebody commented. An alarm is a promise the user made to
   * themselves at a particular minute, and one that arrives as the seventeenth
   * grey row of the day has failed at the only job it had. So it is marked, and
   * the surfaces that receive it treat it as an alarm: it takes the screen, it
   * makes a sound, and it does not go away until it is answered.
   */
  /** What kind of thing this is, when it is not ordinary news. "reminder" is an
   *  alarm somebody set; "understudy" is the clone saying it is stopped and
   *  needs a person — both are raised as a card that takes the screen rather
   *  than as another row behind the bell. */
  kind?: "reminder" | "understudy";
  /** The reminder's id, so the alarm can acknowledge or snooze the exact one. */
  id?: string;
  /**
   * The same situation said again, rather than something new.
   *
   * A row with this key REPLACES the previous row with the same key instead of
   * joining the list — the Lantern's card is one card, updated in place, not a
   * new one per look.
   */
  key?: string;
  /** Redraw the keyed row without interrupting: no popup, no sound, no badge. */
  update?: true;
  /** The keyed situation resolved; remove its row. */
  clear?: true;
  /** Every pane the alert is about, when it is about more than one. */
  panes?: string[];
  /** What a person mutes this by in the bell — "lantern", "errors", "agents".
   *  See web/src/lib/notePolicy.ts. */
  source?: string;
  /** Which of the seven notification kinds this is — see shared/notifyPrefs.ts.
   *  Carried on the frame so a client can gate per channel without having to
   *  re-derive it from the title/body text it was already handed. */
  notifyKind?: NotifyKind;
}

/**
 * A ClickUp card of yours that moved, derived rather than received.
 *
 * ClickUp has no notifications API, so this is what a poll can honestly say —
 * see server/src/clickupwatch.ts. There is no "who": the query answers with
 * cards, not with an activity feed, and naming a person would be a guess.
 */
export interface CardNote {
  /**
   * Newly assigned to you, already yours and moved, commented on, or a comment
   * that named you.
   *
   * A mention is an id match on a `tag` block, not a search for your name — a
   * workspace with two people called Ada in it makes that difference the whole feature.
   */
  kind: "assigned" | "status" | "comment" | "mention";
  /** The tracker the card is in. Absent means ClickUp, which is all there was. */
  tracker?: "jira";
  /** ClickUp's own id, which is what opens the card; a Jira card's key. */
  id: string;
  /** What a person calls it — `ORBIT-1042` — falling back to the internal id. */
  label: string;
  title: string;
  status: string;
  /** The status it left, on a `status` note. */
  was?: string;
  /** Who wrote it, on a `comment` or `mention`. Comments carry an author;
   *  assignments do not, and a ClickUp status change does not, so those never
   *  claim one. A Jira status change carries the changelog's author. */
  who?: string;
  /** On a Jira `status` note: whether the connected account made the move. Read
   *  from the changelog author. Absent when it could not be read, and always
   *  absent on ClickUp, whose API names nobody for a move. */
  byMe?: boolean;
  /** What they said, trimmed to a line. */
  said?: string;
  url?: string;
}

/**
 * What a person asked to be told about on one pull request. A LIST of rules per
 * PR, so a new kind of rule is one more member of this union and one more case
 * in `evalRule` (server/src/prNotifyWatch.ts), not a new column.
 *
 * `check.match` is a case-insensitive substring of the check's name (or its
 * workflow's), not an exact name: it must work before the check has started and
 * on every matrix variant ("evals (py3.12)"). Ceiling: substring only, no regex.
 *
 * `ci-pass.ignore` is the opposite: EXACT check names (`PrCheck.name`, case-sensitive) that never block the
 * rule, whatever state they are in. A flaky non-required job that is red for a reason that is not the change
 * would otherwise keep "All CI passed" from ever firing. It lives on the watch, not on a head, so it survives a
 * push or an Update branch. Ceiling: by name only, so two workflows that both run a job called `lint` are
 * ignored together.
 */
export type PrWatchRule =
  | { type: "ci-pass"; ignore?: string[] }
  | { type: "ci-fail" }
  | { type: "check"; match: string; on: "fail" | "pass" | "either" }
  /** Sticky: comments keep coming, so this one stays on until turned off. */
  | { type: "comment" };

export interface PrWatch {
  id: string;
  repo: string; // owner/name
  number: number;
  rule: PrWatchRule;
  /** Waiting. A fired one-shot rule is kept, inactive, so the button can say
   *  what happened last. */
  active: boolean;
  lastAt?: number;
  lastText?: string;
  /** The head commit the watch last read this pull request at: what "Watching run on abc1234" names. */
  head?: string;
  /** Set after an Update branch the server accepted: `waiting` = the head has not moved yet (checks of the old head
   *  are not news), `moved` = it has, its checks are not there yet, `unchanged` = it never moved and the watch has
   *  gone back to the current head. `from` is the head the sync started on. */
  sync?: { state: "waiting" | "moved" | "unchanged"; from?: string };
}

export interface PrWatchFire {
  /** The alert the person will see for this fire (server/src/askedAlerts.ts): the window that shows its OS
   *  popup reports a failure against it. */
  alertId?: string;
  /** What that alert says, so the bell row and the popup read exactly as the banner does. */
  payload?: NotifyPayload;
  /** The queue position: acknowledge it (`/prs/notify-watch/ack`) once shown, and it is never sent again. */
  seq: number;
  /** Which rule fired, and what kind it is — generic on purpose, so another
   *  client (the phone) can subscribe to the same events. */
  ruleId: string;
  rule: PrWatchRule["type"];
  repo: string;
  number: number;
  title: string;
  /** "CI passed", "CI failed", "evals failed", "New comment". */
  summary: string;
  detail: string;
  ok: boolean;
}

export interface PrChecksRead { repo: string; number: number; checks: PrCheckRollup; all: PrCheck[]; /** The commit these checks belong to. */ sha?: string; /** When the server read them (ms), so a merge state read earlier can be told apart from this. */ at?: number }

export interface PrWatchState { watches: PrWatch[]; presets: PrWatchPreset[] }
/** One pull request in a bulk "Tell me when…" (POST /prs/notify-watch/set-many): the card rules it should end with. */
export interface PrWatchSetItem {
  number: number; title: string; rules: PrWatchRule[];
  /** Write this item only if the PR's card rules are exactly these now. Undo sends what Apply set, so a PR changed since is skipped. */
  expect?: PrWatchRule[];
}

/** A repo's default rules, applied with one click — and, when `auto`, to each
 *  new PR of yours in that repo. */
export interface PrWatchPreset {
  repo: string;
  rules: PrWatchRule[];
  auto: boolean;
}

/** The aggregate outcome of a PR's checks, once every one of them is terminal. */
export interface CiVerdict {
  repo: string;
  number: number;
  title: string;
  verdict: "green" | "red";
  /** Named, so the message can say what broke instead of just that something did. */
  failing: string[];
  url: string;
  /**
   * Somebody with write access has approved it.
   *
   * Carried so the client can be told about checks only on the pull requests
   * that are about to merge — which is when a check result is a thing to act
   * on rather than a thing to glance at. Decided here because the poll has the
   * review decision in hand and the notification path does not.
   */
  approved: boolean;
}

/**
 * A person spoke on a pull request of yours, or on one you were asked to look
 * at. Derived from the list poll rather than received: GitHub's own
 * notifications are an inbox, not an event feed you can subscribe to from a
 * desktop app, and its unread state is per notification and gone the moment you
 * glance at the page from anywhere else.
 *
 * One of these per pull request per poll, no matter how much arrived — the
 * newest remark, plus how many others came with it. A review carrying nine line
 * comments is one thing that happened, and nine pop-ups is how a notification
 * feature teaches people to turn it off.
 */
export interface PrTalkNote {
  /** `owner/name`, so the note can be clicked through to the pull request. */
  repo: string;
  number: number;
  title: string;
  url: string;
  /** The newest remark. */
  who: string;
  kind: "comment" | "review";
  /** A review's verdict — the thing that was asked for by name: whether it is
   *  changes requested, an approval, or just a comment. */
  state?: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
  /** Line comments that came with that review. */
  lines?: number;
  at: string;
  /** Other remarks that arrived in the same poll, so one note can say so
   *  instead of five notes saying it separately. */
  more?: number;
}

// --- commit composer (live git working-tree) ---------------------------------
export interface GitFileStatus {
  path: string; // repo-relative
  code: string; // raw porcelain XY
  staged: boolean;
  unstaged: boolean;
  status: "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "unmerged" | "type-changed";
}
export interface RepoStatus {
  root: string; // absolute repo top-level
  branch: string;
  files: GitFileStatus[];
  suggested: string[]; // repo-relative paths from the request that are currently dirty
}
export interface GitStatusResponse {
  repos: RepoStatus[];
  commitEnabled: boolean;
}
export interface CommitResult {
  ok: boolean;
  sha?: string;
  shortSha?: string;
  summary?: string; // e.g. "3 files, +40 −5"
  error?: string;
}

// --- live git panel (working tree, replacing lazygit) ------------------------
/** A working-tree diff, shaped as a FileChange so the diff renderer is reused. */
export interface GitFileChange extends FileChange {
  status: GitFileStatus["status"];
  staged: boolean;
  binary: boolean;
  oldPath?: string; // absolute, set for renames
}
/** What git is in the middle of. Half the commit operations are unavailable
 *  during any of these, and the useful action becomes continue/abort/skip. */
export type GitTreeState = "clean" | "rebasing" | "merging" | "cherry-picking" | "reverting" | "bisecting";

export interface GitBranchInfo {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  /** Absent on older payloads; treat as "clean". */
  state?: GitTreeState;
  /** The branch this one was cut from — what a PR calls its base. Null on the
   *  trunk itself. Merging it in is "update from base". */
  base?: string | null;
  /** Commits the base has that this branch does not. */
  behindBase?: number;
  /** `@{upstream}` and the base are the same branch under two names —
   *  a local-only branch tracking the trunk (upstream `origin/main`, base
   *  `main`). Then "behind upstream" and "behind base" count the same commits,
   *  and merging the base is the way to close both. Only computed while it
   *  could matter (behind > 0, base known); absent otherwise. */
  upstreamIsBase?: boolean;
  /** The tip is an unpushed merge on a clean tree — so it can be undone
   *  exactly, by resetting to its first parent. */
  canUndoMerge?: boolean;
}
export interface SecretScanCapability {
  tool: "gitleaks";
  present: boolean;
  install?: string;
  installUrl?: string;
}
export interface SecretScanFinding {
  file: string;
  line: number;
  rule: string;
  description: string;
}
export interface SecretScanReport {
  status: "ok" | "absent" | "error";
  findings: SecretScanFinding[];
  install?: string;
}
export interface WorkingTree {
  secretScan?: SecretScanCapability;
  root: string;
  branch: GitBranchInfo;
  staged: GitFileChange[];
  unstaged: GitFileChange[]; // modified + untracked (untracked rendered as all-added)
  clean: boolean;
  writeEnabled: boolean;
  error?: string;
  /** What the tree says, without the read time: equal signatures mean nothing
   *  changed, so a caller can keep the object it holds. */
  sig?: string;
}
/** A repo agentglass knows about (from telemetry paths + the server's own cwd). */
export interface GitRepoRef {
  root: string;
  name: string;
  branch: string;
  dirty: number; // count of changed files
  ahead: number;
  behind: number;
  /** Absolute path of the main repo, when this checkout is a *linked worktree*
   *  rather than a project of its own. Set on the per-project lists (where the
   *  worktrees belong and are selectable); the machine-wide picker folds them
   *  into their project instead of listing them. */
  worktreeOf?: string;
  /** How many linked worktrees were folded into this project — what the picker
   *  shows so a dozen hidden checkouts aren't invisible. */
  worktrees?: number;
  /**
   * When this checkout was last worked in, as an epoch ms — what the pickers
   * sort on, most recent first.
   *
   * Read from the mtime of the checkout's own `HEAD` and reflog, which git
   * writes on every commit, checkout, merge, rebase, reset and pull. That makes
   * it "when did I last do something here", which is the question a list of
   * seventeen ticket worktrees is really being asked — and it costs two stats
   * rather than a `git log` per checkout. See touchedAt() for why it is not the
   * index.
   *
   * 0 when it could not be read; those sort last rather than first.
   */
  touchedAt: number;
}
/** One candidate directory from the project picker's path completion. Names and
 *  a `.git` flag only — the completion endpoint never reports files. */
export interface FsEntry {
  name: string;
  path: string;
  repo: boolean;
}
/** What adding a folder would bring in, read before anything is saved. */
export interface FolderPrecheck {
  /** Absolute path the text resolves to ("" when it is not a path at all). */
  path: string;
  exists: boolean;
  /** Git repositories the list would show for it, at the depth the list reads. */
  repos: number;
  /** The first few, so the pane can show what will be added. */
  sample: { name: string; path: string }[];
}
export interface FsCompletion {
  /** Absolute, normalised directory the entries live in. */
  base: string;
  entries: FsEntry[];
  /** More matches existed than were returned — the UI says "keep typing". */
  truncated: boolean;
}
export interface GitActionResult {
  ok: boolean;
  error?: string;
  output?: string;
}
export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  track: string; // raw "[ahead 4, behind 53]" / "[gone]" / ""
  date: string;  // committerdate, relative
  subject: string;
  /** Who made the tip commit. */
  author?: string;
  /** Commits on this branch the trunk lacks, and the other way round (`%(ahead-behind:<trunk>)`, git 2.41+). Absent without a trunk or on an older git. */
  aheadTrunk?: number;
  behindTrunk?: number;
  /** Contained in the repo's trunk (origin/HEAD, or main/master). Absent when
   *  there's no trunk to compare against — which is not the same as false.
   *
   *  This, not `git branch -d`, is the real "was it merged?": `-d` compares
   *  against whatever is checked out, so from a worktree on a ticket branch
   *  every merged PR looks unmerged. */
  mergedIntoTrunk?: boolean;
}
export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string; // relative, e.g. "3 hours ago"
  refs: string; // decorations
}
/** One rendered row of `git log --graph`: the graph glyphs, plus commit fields
 *  when the row is a commit (graph-only connector rows have no hash). */
export interface GitGraphLine {
  /**
   * `git log --graph`'s own ASCII art, kept only for a row git gave us with no
   * commit on it. The graph is DRAWN from `parents` now: on a repository with
   * twenty-seven branches this string is forty characters of `| | * | \ \ |`
   * that pushed the subject off the right-hand edge, which is what "everything
   * breaks" was.
   */
  graph: string;
  hash?: string;
  /** Abbreviated parent hashes, in git's order: the first is the commit this
   *  one continues, the rest are what it merged. The whole shape of the graph
   *  is in here, and the client draws lanes from it. */
  parents?: string[];
  author?: string;
  date?: string;
  subject?: string;
  refs?: string;
}
export interface GitStash {
  index: number;
  ref: string; // stash@{N}
  message: string;
  /** The stash commit; `stash@{N}` is not a hash the diff route accepts. */
  hash: string;
}
/** One git command the server ran — the command log panel's row. */
export interface GitLogEntry {
  id: number;
  at: number;
  cwd: string;
  args: string[];
  exitCode: number;
  ms: number;
  /** Can it change the repository? The panel shows only these by default. */
  write: boolean;
  error?: string;
}
export interface GitRemote {
  name: string;
  fetchUrl: string;
  pushUrl: string;
  /** Branches on this remote, as short names ("main"), without the remote prefix. */
  branches: number;
}
/**
 * One branch on a remote, as the local repository last saw it.
 *
 * These come from `refs/remotes/<remote>/*` — what the last fetch left behind,
 * not a live call to the server. That distinction matters in the UI: a branch
 * pushed by a colleague ten seconds ago is not here until you fetch.
 *
 * `local` and `worktree` are the whole point of the list. On a repo with 800
 * remote branches the useful question is never "what exists" — it's "do I
 * already have this one, and where".
 */
export interface GitRemoteBranch {
  /** Short name, without the remote prefix — "WEB-1042-quota-banner". */
  name: string;
  /** Full short ref — "origin/WEB-1042-quota-banner", i.e. what you pass to git. */
  ref: string;
  hash: string;
  subject: string;
  author: string;
  date: string; // relative
  /** A local branch of the same name already exists. */
  local: boolean;
  /** …and it tracks this remote branch, rather than merely sharing its name. */
  tracking: boolean;
  /** A checkout that already has that local branch out, if any. */
  worktree?: string;
}
export interface GitTag {
  name: string;
  /** Annotated tags carry their own message; lightweight ones borrow the commit's. */
  subject: string;
  date: string;
  hash: string;
  annotated: boolean;
}
/** Whether a local tag is on a remote. "unknown" = a remote did not answer, or there is none. */
export interface GitTagOrigin {
  name: string;
  onOrigin: "yes" | "no" | "unknown";
  /** The first remote that has it, `origin` preferred. Only with "yes". */
  remote?: string;
}
/** One path a stash touches, with the first letter of git's name-status. */
export interface GitStashFile {
  status: string;
  path: string;
}
/** A reflog entry. Unlike a commit these are *local history* — where HEAD has
 *  been — which is what makes them the undo trail after a bad reset or rebase. */
export interface GitReflogEntry {
  ref: string;      // HEAD@{3}
  shortHash: string;
  action: string;   // "commit", "rebase (finish)", "reset"
  subject: string;
  date: string;
}
/** Repo analytics over a time window (see /git/stats). */
export interface RepoInsightContributor { name: string; email: string; commits: number; added: number; deleted: number }
/** `renamedFrom`: the path this file had before a rename inside the window. */
export interface RepoInsightHotspot { path: string; commits: number; added: number; deleted: number; renamedFrom?: string }
export interface RepoInsightDay { date: string; commits: number; added: number; deleted: number }
export interface RepoStats {
  days: number;
  commitsPerDay: number;
  contributors: RepoInsightContributor[];
  filesTouched: number;
  linesChanged: number;
  topContributors: RepoInsightContributor[];
  hotspots: RepoInsightHotspot[];
  churn: RepoInsightDay[];
  /** The repository has no commit yet: zeros, not an error. */
  empty?: boolean;
  error?: string;
}
export interface ChangelogEntry { kind: string; scope: string; breaking: boolean; subject: string; hash: string }
export interface ChangelogSection { title: string; entries: ChangelogEntry[] }
export interface Changelog {
  from: string; to: string; sections: ChangelogSection[]; empty?: boolean; error?: string;
  /** Commits in from..to, merges included. */
  sinceCount?: number;
  /** sinceCount minus the commits the sections list. */
  unlisted?: number;
}
/** The last fetch of a repository: when (ms), which remotes, how many remote refs moved. */
export interface GitLastFetch { at: number; remotes: string[]; news: number }
/** Commits in <tag>..HEAD; `at` is the tag's date in ms. */
export interface GitRangeCount { name: string; count: number; at: number | null }
/** The newest 20 tags with their counts, and every commit of HEAD as `root`. */
export interface GitRangeCounts { tags: GitRangeCount[]; root: number }
/** A submodule as the panel shows it — the index pin, the URL, the checkout state. */
export interface GitSubmodule {
  name: string;
  path: string;
  url: string;
  sha: string;
  branch?: string;
  status: "clean" | "modified" | "uninitialized" | "conflict";
}
/** One line of blame — which commit wrote it, and the content. */
export interface BlameLine {
  line: number;
  sha: string;
  author: string;
  time: number;
  subject: string;
  content: string;
}
export interface FileHistoryEntry {
  hash: string;
  fullHash: string;
  author: string;
  time: number;
  subject: string;
}
/** The state of a `git bisect` session — parsed from `git bisect status`. */
export interface GitBisectStatus {
  ok: boolean;
  bisecting: boolean;
  error?: string;
  remaining?: number;
  steps?: number;
  current?: { sha: string; subject: string };
  firstBad?: { sha: string; subject: string };
}
export interface GitWorktree {
  path: string;    // absolute
  branch: string;  // branch short name, or "(detached)"
  head: string;    // short sha
  current: boolean;
  bare: boolean;
  locked: boolean;
  /** Git reports the registration as broken — its gitdir points nowhere valid.
   *  A fabricated entry (an attacker-written .git/worktrees/<x>/gitdir aimed at
   *  an arbitrary path) surfaces as prunable, so any privileged action must not
   *  trust a prunable path as a real worktree of this repo. */
  prunable?: boolean;
  /** The branch this one was cut from — trunk unless overridden per branch.
   *  Null on the trunk checkout itself, which has no base. */
  base?: string | null;
  /** Commits the base has that this checkout does not. */
  behindBase?: number;
  /**
   * Uncommitted entries in that checkout (`git status --porcelain` lines).
   *
   * Costs one `git status` per worktree, and is worth it: a merge into a dirty
   * checkout is refused by the server, so without this the panel offers a sync
   * button that can only fail. Undefined means "not asked" — a bare worktree,
   * or a caller that didn't want to pay for it.
   */
  dirty?: number;
  /** A process (lowest pid) whose working directory is in this checkout. Linux
   *  only; omitted when none, or off Linux. */
  pid?: number;
  /** True exactly when `pid` is set. */
  busy?: boolean;
}

/**
 * What removing a worktree would destroy, named before you agree to it.
 *
 * `git status` is not the answer to that question. It reports a checkout with a
 * `.env` and a page of local notes in it as perfectly clean, because both are
 * gitignored — and `git worktree remove` deletes the whole directory, ignored
 * files included, without `--force` and without a word. So a caller about to
 * offer "remove these worktrees" has to look at the disk itself.
 */
export interface WorktreeLeftovers {
  path: string;
  /** What would go, worst-first. Capped — see `more`. */
  entries: LeftoverEntry[];
  /** How many more there were beyond the ones listed. */
  more: number;
  /** Ignored entries dropped as rebuildable (`__pycache__/`, `node_modules/`).
   *  Reported so the count in the UI can say what it chose not to show. */
  skipped: number;
  /** Entries byte-identical to the same path in the main checkout. Counted and
   *  NOT listed: deleting a copy loses nothing, and listing them buried the
   *  four that mattered under twenty that didn't. */
  identical: number;
  /** Set when the directory could not be read — treat as "assume work is
   *  there", never as "nothing to lose". */
  error?: string;
  /** Files in this checkout owned by somebody else — almost always root,
   *  written by a container that mounted the repo and ran as root. Present
   *  means the removal CANNOT succeed and must not be attempted: git deletes
   *  the worktree's registration before its files, so a half-done removal
   *  leaves an orphan directory that no longer belongs to any repository. */
  blocked?: BlockedByOwner;
}

/** Why a worktree cannot be deleted, and the one command that fixes it. */
export interface BlockedByOwner {
  /** How many foreign-owned paths were found before the walk gave up. */
  count: number;
  /** True when the count is a floor rather than a total. */
  more: boolean;
  /** Top-level directories to hand to chown — the useful unit, since these
   *  come from a container writing a whole `tmp/` or `.mypy_cache/`. */
  paths: string[];
  /** Owner names seen, e.g. ["root"]. */
  owners: string[];
}

/**
 * One thing that disappears with the worktree, and what the main checkout has
 * to say about it.
 *
 * `vsMain` is the whole reason this can be offered as a rescue rather than just
 * a warning. A worktree is a second copy of a repo, so most of what looks
 * alarming in it — every `compose/envs/*.env`, every generated `reverse.js` —
 * is byte-identical to the file already sitting in the main checkout. Those are
 * dropped before they reach here (see `identical`). What remains is:
 *
 *   * `absent`  — the main checkout has nothing at this path. Copying it there
 *                 is pure gain and cannot destroy anything, so these are the
 *                 ones offered pre-selected.
 *   * `differs` — a file exists there and is NOT the same. Copying OVERWRITES
 *                 the main checkout's version, which is how a rescue turns into
 *                 the thing it was meant to prevent. Never pre-selected, and
 *                 the UI has to say "overwrites" out loud.
 *
 * A directory is reported `differs` whenever the main checkout has one at that
 * path, without recursing to prove it: walking a 12 MB `dist/` to answer a
 * question whose safe answer is already "don't pre-select it" is work spent to
 * reach the same place.
 */
export interface LeftoverEntry {
  /** Path relative to the worktree root. Trailing "/" when it's a directory. */
  path: string;
  /** Bytes, recursive for a directory. -1 when it could not be measured. */
  bytes: number;
  dir: boolean;
  vsMain: "absent" | "differs";
}

// --- live docker panel (lazydocker replacement) ------------------------------
export interface DockerContainer {
  id: string;        // short id
  name: string;
  image: string;
  state: string;     // running | exited | paused | created | restarting | dead
  status: string;    // "Up 4 hours" / "Exited (0) 2 hours ago"
  ports: string;
  project: string | null; // compose project
  service: string | null; // compose service
  /**
   * The directory the stack was brought up from, off compose's own
   * `working_dir` label. Null when the container carries no such label.
   *
   * On the wire because deciding which project a container belongs to is not
   * only the server's job any more — the companion has to group by project too,
   * and without this it was left comparing a compose project name to a raw
   * directory basename. Compose lowercases and strips punctuation, so
   * `~/code/My.App` runs as `myapp` and no basename ever matches it, while two
   * unrelated repositories both called `web` match each other. See
   * shared/projectKey.ts, which is the one rule both surfaces use.
   */
  workingDir: string | null;
  runningFor: string;
  size: string;

  /* ---- what a row needs to be read at a glance ---------------------------
   * Everything below is ADDITIVE and optional on the wire: an older companion,
   * the demo adapter and a cached shape from a previous version all keep
   * working, and anything that could not be worked out is absent rather than
   * faked. None of it adds a call to the poll — where each one comes from, and
   * what it costs, is written in server/src/dockerfacts.ts.
   * ---------------------------------------------------------------------- */

  /** `ports`, read (server/src/dockerports.ts). Absent when the column was
   *  empty or in a shape this version does not know — the raw string stays, so
   *  the worst case is exactly what the panel showed before. */
  portList?: DockerPort[];
  /** Out of the status sentence, so free. `null` means the container declares
   *  no health check at all, which is not the same as "not healthy". */
  health?: "healthy" | "unhealthy" | "starting" | null;
  /** The status without its health parenthesis: "Up 4 hours". */
  uptime?: string;
  /** From a batched `docker inspect` on a slower clock (the medium lane in
   *  server/src/docker.ts). Absent until that lane has run once. */
  restarts?: number;
  startedAt?: string | null;
  /** The last failing probe's own output — the line that says WHY something is
   *  unhealthy, which today costs a trip nobody makes. */
  healthError?: string | null;
  healthFailures?: number;
  /** Docker's own `State.Error`, verbatim, from the medium lane's inspect: why
   *  a start failed. A container that never got as far as running says only that
   *  it exited with a code, and this is the one place the reason lives. Empty
   *  when docker has nothing to accuse. */
  stateError?: string | null;
  /** `State.FinishedAt` from the same inspect. With `startedAt` it is how a log
   *  line from an earlier run is told from the attempt that just failed. */
  finishedAt?: string | null;
  /** The checkout the stack was brought up from, resolved against the
   *  worktrees of the open project. */
  owner?: DockerOwnerRef;
  /** Named volumes this container mounts, from the same batched inspect. */
  mounts?: { name: string; rw: boolean; destination: string }[];
  /** When this server last asked this container to stop, while that still
   *  explains an exit. An `Exited (143)` after it is a stop of ours, not a
   *  crash; the same code with no mark is the container's own failure. */
  stopAskedAt?: number;
}

/** One mapping out of the ports column. See server/src/dockerports.ts. */
export interface DockerPort {
  host: number | null;
  hostEnd: number | null;
  hostIp: string | null;
  container: number;
  containerEnd: number;
  proto: "tcp" | "udp";
  /** Worth offering to open in a browser. A guess that only decides whether an
   *  affordance appears, never whether the port is shown. */
  web: boolean;
}

/** The checkout a container came out of. `foreign` is the one worth a colour:
 *  it is running, it just isn't the project you have open. */
export interface DockerOwnerRef {
  worktree: string;
  branch: string | null;
  foreign: boolean;
  path: string;
}
export interface DockerStat {
  id: string;
  cpu: number;       // percent
  mem: number;       // percent
  memUsage: string;
  netIO: string;
  blockIO: string;
  pids: number;
}
export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created: string;   // "5 hours ago"
  containers: string;
  dangling: boolean;
}
export interface DockerVolume {
  name: string;
  driver: string;
  /* ---- additive, and each one absent rather than faked -------------------
   * The ledger half (who wrote it, which checkouts have) is free: it is a JSON
   * file agentglass keeps itself, so it rides along with the poll. The size is
   * NOT free — `docker system df -v` makes the daemon walk every layer — so it
   * arrives from /docker/disk when somebody opens the volumes section.
   * ---------------------------------------------------------------------- */
  bytes?: number | null;
  /** Containers docker says are holding it. From the same `system df -v`. */
  links?: number;
  /** The last container observed to finish writing to it, and where it came
   *  from. Absent when agentglass never saw one — which is a real answer, and
   *  usually means the volume is safe to delete. */
  lastWrite?: { worktree: string; branch: string | null; at: string; via: string } | null;
  /** Every checkout ever seen writing to it. Length > 1 is the fact that
   *  explains "why is my app serving somebody else's bundle". */
  worktrees?: string[];
}

/** One volume, asked about directly. */
export interface DockerVolumeDetail {
  name: string;
  bytes: number | null;
  mountedBy: { name: string; state: string }[];
  lastWrite: DockerVolume["lastWrite"];
  worktrees: string[];
}

/** What `docker system df` says, plus what agentglass can work out about it. */
export interface DockerDisk {
  images: number;
  containers: number;
  volumes: number;
  buildCache: number;
  reclaimable: number;
  /** `docker system df`'s own count and reclaimable for images specifically —
   *  unique image IDs, never one row per tag, and never mixed with the other
   *  types' reclaimable. Optional so older fixtures still type-check; a
   *  reader without it falls back to summing the images it was given. */
  imageCount?: number;
  imageReclaimable?: number;
  /** Docker's own reclaimable per kind, from the same single `system df` read. */
  reclaimableBy?: { images: number; containers: number; volumes: number; buildCache: number };
  /** Images tagged for a worktree that no longer exists on disk. Not deleted,
   *  not hidden — named, with their size, because that is the pile nobody
   *  remembers making. */
  orphans: { id: string; tag: string; bytes: number | null; worktree: string }[];
  /** Every image's shared/unique split, from `system df -v`, keyed by id. A
   *  tag that shares an id with another row carries the same numbers: they
   *  are the same image. `created` is Unix seconds when docker gave one —
   *  0, negative or missing all mean "it did not say", never a real date. */
  perImage?: { id: string; bytes: number | null; unique: number | null; created?: number | null }[];
  /** Every volume's size, from the same walk. Carried here rather than fetched
   *  per volume: `system df -v` is the expensive call, and asking it once per
   *  row would be thirty of them. */
  volumes_: { name: string; bytes: number | null; links: number }[];
  at: number;
}

/** One variable, as two containers have it. A credential's value is compared
 *  on the server and never travels: `masked` says so, and `change` still tells
 *  you it differs. */
export interface DockerEnvRow {
  name: string;
  change: "only-a" | "only-b" | "changed" | "same";
  a?: string;
  b?: string;
  masked: boolean;
}

/** A look inside a volume: one read-only `ls`, capped. */
export interface DockerPeek {
  ok: boolean;
  entries?: { name: string; dir: boolean; bytes: number | null; when: string }[];
  /** The image the look was taken with, so it is obvious nothing was pulled. */
  image?: string;
  error?: string;
  /** The command to run by hand, when there is no local image to look with. */
  hint?: string;
}
/** What `GET /docker/live` pushes (server-sent events, one JSON object per message). */
export type DockerLiveScope = "containers" | "images" | "volumes" | "networks";
export type DockerLiveMessage =
  | { kind: "changed"; scope: DockerLiveScope }   // a list changed: ask for it again
  | { kind: "stats"; stats: DockerStat[] }        // one sample of every running container
  | { kind: "down" }                              // the daemon went away; the server is retrying
  | { kind: "up" };                               // it is back: ask for everything again

/** A container attached to a network (the same 12-char id the container list uses). */
export interface DockerNetworkMember { id: string; name: string; }
export interface DockerNetwork {
  id: string; name: string; driver: string; scope: string;
  /** First IPAM subnet; null when the network has none (host, none). Absent from an older server. */
  subnet?: string | null;
  /** Absent when `network inspect` failed, so "empty" and "unknown" differ. */
  members?: DockerNetworkMember[];
}
/** Present only when the cockpit is open for one project, so the panel can say
 *  which slice of the host it is showing — and admit when the filter found
 *  nothing and fell back to the whole machine. */
export interface DockerScope {
  workspace: string;   // the open project's directory
  project: string;     // compose project name derived from it
  matched: number;     // containers that belong to it
  showingAll: boolean; // nothing matched, so every container is listed instead
  hidden?: number;     // containers of other projects left out of the list
}
export interface DockerOverview {
  available: boolean;
  writeEnabled: boolean;
  version: string | null;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  scope?: DockerScope;
  error?: string;

  /**
   * How old this answer is, and whether it is still being refreshed.
   *
   * The overview is cached and the poll can queue behind a slow daemon, so
   * without these the panel shows a snapshot of unknown age as if it were live
   * — and a panel that goes quietly stale is worse than one that says
   * "reintentando", because the first one you believe. `at` is the epoch
   * millisecond the data was gathered, not the moment it was served.
   */
  at?: number;
  /** live: just gathered · stale: served from cache · retrying: the daemon did
   *  not answer in time and this is the last good answer · down: no data. */
  freshness?: "live" | "stale" | "retrying" | "down";
  /** How long the gather took, so a daemon that is merely slow can be told from
   *  one that is gone. */
  tookMs?: number;
}
export interface DockerActionResult { ok: boolean; error?: string; output?: string; }
/** One repository's Docker leftovers (server/src/dockerleftovers.ts): what the orphan sweep lists, and the live HEADs the Images view badges against. */
export interface DockerRepoLeftovers {
  repo: string;
  template: string;
  liveHeads: string[];
  orphans: { kind: "image" | "volume"; target: string; id?: string; bytes: number | null; reason: string }[];
  /** The sweep could not read git or docker; shown instead of "no leftovers". */
  error?: string;
  autoRemove: boolean;
}

/**
 * Whether docker is usable, told apart into the three states that need three
 * different answers on screen.
 *
 * The overview carries a single `available: false` + `error` for any failure,
 * which conflated the two that matter: a *missing binary* and a *downed daemon*
 * are different problems with different fixes ("install Docker" vs "start the
 * daemon"), and the panel used to send everyone to the daemon message — even on
 * a machine with no docker at all. This is the docker counterpart to
 * GitCapability, and `available` here means the same thing it does there: the
 * CLI is on PATH.
 *
 *   (a) not installed → available:false, reason names it (install guidance)
 *   (b) installed, daemon down → available:true, reason (no version)
 *   (c) OK → available:true, version (no reason)
 */
export interface DockerCapability {
  /** The `docker` CLI is on this machine. False → not installed at all. */
  available: boolean;
  /** The daemon's version, present only when it answered — i.e. state (c). */
  version?: string;
  /** Why docker isn't usable: the binary is missing (a), or the daemon isn't
   *  responding (b). Absent in the healthy case. */
  reason?: string;
}

// --- LLM walkthrough (AI-authored review itinerary) --------------------------
export interface WalkthroughInputFile {
  path: string;
  tool?: string;
  additions?: number;
  deletions?: number;
  patch?: string; // unified diff text (source of truth stays the telemetry/git diff)
}
export interface WalkthroughFile {
  path: string;
  description: string; // one-line, LLM-authored
  tag: string; // feature | fix | refactor | test | docs | config | style | chore
}
export interface WalkthroughResult {
  available: boolean;
  reviewFocus: string;
  files: WalkthroughFile[];
  error?: string;
  /**
   * Files whose contents were deliberately not sent — `.env`, keys, credential
   * files. Named rather than dropped: a summary that describes a different
   * changeset from the one on screen is worse than no summary, because it is
   * the one people trust.
   */
  withheld?: string[];
}

// --- in-browser terminal (real PTY shell per repo/worktree) ------------------
/** A ready-to-run project command surfaced in the terminal panel. */
export interface ProjectCommand {
  name: string; // target/script name
  cmd: string;  // exact command to run, e.g. "make test" / "bun run dev"
  desc: string; // what it does — from `## comment`, `# comment` above, or the script body
  dir: string;  // repo-relative folder the Makefile/package.json lives in ("" = repo root)
}
/** Why the terminal is off, when it is. "env" = the AGENTGLASS_TERMINAL_DISABLED
 *  kill switch; "windows" = no POSIX PTY backend on this host. Lets the panel
 *  print the server's actual answer instead of guessing from the browser. */
export type TerminalDisabledReason = "env" | "config" | "windows";
export interface TerminalCommands {
  enabled: boolean; // false when the shell backend is unavailable
  reason?: TerminalDisabledReason; // set only when enabled is false — why it's off
  make: ProjectCommand[];    // Makefile targets, with descriptions
  scripts: ProjectCommand[]; // package.json scripts, runner-aware
}

/** A model one of the chat CLIs currently offers.
 *
 *  Always read from the CLI itself rather than from a table in this repo —
 *  Codex from its own `models_cache.json`, Antigravity from `agy models`. A
 *  list checked in here is wrong the day the vendor ships anything, and the
 *  failure is silent: the dropdown keeps offering an id the CLI no longer
 *  serves. */
export interface AgentModel {
  id: string;    // the slug passed to the CLI's model flag
  label: string; // the CLI's own display name, or the slug when it has none
}

/** Named for the agent that uses it. */
export type CodexModel = AgentModel;

/** One door of the app and how often it was opened here (GET /usage/opens). */
export interface UsageOpenRow { id: string; count: number; last: string }
/** The local count of what gets opened, most opened first; `since` is the day the count began. */
export interface UsageOpens { since: string; opens: UsageOpenRow[] }

/** Whether `git` is on this machine at all. `available: false` is a first-class
 *  UI state — the git/diff/PR panels and the terminal all need git — not an
 *  error to bury behind an empty "no repos found". */
export interface GitCapability {
  available: boolean;
  version?: string;
  reason?: string;
}

/** A second `agentglass.db` found in the directory the server started from,
 *  which the server does not open — see defaultDbPath in server/src/db.ts.
 *  `copied`: the data dir had no database, so this start copied that file
 *  into it (the original is untouched). `ignored`: the data dir already has
 *  one, and the other file's history is not on screen. `db` is the database
 *  in use. */
export interface DbNotice {
  kind: "copied" | "ignored";
  stray: string;
  db: string;
  /** For `ignored`: the shell line that swaps them, -wal files included. */
  switchCommand?: string;
}

/** One `<<<<<<< / ======= / >>>>>>>` region of a conflicted file. */
export type ConflictBlock = {
  index: number;
  /** 1-based line the `<<<<<<<` sits on. */
  line: number;
  ours: string[];
  theirs: string[];
  /** Only with merge.conflictStyle=diff3/zdiff3. */
  base?: string[];
  ourLabel: string;
  theirLabel: string;
  /**
   * Raw 1-based line numbers of the first line of each side, and of the
   * closing `>>>>>>>`.
   *
   * Raw, meaning the numbers the file has on disk with the markers still in
   * it — the same ones nvim shows when the panel jumps you there. Computed on
   * the server so the client never re-derives them and drifts.
   */
  ourLine?: number;
  theirLine?: number;
  endLine?: number;
};

/**
 * A conflicted file as alternating runs: text git left alone, and the regions
 * it could not decide.
 *
 * The parser always produced this; the old endpoint threw the text away and
 * sent only the conflicts, which is why the screen showed fragments with no
 * idea what surrounded them.
 */
export type ConflictSegment =
  | { kind: "text"; from: number; lines: string[] }
  | { kind: "conflict"; index: number };

export type ConflictFile = {
  ok: boolean;
  segments: ConflictSegment[];
  blocks: ConflictBlock[];
  /** Lines in the file, so the caller can decide to render it in a window. */
  lines: number;
  /**
   * Fingerprint of the file exactly as parsed.
   *
   * A choice made against one parse must never be written against another: if
   * anything touched the file in between — an agent in tmux, nvim, a rerun of
   * the merge — the block indices point somewhere else and applying them
   * resolves the wrong conflict with the wrong side, successfully.
   */
  stamp: string;
  error?: string;
};

/**
 * What to write for one block. `both` keeps ours then theirs.
 *
 * The four sides cover the conflicts where one branch is simply right. They do
 * not cover the ordinary case where neither is: two people changed the same
 * function for different reasons and the answer is a third thing. Without
 * `{ edit }` those conflicts had to leave the app for an editor, which is most
 * of the reason the resolver went unused.
 */
export type BlockChoice = "ours" | "theirs" | "both" | "theirs-first" | { edit: string[] };

/** What one stopped operation conflicted, including what is already resolved.
 *  Git keeps none of this once a file is staged, so the server does. */
export type MergeSessionView = {
  ok: boolean;
  /** Identifies this stop; empty when nothing is stopped. */
  op: string;
  /** Every file this stop conflicted, relative to the root, as first seen. */
  files: string[];
  /** Of those, the ones git still has unmerged right now. */
  left: string[];
  /** Of those, the ones resolved through this app rather than elsewhere. */
  mine: string[];
  /** Conflict places (`<<<<<<<` markers) in each still-open file; one pass when the session is read. Files over 2 MB or past the first 200 are left out. */
  places?: Record<string, number>;
  error?: string;
};

/** One end of a stopped operation: what to call it, and what it actually is. */
export type MergeSide = {
  /**
   * A branch name when the commit is the tip of one — `main`, `origin/master`.
   * Null when it is not, which is the ordinary case for the commit a rebase or
   * a cherry-pick is replaying: it is a commit, not a branch, and calling it
   * one would be a guess.
   */
  ref: string | null;
  sha: string;
  /** The commit's first line, so a side with no ref can still be named. */
  subject: string;
};

/**
 * Which two things git has stopped between, read from `.git` rather than
 * derived.
 *
 * The panel used to build this sentence from the checkout's *base branch*,
 * which is a deduction. Merge a branch that is not your base, or cherry-pick,
 * and it names the wrong ref with complete confidence — the exact failure that
 * makes somebody resolve a conflict backwards.
 */
export type MergeInfo = {
  ok: boolean;
  state: GitTreeState;
  /** What `<<<<<<<` means in this operation. Null when nothing is stopped. */
  ours: MergeSide | null;
  /** What `>>>>>>>` means. */
  theirs: MergeSide | null;
  /**
   * Which commit of how many, for the operations that replay a series. A
   * rebase does not end when the last file is resolved: it stops again on the
   * next commit, possibly many times.
   */
  step?: number;
  total?: number;
  error?: string;
};

/**
 * A multi-commit cherry-pick. `hashes` are full or short commit ids — git's
 * sequencer replays them in one run, so the set stops together on the first
 * conflict instead of each commit being an independent attempt.
 */
export type CherryPickRequest = {
  root: string;
  hashes: string[];
  /** `-n`: apply to the index and working tree without committing. */
  noCommit?: boolean;
};

/** The notes for one release: the tag annotation the GitHub release was made
 *  from, read from the update clone when there is one and from the releases API
 *  otherwise. `source` says which, because "offline" is a useful thing to know
 *  when the answer is empty. */
export interface ReleaseNotes {
  ok: boolean;
  tag: string;
  notes: string;
  source: "clone" | "github" | "";
  error?: string;
}

/** What the installed app was built from, and what is waiting upstream. */
export type UpdateStatus = {
  ok: boolean;
  available: boolean;
  info: {
    version: string;
    /** HEAD at build time. Says where the build started, not what it contains. */
    commit: string;
    builtAt: string;
    source: string;
    /** Remote the updater clones from. */
    origin: string;
    /** Nearest release this build descends from, and how far past it — this,
     *  not `version`, is what decides whether a published tag is newer. */
    baseTag: string;
    distance: number;
    /** What the build IS: `9699619` for a tree that was exactly that commit,
     *  `9699619+dirty.a3f1c2e` for one that was not. This is the field to
     *  render; `commit` alone once named a commit that lacked the security fix
     *  the binary actually contained. */
    stamp: string;
    /** sha256 over the packaged source tree. "" on builds predating the stamp. */
    tree: string;
    dirty: boolean;
    /** How many packaged files differ from `commit`. */
    dirtyCount: number;
    /** Which ones, as `M path`. Desktop only — empty for a browser or a phone,
     *  because it names work in flight in the developer's checkout. */
    dirtyFiles: string[];
  };
  branch: string;
  behind: number;
  ahead: number;
  incoming: { sha: string; subject: string }[];
  blocked?: string;
  last?: { at: string; ok: boolean; tail: string };
};

// --- pull requests (gh-backed) ---------------------------------------------

/**
 * A repo's identity on the forge, not on disk.
 *
 * Eighteen worktrees of the same clone are one repo here. Keying PRs by path
 * would fetch the same list eighteen times — at ~1.9s a call on a server with
 * one thread, which is the stall this whole panel is written to avoid.
 */
export interface PrRepoId {
  /** "github.com/acme/orbit" — the cache key, and what `gh -R` is given. */
  key: string;
  host: string;
  owner: string;
  name: string;
  /** "acme/orbit" */
  nameWithOwner: string;
}

export type PrCheckState = "success" | "failure" | "pending" | "skipped" | "neutral";

export interface PrCheck {
  name: string;
  workflow: string;
  /** What triggered the workflow run (`pull_request`, `pull_request_review`...). The same job name runs once per event. */
  event?: string;
  /** ISO times of the run; the duration GitHub prints is their difference. */
  startedAt?: string;
  completedAt?: string;
  /** The title the check wrote about its own result ("No code pitfalls detected"), when it wrote one. */
  title?: string;
  state: PrCheckState;
  /** Terminal means it will not change without a new push or a re-run. */
  done: boolean;
  url?: string;
  /** The run was cancelled (a new push, a sync, a concurrency group), not failed: `state` says failure for the
   *  board, but a watch must neither report it as a failure nor treat it as finished — a rerun is coming. */
  cancelled?: boolean;
  /** GitHub will not merge until this one passes. Absent when GitHub was not
   *  asked, which is not the same as "not required". */
  required?: boolean;
  /** What this job usually takes on this repository (median and p90 of its last
   *  successful runs), when the server has seen any. See shared/checkBaseline.ts. */
  usual?: CheckUsual;
}

export interface PrCheckRollup {
  total: number;
  success: number;
  failure: number;
  skipped: number;
  pending: number;
  /** Every check has reached a terminal state. The notification latch waits
   *  for this, so 61 checks produce one message rather than 61. */
  allDone: boolean;
  /** Only meaningful with `allDone`. Skipped never counts as failure. */
  verdict: "green" | "red" | null;
  /** The failing ones, named — a count alone sends you to the browser. */
  failing: PrCheck[];
}

export interface PrLabel { name: string; color?: string }

/** Somebody asked for a review. A team has no avatar and no login, so it is
 *  named rather than pictured — the row must not draw a broken image for it. */
/**
 * One resumable agent session, as the terminal's picker draws it.
 *
 * Read from `~/.claude/projects` — the same transcripts `/resume` lists — so
 * the picker and the CLI cannot disagree about what exists. See
 * server/src/agentsessions.ts.
 */
export interface AgentSessionRow {
  /** What `--resume` takes. */
  id: string;
  title: string;
  /** The first user message, when the title came from somewhere else. */
  opening: string;
  /** The last thing said in it. "Which one was I on" is a question about the
   *  end of a conversation, not its beginning. */
  last: string;
  /** The checkout it ran in, and where resuming it has to start. */
  cwd: string;
  /** Last write to the transcript, ms since epoch. */
  at: number;
  size: number;
  /** Where it is running right now, when it is. A session already open is not
   *  one to resume — it is one to go to. */
  openIn?: {
    /** The tmux session's NAME, for saying where; and its id, for going there.
     *  Both, because a name is what a person reads and an id is what addresses
     *  the same session on a server where names repeat. */
    session: string;
    sessionId: string;
    windowId: string;
    windowIndex: string;
    windowName: string;
    paneId: string;
  };
}

export interface PrReviewer {
  /** A user's login, or a team's name when `isTeam`. */
  login: string;
  isTeam?: boolean;
}

/**
 * What a BY-BRANCH lookup can promise, which is much less than a list row.
 *
 * `prsForBranch` asks `gh` for the cheap field set on purpose — the check
 * rollup is a separate GraphQL walk per pull request, measured at four times
 * the cost of everything else together — so seven of `PrSummary`'s fields are
 * simply not there. It used to be cast to `PrSummary` anyway, and a consumer
 * that believed the cast and read `checks.failure` off it took the whole Source
 * control view to a black screen. The guard for that lives in one component;
 * this is the guard for every component after it, at compile time.
 */
export type PrBranchSummary = Pick<PrSummary,
  "number" | "title" | "author" | "state" | "isDraft" |
  "headRefName" | "baseRefName" | "url" | "updatedAt" | "reviewDecision">;

/**
 * One thing a PERSON said on a pull request, as the list can afford to know it.
 *
 * The conversation panel already answers "what has been said since I last
 * looked", and it answers it from the full detail — one GraphQL walk per pull
 * request, which is not something a board of twelve cards can do. So the list's
 * own second pass carries the last few remarks per pull request, timestamps and
 * authors only: enough for a card to say "two new", not enough to draw them.
 *
 * Bots are not here at all. On a live pull request the machines outnumber the
 * people two to one — the same reason the conversation has a Humans filter — and
 * a badge that lights up for a coverage report is a badge nobody reads.
 */
export interface PrTalk {
  /** ISO 8601, as GitHub gave it. */
  at: string;
  who: string;
  kind: "comment" | "review";
  /** What a review decided. Absent on a plain conversation comment. */
  state?: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
  /**
   * Line comments that arrived with this review.
   *
   * GitHub records a review for every batch of line comments, so a reply on one
   * line is a `COMMENTED` review with an empty body — see `reviewSpeaks`. The
   * count is how the board's number agrees with the conversation's: that panel
   * counts each line comment, so a review carrying three of them is three
   * things to read, not one.
   */
  lines?: number;
  /**
   * Whether the review itself says anything — a body, or a verdict other than
   * "commented". False for a pure batch of line comments, whose remarks are
   * counted by `lines` and would otherwise be counted twice.
   */
  says?: boolean;
  /**
   * Yours.
   *
   * Kept rather than dropped, because "since my own last word" is the mark a
   * pull request has before this browser has ever opened it — the same fallback
   * the conversation uses (`bootstrapSince`), and without your own remarks here
   * the board could not work it out.
   */
  mine?: boolean;
}

/**
 * One person (or team) the pull request is waiting on or has heard from.
 *
 * `again`: asked to look again after a verdict of their own; `await`: asked and
 * never answered; `changes`, `approved`: their standing verdict; `comment`:
 * spoke without a verdict. See `humanVerdict`, which builds the list.
 */
export interface ReviewPerson {
  login: string;
  state: "again" | "await" | "changes" | "approved" | "comment";
  /** A team's name: it has no face and cannot have answered. */
  team?: boolean;
}

/** Who reviewed, people and bots apart, one entry each with their latest
 *  standing state. Feeds the board's Human reviewer / Human review / Bot review
 *  rule fields. See shared/reviewStates.ts. */
export interface ReviewStates {
  humans: { login: string; state: "approved" | "changes" | "comment" | "pending" }[];
  bots: { login: string; state: "approved" | "changes" | "comment" | "pending" }[];
}

export interface PrSummary {
  number: number;
  title: string;
  author: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  /** The branch is in a fork, so it is not a branch of this repository and no
   *  pull request here can target it. Absent means it is. See prStack.ts. */
  isCrossRepository?: boolean;
  url: string;
  updatedAt: string;
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: PrLabel[];
  /** Assignee logins, for the Assignee facet. Empty when nobody is assigned. */
  assignees: string[];
  /** Milestone title, or null when the PR is on no milestone. */
  milestone: string | null;
  /** Who has been asked to review, for the list's Reviewers column. Arrives on
   *  the same second pass as `checks` — until then it is empty, which reads as
   *  "not yet" rather than "nobody was asked". */
  reviewers?: PrReviewer[];
  /**
   * What a PERSON decided, which is not what `reviewDecision` says.
   *
   * GitHub counts any reviewer with write access, and on this machine that
   * includes the auto-review bot: a pull request nobody has read comes back
   * `reviewDecision: "APPROVED"` because `claude` approved it. The board drew
   * that as a green tick beside a card whose only human had commented —
   * reported straight away: "this one is approved by claude... by a bot... that
   * doesn't count".
   *
   * Computed server-side from the reviews the list query ALREADY fetches
   * (`SEL_TALK`), so it costs no request. Absent until the second pass lands,
   * like `reviewers` and `checks` beside it.
   */
  /** Line threads still open on this pull request, from the same request as
   *  the verdict. `more` when the count stopped at the first hundred. */
  openThreads?: { open: number; more: boolean };
  humanReview?: {
    kind: "approved" | "changes" | "awaiting" | "commented";
    /** Whose verdict it is — or, for `awaiting`, who is being waited on. */
    who: string[];
    /** When it was decided (the newest of the set), ISO. Absent for `awaiting`. */
    at?: string;
    /** The review comment itself, so a press can land on it rather than on the
     *  conversation and a hunt through forty comments. */
    url?: string;
    /** The review's GraphQL node id — the address its row in the Conversation
     *  answers to (`[data-node]`). The card carries it so a press lands ON the
     *  review. Absent on `awaiting`, which has no review yet, and from a server
     *  older than this field. */
    nodeId?: string;
    /**
     * Commits landed AFTER the verdict, so it no longer covers the code.
     *
     * GitHub says this on the pull request's own page ("N files have changed
     * since your review") and the board did not, so an approval of something
     * else read as a green light.
     */
    stale?: boolean;
    /** The reader is one of them — said in the second person, because your own
     *  name in the third person is a line you read twice. */
    mine?: boolean;
    /** How many people landed on the OTHER verdict. A pull request with one
     *  approval and one rejection is not "changes requested" alone. */
    others?: number;
    /** They already spoke, and were asked to look again since — GitHub's ↻.
     *  The verdict still blocks the merge exactly as GitHub shows it; this is
     *  the other half of that same screen, that a re-request already went
     *  out and the ball is with them again, not with the reader. */
    askedAgain?: boolean;
    /** Only for `kind: "changes"`: every one of `who` has been re-asked, so
     *  nobody named here is still the one holding up the merge — draw it like
     *  a fresh request (amber), not a still-standing one (red). */
    cleared?: boolean;
    /**
     * Everyone, one entry each, with the state that person is in: the winning
     * group's `who` leaves out the person who was asked and never answered.
     * Additive — nothing that reads `kind` and `who` changes. Absent from a
     * server older than this field.
     */
    people?: ReviewPerson[];
  } | null;
  /**
   * THE BOT'S OWN REVIEW, when a bot is the only one that has left a verdict.
   *
   * `humanReview` excludes bots on purpose, so its `url` is no help on a pull
   * request only a bot has reviewed: the card's Review cell opens the
   * Conversation under Bots and had no row to land on. Just the address — who
   * said what is `reviewDecision`, which the card already draws. Null when no
   * bot has a standing verdict, absent from a server older than this field.
   */
  botReview?: { nodeId: string } | null;
  /** People and bots apart, for the rule fields. Absent until the second pass lands. */
  reviewStates?: ReviewStates;
  /**
   * The tracker card this pull request came from, when we already know it.
   *
   * A pull request's own row said its card's ID and nothing else — not what
   * state the work is in, not how urgent it is — while the tasks view three
   * clicks away knew both. "it would be super mega ideal if the linked cards
   * carried information about their current status".
   *
   * FROM THE CACHE ONLY, and that is what makes it affordable. `boardHolding`
   * walks the saved boards this app already keeps on disk and matches on
   * `customId`; measured on a real board, eleven of fourteen pull requests
   * found their card there with no ClickUp request at all. The other three are
   * simply absent — the field is optional and a missing card draws nothing,
   * which is honest: "we have not seen it" is not "it has no status".
   *
   * A per-card lookup for the stragglers would be one request each on a list of
   * four hundred rows, which is the cost this deliberately does not pay.
   */
  card?: {
    id: string;
    customId?: string;
    title: string;
    url?: string;
    status: string;
    statusColor?: string;
    /** `done` when the card is in a closed state — for the pair that reads
     *  wrong: a finished card under a pull request still open. */
    statusKind?: "open" | "done" | "other";
    priority: "urgent" | "high" | "normal" | "low" | null;
    /**
     * Who the card is on — ClickUp's own people, not GitHub logins.
     *
     * Drawn first with `<Avatar login={...}>`, which asks GitHub for a portrait
     * of "Grace Hopper" and gets a blank circle back: a name on a tracker
     * board is not a username on a forge. The tracker already hands over the
     * photo, the initials and the colour it assigned each person, and the tasks
     * view has drawn them that way all along.
     */
    people?: { id?: number; name: string; initials: string; color?: string; avatar?: string; me?: boolean }[];
    /**
     * WHEN THAT BOARD WAS LAST READ, in epoch ms.
     *
     * The cache is refreshed when somebody opens the tasks view, not on a
     * timer, so a row can be hours old — and it showed a card as "in
     * development, assigned to him" while ClickUp had it in "code review" on
     * somebody else. A wrong status is not a smaller version of no status.
     *
     * Shipped rather than hidden: the reading is still useful, and the screen
     * says how old it is instead of presenting it as current.
     */
    at?: number;
    /** Whose card this is, when it is not ClickUp's: set for Jira, absent for ClickUp so every existing row reads as it did. */
    tracker?: "jira";
  };
  checks: PrCheckRollup;
  /**
   * Whether GitHub can merge this without a human resolving something.
   *
   * On the SUMMARY as well as the detail, because the triage board files a row
   * by what it needs and a conflict is a different need from a red check. It
   * was detail-only, so the board read the checks alone and filed a conflicting
   * pull request as "open, green, nobody has been asked to look yet".
   *
   * `UNKNOWN` is a real answer and not a missing one: GitHub computes this
   * lazily and says UNKNOWN while it is still working, so a caller must not
   * treat it as "no conflict".
   */
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  /**
   * A required check that never reported and is not running, as the detail's
   * merge box read it. Not on any list payload (the list does not know which
   * checks the base requires), so the board overlays it from what the detail
   * learned: see `web/src/lib/prKnownBlock.ts`.
   */
  requiredMissing?: boolean;
  /**
   * The base requires this branch to be up to date and it is behind. Detail-only,
   * overlaid like `requiredMissing`. Being behind alone is a hint, not a blocker.
   */
  behindBlocks?: boolean;
  /**
   * The commit `checks` describes — and therefore the only commit a merge
   * started from this row is allowed to land.
   *
   * Arrives with the second pass, off the same GraphQL node as the rollup, so
   * the two can never disagree. Undefined until then, which is honest: before
   * the checks are in, this row has no opinion about a commit and nothing
   * should merge from it.
   */
  headSha?: string;
  /** A push this machine's sessions made to this branch, and when. With `readAt`
   *  (when the list holding this row was read) it tells the board the checks may
   *  belong to the head before that push. */
  pushSeen?: { sha: string; at: number };
  readAt?: number;
  /** This checkout is on the PR's head branch — "you are here". */
  isCurrentBranch?: boolean;
  /** Whether `checks` has actually been fetched. The list arrives in two
   *  passes because the check rollup costs four times the rest of the row, and
   *  a row that has not had its second pass must say "loading" rather than
   *  "no checks" — those are different claims. */
  checksLoaded?: boolean;
  /**
   * The last few human remarks, so a card can say how many are unread.
   *
   * Arrives on the second pass, off the same batched query as the checks.
   * `undefined` means nobody has asked yet — which is not the same fact as an
   * empty array, and a badge must not appear or disappear on the difference. See
   * PrTalk, and `carryOver`, which holds the previous answer while the fast pass
   * is on screen.
   */
  talk?: PrTalk[];
  /**
   * What a finished pull request ended as. Only on a merged or closed row, and
   * only once the details have been read: a finished pull request never changes,
   * so the server keeps this for good (see prClosedStore.ts) and the card draws
   * it without a loading state.
   */
  closed?: PrClosedFacts;
}

/** The final facts of a merged or closed pull request. See `closed` on PrSummary. */
export interface PrClosedFacts {
  /** When it was merged or closed, ISO. */
  at: string;
  /** When it was opened, ISO: the card says how long it stayed open. */
  openedAt: string;
  /** Who merged it, or who closed it. Null when GitHub does not say. */
  by: string | null;
  /** How it landed. Null when it was not merged or the commit is gone. */
  method: "squash" | "merge" | "rebase" | null;
  /** Final check counts at the head commit, and up to two red names. */
  checks: { total: number; success: number; failure: number; skipped: number; failing: string[] };
  commits: number;
  /** Everyone's last verdict, the number of review rounds and of comments. */
  reviews: { approved: string[]; changes: string[]; rounds: number; comments: number };
  /** The last human comment, one line, for a pull request closed without merging. */
  why: string | null;
}

/** Why the merge button is grey. A disabled control that can't say why is the
 *  thing this panel exists to replace. */
export type PrMergeState =
  | "CLEAN" | "BLOCKED" | "BEHIND" | "DIRTY" | "UNSTABLE" | "DRAFT" | "HAS_HOOKS" | "UNKNOWN";

/** One emoji tally on a comment, straight from GraphQL's `reactionGroups`.
 *  `viewerHasReacted` is what lets the button render as already-pressed. */
export interface PrReaction {
  /** GitHub's own name: THUMBS_UP, HEART, ROCKET, EYES, LAUGH, HOORAY, CONFUSED, THUMBS_DOWN. */
  content: string;
  count: number;
  viewerHasReacted: boolean;
}

/** How GitHub labels the person who wrote a comment: OWNER, MEMBER,
 *  COLLABORATOR, CONTRIBUTOR, FIRST_TIME_CONTRIBUTOR, NONE. Shown as the little
 *  badge beside the name — it is how a reader weighs a review at a glance. */
export type PrAuthorAssociation =
  | "OWNER" | "MEMBER" | "COLLABORATOR" | "CONTRIBUTOR"
  | "FIRST_TIME_CONTRIBUTOR" | "FIRST_TIMER" | "MANNEQUIN" | "NONE";

/** What everything a person wrote carries: who, when, whether they edited it,
 *  what standing they have, and how people reacted. */
export interface PrAuthored {
  reactions?: PrReaction[];
  /** Non-null when the comment was edited after posting — GitHub shows "edited". */
  editedAt?: string | null;
  association?: PrAuthorAssociation;
  /** You wrote it, so you may edit or delete it. */
  viewerDidAuthor?: boolean;
}

export interface PrThreadComment extends PrAuthored {
  id: string;
  /** The numeric id the REST reply endpoint wants; the `id` above is a GraphQL
   *  node id and the two are not interchangeable. */
  databaseId?: number | null;
  author: string;
  isBot: boolean;
  body: string;
  createdAt: string;
  /** Straight to this comment on GitHub, for when you need the full thing. */
  url?: string;
}

export interface PrThread {
  /** GraphQL node id — the only handle `resolveReviewThread` accepts. */
  id: string;
  path: string;
  line: number | null;
  /** The first line, when the thread covers a range. Null for one line. */
  startLine?: number | null;
  isResolved: boolean;
  /** The code under it has changed since; usually safe to skip. */
  isOutdated: boolean;
  /** The diff hunk GitHub kept with the comment. Present even when the thread
   *  is outdated and those lines are gone from the current diff. */
  diffHunk?: string;
  /** The line in the file as it was when the comment was written. */
  originalLine?: number | null;
  url?: string;
  comments: PrThreadComment[];
}

export interface PrReview extends PrAuthored {
  author: string;
  isBot: boolean;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
  body: string;
  submittedAt: string;
  url?: string;
  /** GraphQL node id, for reacting to the review body. */
  nodeId?: string;
  /** The commit this review was written against — what "since my last review"
   *  actually means, where a timestamp is only a guess at it. */
  commit?: string;
}

export interface PrComment extends PrAuthored {
  id: number;
  author: string;
  isBot: boolean;
  body: string;
  createdAt: string;
  url?: string;
  /** Bot noise reduced to its point — a 46KB coverage table is three numbers
   *  and 1,847 rows nobody reads. Null when nothing could be extracted. */
  digest?: string | null;
  /** GraphQL node id — what the reaction and edit mutations take. */
  nodeId?: string;
}

export interface PrCommit {
  oid: string;
  short: string;
  /** The subject line. */
  message: string;
  /** Everything after the subject — the paragraphs, the Co-authored-by
   *  trailers, the "why". Empty for a one-line commit. */
  body?: string;
  author: string;
  isMerge: boolean;
  /** Everyone credited, not just the first: a commit written with an agent
   *  carries a Co-authored-by trailer, and "X and claude committed" is the
   *  honest line. Includes the author; empty falls back to `author`. */
  authors?: string[];
  /** When it landed, so commits can be grouped by day like GitHub does. */
  committedAt?: string;
  /** A valid signature earns the Verified badge. */
  verified?: boolean;
  /** This commit's own check rollup: SUCCESS / FAILURE / PENDING / null. */
  checks?: "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED" | null;
}

export interface PrFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
  /** Unresolved threads anchored to this file. */
  comments: number;
  /** GitHub's own per-reviewer "viewed" tick, so marking a file read survives
   *  leaving the panel and matches what github.com shows. */
  viewed?: boolean;
  /** Where it came from, when the change is a rename. */
  previousPath?: string | null;
}

/** One entry in the conversation timeline that is not a comment: a push, a
 *  rename, a label, a merge. GitHub renders these inline between comments, and
 *  without them the conversation reads as if nothing happened between remarks. */
export interface PrEvent {
  kind:
    | "force-push" | "commit" | "renamed" | "labeled" | "unlabeled"
    | "assigned" | "unassigned" | "review-requested" | "review-request-removed"
    | "ready-for-review" | "convert-to-draft" | "merged" | "closed" | "reopened"
    | "cross-referenced" | "milestoned" | "demilestoned" | "head-ref-deleted"
    | "auto-merge-enabled" | "auto-merge-disabled";
  at: string;
  actor: string;
  /** One line of detail, already shaped for reading: the new title, the label
   *  name, the sha pair of a force-push, the PR that referenced this one. */
  detail?: string;
  /** Colour for the label chip on labeled/unlabeled. */
  tint?: string | null;
  url?: string;
}

/** One CI job behind a check — what actually has a log, and what a single
 *  re-run targets. */
export interface PrCheckJob {
  id: string;
  runId: string;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  url: string;
  /** Which attempt of the run this job belongs to (a re-run is a new attempt with new job ids). */
  attempt?: number;
  /** The name of the step that failed ("Tests (server)"), the human title when a log names no test. */
  failedStep?: string;
}

import type { TestVerdict } from "./failureVerdict.ts";

/** One failing test (or file, or step) cut out of a CI job. */
export interface CiFailure {
  kind: "bun" | "pytest" | "django" | "jest" | "tsc" | "step" | "annotation" | "output";
  /** The test, the file or the step that failed. */
  title: string;
  /** At most 4 KB, redacted, no escape bytes and no timestamps. */
  excerpt: string;
  /** The same failure on another run is the same signature: title plus the first message line, volatile parts removed. */
  signature: string;
  truncated: boolean;
}

/** What the client knows about the job and the server only guesses: used to key the cache and to title a step. */
export interface CheckFailuresHints { attempt?: number; step?: string }

/**
 * What `/prs/check-failures` answers. `state` is about the LOG: `read` (it was
 * read), `expired` (GitHub keeps logs 90 days), `toolarge` (over the 25 MB the
 * panel reads unasked; `sizeBytes` says how big), `unparsed` (read, and nothing in
 * it names a failure), `nolog` (GitHub has no job log for this id: an app or a
 * script posted the check), `unlogged` (it IS a job, and GitHub holds no log for it:
 * a runner that stops mid-job can leave none). `failures` may still hold what GitHub's annotations
 * or the check's own output kept.
 * `requests` is what this call cost on GitHub, 0 when it came from the cache.
 */
export type CheckFailures =
  | {
      ok: true;
      state: "read" | "expired" | "toolarge" | "unparsed" | "nolog" | "unlogged";
      source: "log" | "annotations" | "output" | "step" | "none";
      framework: CiFailure["kind"] | null;
      failures: CiFailure[];
      /** Failures found beyond the ten kept. */
      more: number;
      /** What each failure's history says (shared/failureVerdict.ts), one per entry of `failures`. Worked out when asked, never stored. */
      verdicts: TestVerdict[];
      readBytes: number;
      sizeBytes?: number;
      step?: string;
      at: number;
      cached: boolean;
      requests: number;
    }
  | { ok: false; kind: "budget"; resetAt: number | null; requests: number }
  | { ok: false; kind: "error"; error: string; requests: number };

/** One failing test in the CI view's "Failing tests" lens: a signature, counted over everything the app has read. */
export interface FailingTestRow {
  /** The test as a log named it (or the step, when no test was named). */
  title: string;
  /** What it said, in a few words (the normalised first message line). */
  gist: string;
  /** The check it failed in. */
  check: string;
  runs: number;
  prs: number;
  /** ms since epoch. */
  firstSeen: number;
  lastSeen: number;
  verdict: TestVerdict;
}

/** What `/prs/failing-tests` answers: the rows, and how much of the history they are counted from. */
export interface FailingTests {
  ok: true;
  rows: FailingTestRow[];
  /** Failed runs the app knows of in the last 90 days, and how many of them have been read for their tests. */
  failedRuns: number;
  readRuns: number;
  /** Only with `refresh`: what this call did. */
  refresh?: {
    /** Failed runs it read now (newest first), the most one refresh will. */
    read: number;
    cap: number;
    /** Left unread after this, for the next refresh. */
    pending: number;
    /** GitHub requests this call made: the whole cost. */
    requests: number;
    /** The newest push to the default branch, when it could be looked at. */
    main: "red" | "green" | "unknown";
    error?: string;
  };
}

/** What the cache already knows of a job's failures, for wording a row without asking GitHub. */
export interface CheckFailureSummary {
  state: Extract<CheckFailures, { ok: true }>["state"];
  source: Extract<CheckFailures, { ok: true }>["source"];
  count: number;
  more: number;
  titles: string[];
  /** One per title: what that failure's history says. */
  verdicts: TestVerdict[];
}

export interface PrChecklistItem { checked: boolean; text: string }

/**
 * What "Update branch" can do to the copy of that branch on this machine.
 *
 * The button merges the base into the head ON GITHUB, so the moment it
 * succeeds the local copy of that branch is a commit behind the remote it
 * tracks — and nothing said so. These are the only outcomes worth having
 * a word for, and only one of them is a write:
 *
 *   absent    no local copy of this branch at all — nothing to sync
 *   ff        the local branch can be fast-forwarded onto the remote
 *   diverged  the local branch has commits GitHub does not have, so after
 *             GitHub's merge the two histories can no longer fast-forward
 *   dirty     it is checked out somewhere with uncommitted changes
 *   busy      that checkout is mid-merge, mid-rebase or conflicted
 *
 * Everything except `ff` is a sentence to show, never an operation to try.
 */
export type PrLocalSync = "absent" | "ff" | "diverged" | "dirty" | "busy";

/** The local copy of a pull request's head branch, read with git alone — no
 *  network, so it costs nothing to ask alongside the behind count. */
export interface PrLocalHead {
  branch: string;
  exists: boolean;
  /** Absolute path of the worktree it is checked out in, if any. A branch
   *  nobody has checked out is the easy case: its ref can be moved forward
   *  without touching a working tree at all. */
  worktree?: string;
  /** Commits the local branch has that its remote does not. */
  ahead: number;
  /** Commits the remote has that the local branch does not — before GitHub
   *  adds the merge this button is about to make. */
  behind: number;
  /** Uncommitted changes in that worktree. False when it is not checked out:
   *  somebody else's dirty tree is not this branch's problem. */
  dirty: boolean;
  sync: PrLocalSync;
}

/** The three ways GitHub will land a pull request. */
export type PrMergeMethod = "squash" | "merge" | "rebase";

/**
 * What the repository itself allows, rather than what we assume.
 *
 * Every one of these is a repository setting, and each of them used to be
 * guessed: the panel hard-coded "squash" as the method, offered auto-merge on
 * repositories that forbid it, and always asked gh to delete the head branch —
 * on a repository that deletes it on merge, that is a second call whose only
 * possible outcomes are "already gone" and a failure that reads as if the
 * merge itself failed.
 */
export interface PrMergePolicy {
  /**
   * The methods this repository permits, in GitHub's own precedence — the
   * first is the one its merge button arrives already checked on, which is
   * what "just press the blue button" means for whoever wrote the convention.
   */
  allowed: PrMergeMethod[];
  /** "Allow auto-merge", off by default on a new repository. */
  auto: boolean;
  /** The repository deletes the head branch itself once a PR merges. */
  deletesBranch: boolean;
}

/**
 * The rules a merge into the base branch has to satisfy.
 *
 * Two sources and they are not equally visible. Rulesets are readable by anyone
 * who can read the repository; classic branch protection only by an admin, so
 * for everybody else the fields that live only there — the lock above all —
 * are `null`, meaning "GitHub did not say", never `false`.
 */
export interface PrMergeGate {
  /** The viewer's role: ADMIN, MAINTAIN, WRITE, TRIAGE or READ. */
  permission?: string;
  /** GitHub offers this viewer a merge past the rules ("merge without waiting"). */
  canBypass: boolean;
  /** Classic branch protection was readable (or the viewer is an admin, for
   *  whom a null rule means there is none), so its null fields are real. */
  protectionVisible: boolean;
  /** The base is read-only — "Lock branch", or a ruleset that restricts
   *  updates. `null` when only an admin could have told. */
  locked: boolean | null;
  /** Where the lock comes from: a ruleset's name, or "branch protection". */
  lockedBy?: string;
  /** False when branch protection refuses this viewer's pushes to the base,
   *  which refuses their merges too. */
  viewerCanPush?: boolean;
  /** Approving reviews required, the largest any rule asks for. */
  approvals: number;
  codeOwners: boolean;
  /** The most recent push needs approving by somebody other than who made it. */
  lastPushApproval: boolean;
  /** A new push dismisses approvals. `null` when that is not visible. */
  dismissStale: boolean | null;
  conversationResolution: boolean;
  /** The branch must be up to date with the base before merging. */
  upToDate: boolean | null;
  signatures: boolean;
  deployments: string[];
  /** The status contexts required on the base, by name. A required one that
   *  never shows up in the rollup is a reason of its own. */
  requiredContexts: string[];
  mergeQueue: boolean;
  inQueue: boolean;
}

export interface PrDetail extends PrSummary {
  /** When the server read this from GitHub (ms). A cached copy keeps its own, so a head on it can be compared with the moment a review finished. */
  readAt?: number;
  /** The commit `checks` belong to. It can trail `headSha` right after a push;
   *  see shared/prFreshness.ts, which decides what may be shown while it does. */
  checksSha?: string;
  /** Set by `trustHead` when this reading is not about the commit the pull
   *  request is on: the checks and the merge state were taken away. */
  checking?: { sha: string; why: string };
  /** The base branch's tip the pull request was last compared against (40 hex).
   *  `headSha` is inherited from the row and is the head's. */
  baseSha?: string;
  /** The author's profile name and public email, when GitHub has them: what a
   *  tracker member is matched against. Absent for a bot or a private profile. */
  authorName?: string;
  authorEmail?: string;
  body: string;
  mergeState: PrMergeState;
  /** Parsed out of the body — unchecked boxes are a merge signal on repos
   *  whose template carries a real checklist. */
  checklist: PrChecklistItem[];
  /** Same shape the row carries, and required here because the detail always
   *  fetches them. It used to be a bare `string[]`, which `extends PrSummary`
   *  made a compile error the moment the row learned about teams — and, before
   *  that, meant the sidebar asked the avatar proxy for a portrait of a team. */
  reviewers: PrReviewer[];
  assignees: string[];
  reviews: PrReview[];
  comments: PrComment[];
  threads: PrThread[];
  commits: PrCommit[];
  files: PrFile[];
  checks: PrCheckRollup;
  checksAll: PrCheck[];
  /** The author force-pushed after a review was submitted: that review is
   *  stale and the reviewer should be told rather than left guessing. */
  forcePushedSinceReview: boolean;
  /** You opened this one. GitHub will not let you review your own work, and
   *  neither should the panel. */
  viewerDidAuthor: boolean;
  /** Somebody asked you for a review. This is what the review tab is for. */
  viewerRequested: boolean;
  /** Everything that happened which is not a comment: pushes, renames, labels,
   *  the merge itself. Ascending, so it interleaves with comments by time. */
  timeline: PrEvent[];
  /** Everyone who has touched the conversation — the sidebar's avatar row. */
  participants: string[];
  /** Reactions on the pull request body itself. */
  bodyReactions: PrReaction[];
  /** Emoji on the body needs the PR's own node id. */
  nodeId?: string;
  projects: string[];
  /** Issues this pull request closes when it merges. */
  linkedIssues: { number: number; title: string; url: string; state: string }[];
  /** Armed auto-merge, so the UI can offer to cancel it rather than only arm it. */
  autoMerge?: { enabledBy: string; method: string } | null;
  mergedBy?: string | null;
  /** Short sha of the commit the merge put on the base branch. */
  mergeSha?: string | null;
  mergedAt?: string | null;
  closedAt?: string | null;
  createdAt?: string;
  /** You may edit the title/body. */
  viewerCanUpdate?: boolean;
  /** What this repository allows. Optional because a cached detail taken
   *  before this existed, and the demo fixture, have no opinion — the UI falls
   *  back to offering all three rather than to an empty menu. */
  mergePolicy?: PrMergePolicy;
  /** What the base branch demands, as far as GitHub lets the viewer see it.
   *  Absent when it could not be asked — see mergeGateOf. */
  gate?: PrMergeGate;
  /** Who owns the head branch. GitHub's own merge commit names it
   *  ("Merge pull request #7 from owner/branch"), and a merge made from here
   *  should read like every other merge on the base branch. */
  headRepoOwner?: string;
  /** What the page could not show because a list hit its page size. Silence
   *  here used to be a lie: a hundred-and-first file simply vanished. */
  truncated?: { files?: number; commits?: number; comments?: number; threads?: number; checks?: number };
}

/** What the last GitHub answer said about the hourly budget. */
export interface PrRate {
  limit: number;
  remaining: number;
  /** Epoch ms when it refills; 0 when never said. */
  resetAt: number;
  /** A limit answer is in force: nothing is asked until `resetAt`. */
  limited: boolean;
  seenAt: number;
}

export interface PrListResponse {
  ok: boolean;
  /** Null when this directory has no forge remote we understand. */
  repo: PrRepoId | null;
  prs: PrSummary[];
  /** When the cached copy was taken. The UI shows this rather than pretending
   *  to be live — every number here costs a subprocess. */
  fetchedAt: number;
  /** When the rows were last really read from GitHub. `fetchedAt` also moves on
   *  a read that failed (so the poll does not re-ask every beat); this does not,
   *  so it is the age of what is on screen. */
  dataAt?: number;
  /** GitHub's GraphQL budget as the last answer left it; absent before any. */
  rate?: PrRate;
  /** When the read behind these rows was SENT, on the server's clock (0 when
   *  unknown). A write's `at` is on the same clock: the only pair a client may
   *  compare to know whether a read saw the write. */
  startedAt?: number;
  stale: boolean;
  loading: boolean;
  /** The rows are here but their check states are still being fetched. */
  checksPending?: boolean;
  error?: string;
  /** `gh` missing or not logged in — a first-class state, not an error toast. */
  needsAuth?: boolean;
  /** How many pull requests match, across every page. */
  total?: number;
  /** Another page exists after this one. */
  hasNext?: boolean;
  /** Opaque cursor that fetches the page after this one. */
  cursor?: string | null;
  pageSize?: number;
}

export interface PrActionResult {
  ok: boolean; error?: string; detail?: string;
  /** A merge that landed: who pressed it, so the screen can say so before the
   *  next read does. */
  mergedBy?: string;
  /** The server's clock when the write settled; see PrListResponse.startedAt. */
  at?: number;
  /** Update branch only: GitHub refused because base and head conflict — the
   *  one refusal the panel can offer to resolve. */
  conflict?: boolean;
  /** Update branch only: the head GitHub had when the request was made, so a watch can tell the new one apart. */
  headBefore?: string;
  /** Update branch only: GitHub accepted the request (it answers 202, queued)
   *  but the branch had not moved when last read, so nothing was synced here. */
  requested?: boolean;
  /** Update branch only: GitHub refused because its pull request has not caught up
   *  with the branch it already updated ("head sha didn't match"). */
  prLagging?: boolean;
}

/** State of the Claude Code hook wiring (#187), read from ~/.claude/settings.json. */
export interface HookSetupStatus {
  /** Our forwarder is present in settings.json right now. */
  installed: boolean;
  /**
   * The GATE hook is wired right now — a separate switch from the forwarder,
   * because it is a separate bargain: telemetry may never stop a tool call,
   * and the gate exists to hold one until a person decides.
   */
  gate: boolean;
  /** The gate script ships with this build. False = the switch is unavailable. */
  gateBundled: boolean;
  /** The wired gate command names a script that is no longer on disk (a moved
   *  or deleted build). The command passes calls through in that state rather
   *  than deny everything; this is how the Lantern says the gate is not holding. */
  gateScriptMissing?: boolean;
  /** …and the stored command has no guard for that (installed before it existed),
   *  so every tool call is denied rather than let through. */
  gateDenies?: boolean;
  /** The hook scripts are shipped with this build (a source checkout, or a
   *  packaged install that carries hooks/). False = install is unavailable. */
  bundled: boolean;
  /** Where the change is written, shown so the user knows what they are editing. */
  settingsPath: string;
  /** The interpreter the wired command uses (python3, or py on Windows). The
   *  hooks run under it; the install itself does not. */
  python: string;
  /** What that interpreter says it is ("3.12"), or null when it does not answer: not on PATH. */
  pythonVersion?: string | null;
}

export interface HookSetupResult {
  ok: boolean;
  /** The wiring state after this call. */
  installed: boolean;
  /** Whether settings.json actually changed (false = it was already so). */
  changed: boolean;
  /** The backup written before the change, when there was one. */
  backup?: string;
  settingsPath: string;
  error?: string;
}

// --- remote access ----------------------------------------------------------

/** An address another device could reach this machine on. */
export interface ReachableAddress {
  address: string;
  /** Interface name, so "which network is this" is answerable. */
  iface: string;
  /** A tailnet address (CGNAT 100.64/10) rather than a plain LAN one: works
   *  from anywhere, but only for devices already on the tailnet. */
  tailnet: boolean;
  /** CIDR of the local subnet, used to scope the firewall command. */
  subnet: string | null;
  /** The full base URL to open, when it is not the default `http://address:port`
   *  — a Tailscale HTTPS name, say. Present ⇒ the QR uses this verbatim. */
  url?: string;
  /** Served over HTTPS (a secure context): the only kind a phone can PAIR over. */
  secure?: boolean;
  /** A friendlier name than the raw address, e.g. "Tailscale (HTTPS)". */
  label?: string;
}

/** What "Turn on HTTPS" (`POST /remote/serve`) came back with. Failures carry
 *  the one action that fixes them: a link to open, a command to copy, or words. */
export interface ServeResult {
  ok: boolean;
  reason?: "not-enabled" | "access-denied" | "no-https" | "absent" | "failed";
  /** The HTTPS address on success; the page that turns Serve on for `not-enabled`. */
  url?: string;
  /** A command for the person to run themselves. Never run by the app. */
  command?: string;
  message?: string;
}

/** The firewall most likely to be dropping traffic, and the fix. Never run by
 *  the app: it prints the command for a human to read and paste. */
export interface FirewallHint {
  tool: "ufw" | "firewalld" | "nftables";
  command: string;
  undo: string | null;
}

/** A device that has reached this machine over the network. */
export interface RemoteDevice {
  address: string;
  firstAt: number;
  lastAt: number;
  /** Sockets open from it at this instant: the event stream, a terminal, the
   *  notification mirror. Above zero means it is connected now. */
  live: number;
  /** Its User-Agent, condensed to something a person recognises. */
  label: string;
  agent: string;
  hits: number;
  /** Refused at the door until it is let back in or the server restarts. */
  blocked: boolean;
  /** This machine reaching itself through one of its own addresses rather than
   *  loopback. Shown, named, and never offered a Disconnect. */
  self?: boolean;
}

/**
 * What a paired device is allowed to do. See server/src/devices.ts.
 *
 * Three levels rather than a permission matrix: looking at things, answering
 * the thing an agent is stopped on, and operating the machine.
 */
export type DeviceScope = "read" | "answer" | "full";

/** A phone (or anything else) that holds its own credential to this machine. */
export interface PairedDevice {
  id: string;
  /** Whatever it called itself when it paired. */
  label: string;
  scope: DeviceScope;
  createdAt: number;
  /** Last request it made, recorded at most once a minute. */
  lastSeenAt?: number;
  /** Set when forgotten. The row stays so "did I definitely cut it off" is
   *  answerable rather than inferred from an absence. */
  revokedAt?: number;
}

/**
 * A device that has typed the code and is waiting on somebody at the machine.
 *
 * Carries the code so the pane can show it beside the request: the person
 * accepting is meant to check that the six digits on the phone in their hand
 * are the six digits on the screen, which is the step that makes this more
 * than a button that says yes.
 */
export interface PairRequest {
  id: string;
  code: string;
  label: string;
  agent: string;
  ip: string;
  claimedAt: number;
  expiresAt: number;
}

/** The credential, sealed to the key the phone generated for this pairing. */
export interface PairWrapped {
  /** The server's ephemeral P-256 public key, base64url. */
  pub: string;
  iv: string;
  data: string;
}

/** Everything the Remote pane needs about pairing, in one poll. Local only. */
export interface PairState {
  /** The live invitation, if the pane has started one. */
  ticket: { id: string; code: string; expiresAt: number } | null;
  /** Claims waiting on a decision, oldest first. */
  pending: PairRequest[];
  devices: PairedDevice[];
}

/**
 * An agent CLI this app knows how to connect, and how.
 *
 * Everything not installed is listed too, rather than hidden: a list of what is
 * present says nothing about what is *supported*, and that is the question
 * somebody has before they decide to try a second agent at all.
 */
export interface KnownAgent {
  id: string;
  label: string;
  /** The executable looked for on PATH. */
  bin: string;
  /** How it reports: our own hook forwarder, its OpenTelemetry exporter, or —
   *  for a CLI that exports neither — the chat panel driving it, which turns
   *  the frames of its own turns into events. `chat` agents have nothing to
   *  connect and nothing to undo, and are only ever seen while a chat here is
   *  running them. */
  via: "hooks" | "otel" | "chat";
  /** The file connecting it writes. Shown, so nobody has to guess. */
  configPath: string;
  /** A fragment of the `source_app` its events arrive under. Not the whole
   *  thing: for an OTel agent that is the CLI's own `service.name`, which this
   *  app does not choose and cannot pin. */
  match: string;
  /** How to get it, for the ones that are not here. */
  install: string;
  /** What connecting it actually does, in a few words. */
  connects: string;
}

/** One thing to do next about an engine. `command` is typed in a terminal as
 *  is; `login` is a command that asks the person for a password agentglass
 *  never sees; `action` is a button in the app; `manual` is a sentence. */
export interface EngineFix {
  what: string;
  kind: "command" | "login" | "action" | "manual";
  command?: string;
  action?: string;
}

export interface EngineVerdict {
  ok: boolean;
  /** The sentence that says why not, with what to do next. */
  why?: string;
}

/** What this machine knows about one engine. Names only: nothing here is read
 *  from a credential file, and a line a CLI printed is cut down to names
 *  before it gets in. */
export interface EngineReadiness {
  id: string;
  title: string;
  found: boolean;
  path: string | null;
  version: string | null;
  /** The oldest version agentglass can drive, when there is one. */
  min: string | null;
  /** null: it could not be told (the command timed out or failed). */
  versionOk: boolean | null;
  /** A probe command timed out: the engine is not known to be broken, only not yet answered. */
  slow?: boolean;
  account: { signedIn: boolean | null; provider?: string; account?: string; model?: string };
  /** The one-line test costs a turn, so it is never run by itself. */
  answers: { state: "ok" | "failed" | "never" | "running"; at?: number; ms?: number; error?: string };
  roles: { worker: EngineVerdict; orchestrator: EngineVerdict };
  /** Ordered: the first one is the next thing to do. */
  missing: EngineFix[];
  envelope: { via: string | null; enforced: "yes" | "partly" | "no"; note: string };
}

export interface EnginesReport {
  /** The machine these answers are about. */
  host: string;
  engines: EngineReadiness[];
}

/**
 * What the first run is told about this machine, read once at launch
 * (GET /setup/state).
 *
 * `setupDone` is null until somebody writes it: "never asked" is not "not
 * finished", and the difference decides whether the machine's own facts are
 * allowed to answer. The rest are facts no window has to guess at.
 */
export interface SetupState {
  setupDone: boolean | null;
  /** A setup run was left open: a reload resumes it at step 1. */
  setupInProgress: boolean;
  /** The agent a first terminal starts (an engine id). */
  setupAgent: string;
  /** The tutorial cards already read, as a comma list. */
  tutorialSeen: string;
  projectOpen: boolean;
  sessionsSeen: boolean;
  hooksInstalled: boolean;
  homedir: string;
}

/** One repository a folder holds, as step 4 lists it: a name, a path, a branch. */
export interface SetupRepoRow {
  name: string;
  root: string;
  branch: string;
}

/** What step 4's folder read answers. `exists` false is a folder that is gone;
 *  `exists` true with no rows is a folder with no git repository in it. */
export interface SetupRepos {
  /** The absolute path it read ("" when the text was not a path at all). */
  path: string;
  exists: boolean;
  repos: SetupRepoRow[];
  /** More repositories were there than were listed (`repos` is the first 200). */
  capped: boolean;
}

/** One repository the Finder found: what the row needs and nothing more. */
export interface SetupScanRow {
  name: string;
  root: string;
  /** The folder the row groups under. */
  parent: string;
  branch: string;
  /** When the checkout was last worked in, epoch ms; 0 when it could not be read. */
  touchedAt: number;
}

/** Where a search stands. `stopped` is the cap or the person pressing Stop. */
export type SetupScanState = "running" | "done" | "stopped" | "failed";

/** What one search found, as `GET /setup/scan?id=` reports it. */
export interface SetupScan {
  id: string;
  state: SetupScanState;
  /** The folders it looks in, in full. */
  roots: string[];
  /** Folders read so far. */
  folders: number;
  /** The folder the walk is reading now, for the live line. */
  current: string;
  repos: SetupScanRow[];
  /** Why it stopped early, or null when it reached the end. */
  capped: "count" | "time" | "person" | null;
  startedAt: number;
  elapsedMs: number;
  /** What it never enters, for the Finder's own sentence. */
  skips: string[];
  /** The server's own sentence when the search could not run. */
  error?: string;
}

export interface AgentProbe extends KnownAgent {
  /** On PATH right now. */
  found: boolean;
  /** Where, when it was found. */
  path: string | null;
  /** Its config currently points at a local agentglass. */
  connected: boolean;
  /**
   * When an event from it last arrived, or null if one never has.
   *
   * The half that matters, and deliberately independent of `connected`: a
   * config that was written and an event that landed are different facts, and
   * every failure here looks like a successful write — a file in the right
   * shape the CLI does not read, a session started before the change, a typo in
   * an endpoint. A tick over a file that changed nothing stops the search.
   */
  seenAt: number | null;
}

/** How often a budget resets. Calendar periods, not trailing windows — the
 *  reset is what makes a number feel like a budget rather than an average. */
export type BudgetPeriod = "day" | "week" | "month";

/**
 * A spending limit somebody chose.
 *
 * The insights used to fire on constants, which makes them noise on a project
 * that genuinely costs that much and silent on one where a tenth would be
 * alarming. Three fields, deliberately: how much, over what period, for what.
 */
export interface Budget {
  /** Project root this applies to. Empty means the whole machine. */
  root: string;
  /** Exact model name this applies to. Empty means all of them. */
  model: string;
  /** In USD, matching every other cost in this app. */
  limit: number;
  period: BudgetPeriod;
}

/**
 * What the gate does with a call by rule, without waiting for a person. See
 * server/src/gaterules.ts. Read from `gateRules` in config.json.
 */
export interface GateRule {
  /** Project root this applies to. Empty means the whole machine. */
  root: string;
  /** Tool names let through without a hold. A trailing `*` matches a prefix. */
  allow: string[];
  /** Tool names denied outright. Wins over `allow`. */
  deny: string[];
  /** What happens to a tool on neither list. */
  otherwise: "allow" | "hold" | "deny";
  /** What happens to a call once a budget covering it is over. */
  overBudget: "hold" | "deny";
  /** Only its deny list counts: it never becomes the rule that speaks for a
   *  call. Set on a row read from the old `gateTools` key when `gateRules`
   *  exists too — see legacyGateTools() in server/src/config.ts. */
  denyOnly?: boolean;
}

/** A budget, and where it stands right now. */
export interface BudgetStatus {
  budget: Budget;
  /** The window evaluated, UTC and inclusive — so a panel can say which days
   *  the number covers rather than implying it covers all of them. */
  fromDay: string;
  toDay: string;
  spent: number;
  /** Fraction of the limit. Above 1 when over, which is left uncapped: "180%"
   *  is the useful number and "100%" would hide how far past it went. */
  pct: number;
  level: "ok" | "warn" | "over";
}

/** Whether another device can reach this server, and whether one ever has. */
export interface RemoteStatus {
  /** Bound off loopback, so off-box traffic can arrive at all. */
  exposed: boolean;
  bind: string;
  port: number;
  /** Private-network origins accepted. An exposed port without it 403s. */
  trustLan: boolean;
  tokenRequired: boolean;
  /** This port serves the dashboard itself, not only the API. */
  webUi: boolean;
  /** Ready-to-open addresses. Never a credential: a device is added by
   *  pairing (see PairState), not by being handed a link. */
  urls: string[];
  addresses: ReachableAddress[];
  clients: { count: number; lastAt: number | null; addresses: string[]; liveCount: number };
  /** One row per device that has reached this machine. `live` is sockets held
   *  open right now, which is the difference between "is here" and "was here". */
  devices: RemoteDevice[];
  firewall: FirewallHint | null;
  /** This machine's tailnet identity, and whether we could confirm it. Optional
   *  only so a client can talk to an older server without crashing. */
  tailnet?: TailnetHealth;
}

/**
 * What the server knows about this machine's Tailscale name, and how it knows.
 *
 * The gate that admits the phone's WebSocket reads this set, so an empty one is
 * not cosmetic — it refuses `/stream` while REST keeps answering, which is the
 * shape of "the app looks alive and stopped buzzing". `problem` is what makes
 * "no tailnet" and "could not ask tailscale" different answers on screen; they
 * used to be the same empty set. The server's remote.ts is the authority.
 */
export interface TailnetHealth {
  /** `tailscale` was on PATH at the last look. */
  installed: boolean;
  /** Names this machine is trusted to answer to right now. */
  names: string[];
  /** When the last ANSWER landed. 0 ⇒ there has never been one. */
  at: number;
  /** Set while tailscale cannot be asked: `names` is the last known value, held
   *  on a deadline, not a fresh one. */
  problem?: string;
  /** Consecutive failed probes. */
  fails?: number;
  /** The hold expired — `names` is empty because the server gave up on it, not
   *  because the tailnet is empty. A phone on its MagicDNS name is refused. */
  dropped?: boolean;
}

// --- what this machine is doing, and what is in this checkout ---------------
// Defined here rather than imported from server/src, so the web bundle names
// the same shapes without pulling a module that reads /proc into the browser.
// The server's machine.ts and files.ts are the authorities; these mirror them.

/** One listening TCP socket. */
/** One thing that has piled up in a checkout, and the line that clears it. */
export interface TidyFinding {
  id: string;
  title: string;
  what: string;
  items: string[];
  extra: number;
  /** Null where there is no command safe enough to offer — see `note`. */
  command: string | null;
  note?: string;
  /**
   * The three questions somebody should be able to answer before pressing
   * Enter on a command that changes their repository, and could not answer
   * from the list alone.
   *
   * `why` is the evidence — the actual thing git said that put this row here,
   * so the finding is checkable rather than trusted. `effect` is what the
   * command does, in plain words. `risk` is the worst case, including the
   * common one where git simply refuses.
   */
  why: string;
  effect: string;
  risk: string;
  /**
   * Items that are in the list but deliberately NOT in the command.
   *
   * Watching it run is what put this here: seven branches deleted cleanly and
   * two refused, in red, because they were checked out in a worktree. Both
   * refusals were predictable — `git worktree list` names every branch that is
   * checked out — so the panel knew and said nothing, and let the user find
   * out from stderr.
   */
  blocked: { name: string; why: string }[];
  /** A few lines of monospace drawing. The situations here are all shapes —
   *  something pointing at something that is gone — and a shape is faster to
   *  see than to read. */
  diagram: string[];
}

export interface TidyReport {
  root: string;
  base: string;
  findings: TidyFinding[];
  error?: string;
}

export interface PortEntry {
  port: number;
  addr: string;
  proc: string | null;
  pid: number | null;
  /** Where the process was started — the worktree, nine times out of ten. */
  cwd: string | null;
  /** Owned by the user running the server: the only ones we can name, and the
   *  only ones we would ever signal. */
  mine: boolean;
  /** Seconds since it started, or null when /proc would not say. Age is the
   *  difference between "the dev server I just started" and "something that
   *  has been holding a port since this morning". */
  ageSec: number | null;
  /**
   * Its ancestry runs through an agent's tool-call shell.
   *
   * A fact, not a verdict: an agent starts a server on purpose all the time.
   * What it buys is the answer to "who started this, then" for a process
   * nobody in front of the screen remembers launching — which is the whole
   * question you ask when a port is taken and you do not know by what.
   */
  fromAgent: boolean;
  /** Its working directory is gone. Whatever checkout it was serving has been
   *  deleted underneath it, so nothing it is doing can still matter. */
  cwdGone: boolean;
  /**
   * What started it, nearest first — `bun ← bash ← agentglass-server`.
   *
   * `fromAgent` answers yes-or-no; this answers "by what". The difference
   * matters when the chain is the explanation: a `bun` under a login shell is
   * something left running, and the same `bun` under this app's own sidecar
   * came out of an agent's terminal and inherited that terminal's environment
   * — which is how one ended up bound to every interface carrying a token
   * nobody meant to hand out.
   *
   * Empty for other users' processes and for orphans whose parents have gone.
   */
  ancestry: Forebear[];
  /** Bound to every interface rather than to loopback. Stated rather than left
   *  to be spotted in `addr`: it is the one fact on the row whose consequence
   *  leaves the machine. */
  publicBind: boolean;
  /** The binary behind it has been deleted or replaced on disk — the kernel
   *  keeps the inode alive, so it is still running code you no longer have.
   *  Usually a rebuild underneath a server somebody forgot to restart. */
  exeGone: boolean;
  /** The folder it is about: what it serves when its command line says so
   *  (`http.server --directory`), else where it was started. */
  dir: string | null;
  /** That folder is under /tmp or /var/tmp. */
  tmpLeftover: boolean;
  /** Another listener of the same program serves the same folder. */
  duplicate: boolean;
  /** Seconds since anything last connected, once past the idle limit. */
  idleSec: number | null;
}
/** One rung of a process's ancestry. */
export interface Forebear { pid: number; name: string }
export interface PortsReport { ports: PortEntry[]; mine: number; external: number; error?: string }

/**
 * A git lock file, and whether anything is behind it.
 *
 * Git does not take a kernel lock — it creates a file and relies on O_EXCL, so
 * the lock IS the file's existence and nothing in it says who made it. The
 * holder is inferred from the other end: a live `git` working in this checkout.
 * See server/src/gitlocks.ts.
 */
export interface GitLock {
  /** The checkout it belongs to — a linked worktree in its own right. */
  repo: string;
  /** `index.lock`, `HEAD.lock`, `refs/heads/main.lock`. */
  name: string;
  path: string;
  ageSec: number;
  heldBy: { pid: number; cmd: string } | null;
  /** Nothing is holding it. Usually means safe to delete; `ageSec` is beside it
   *  because a two-second-old lock is a git mid-write the scan just missed. */
  stale: boolean;
}
export interface GitLocksReport { locks: GitLock[]; scanned: number; error?: string }

/** One environment variable, with its value withheld when it looks like a
 *  secret. `null` means hidden; `""` is a real, empty value. */
export interface EnvVar { key: string; value: string | null; masked: boolean }
/**
 * Everything about one process that will not fit on a row.
 *
 * The command line in full, what started it, and the environment it was given
 * — which is where the explanation for a stray process actually lives, and also
 * where its secrets do. See server/src/procdetail.ts for the masking rule.
 */
export interface ProcDetail {
  pid: number;
  comm: string;
  cmd: string;
  cwd: string | null;
  ageSec: number | null;
  ancestry: Forebear[];
  env: EnvVar[];
  error?: string;
}

/** One process worth showing. */
export interface ProcEntry {
  pid: number;
  ppid: number;
  comm: string;
  cmd: string;
  /** Percent of one core since the previous sample, or null on the first one —
   *  a rate needs two readings. */
  cpu: number | null;
  rss: number;
  cwd: string | null;
  /** Descended from this server (or from a tmux it started). */
  ours: boolean;
}
export interface MachineTotals {
  /** Busy percent across all cores, 0..100; null on the first sample. */
  cpu: number | null;
  cores: number;
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  /** Hottest thermal zone in °C, or null where the kernel exposes none. */
  tempC: number | null;
  load1: number;
  diskFree: number;
  diskTotal: number;
}

export interface ResourceReport {
  procs: ProcEntry[];
  /** The whole machine, so the panel can say what share of it is ours. */
  machine: MachineTotals;
  totalCpu: number | null;
  totalRss: number;
  oursCpu: number | null;
  oursRss: number;
  seen: number;
  rated: boolean;
}

/** A process left behind, with the origin read from its own paths: a checkout,
 *  an agent scratchpad or a temp wrapper. */
export interface OrphanProc {
  pid: number;
  comm: string;
  cmd: string;
  /** Where it was started, without the kernel's " (deleted)" suffix. */
  cwd: string | null;
  cwdGone: boolean;
  ageSec: number | null;
  /** Percent of one core, averaged over the recent samples; null before two. */
  cpu: number | null;
  rss: number;
  /** Why it was flagged, in plain words. Never empty. */
  reasons: string[];
  /** The agent scratchpad or worktree it came from, when the paths say. */
  origin: string | null;
  /** The agent session whose scratchpad it ran from, when the path names one. */
  session: string | null;
  /** Above the CPU threshold for long enough to ask a person: the badge. */
  hot: boolean;
}
export interface OrphanReport { procs: OrphanProc[]; at: number; hotCpu: number }
export interface OrphanStopResult { ok: boolean; error?: string; detail?: string }

export interface SpaceDir { path: string; name: string; bytes: number; reclaimable: boolean }
export interface SpaceReport { root: string; bytes: number; freeable: number; dirs: SpaceDir[]; error?: string }

/** What a disk-cleanup line is about. `explain` kinds are only ever shown. */
export type DiskCleanKind =
  | "docker-images" | "docker-cache" | "docker-containers" | "docker-volumes"
  | "worktree" | "package-cache" | "claude-temp" | "trash"
  | "snapshots" | "swapfile" | "logins" | "toolchain" | "tracker" | "memory";
/** inuse: leave it, it is being used. safe: the plan removes it. ask: a person
 *  has to look first, never in the plan. explain: shown so the numbers add up,
 *  never deletable. */
export type DiskCleanVerdict = "inuse" | "safe" | "ask" | "explain";
/** The only things a clean can remove. The client never sends one: it sends a
 *  line id and the server resolves the target from a fresh scan. */
export type DiskCleanTarget =
  | { via: "fs"; root: string; path: string }
  | { via: "worktree"; repo: string; path: string }
  | { via: "docker"; what: "images" | "cache" }
  /** Exactly the containers the scan showed: `docker rm` of these ids and nothing else. */
  | { via: "docker"; what: "containers"; ids: string[] };
export interface DiskCleanLine {
  /** Stable between scans, so a click made on one scan finds its line in the next. */
  id: string;
  kind: DiskCleanKind;
  /** The mount point of the disk this lives on (from df). */
  mount: string;
  /** What it is, in plain words. */
  label: string;
  /** null: could not be measured without root. */
  bytes: number | null;
  /** With a null `bytes`: the exact command the person can run themselves to size it. Agentglass never runs it. */
  sizeCommand?: string;
  verdict: DiskCleanVerdict;
  /** Why that verdict, in plain words. */
  why: string;
  /** Set only on a `safe` line. */
  target: DiskCleanTarget | null;
}
/** One item of the report the engine wrote about a scan: safe / check / keep, why, and what brings it back. */
export type DiskExplainVerdict = "safe" | "check" | "keep";
export interface DiskExplainItem { id: string; verdict: DiskExplainVerdict; why: string; regen: string }
/** The background report about a kept scan. Paths, sizes and kinds went in; no file contents ever did. */
export interface DiskExplain {
  status: "running" | "ready" | "error";
  /** The scan (`DiskCleanReport.at`) this report is about. */
  scanAt: number;
  startedAt: number;
  /** How many items were sent, and the rough size of the exchange before it ran. */
  count: number;
  estIn: number;
  estOut: number;
  items?: DiskExplainItem[];
  error?: string;
  costUsd?: number;
  model?: string;
}
export interface DiskCleanMount { mount: string; source: string; size: number; free: number; /** Bytes of `safe` lines living on it. */ safeBytes: number }
/** Free space of the home filesystem and what it means: ok, low (a quiet badge) or critical (one notification per crossing). */
export interface DiskSpace { state: "ok" | "low" | "critical"; free: number; total: number }
export interface DiskCleanReport {
  /** Home filesystem free space, measured when the scan finished. */
  space?: DiskSpace;
  lines: DiskCleanLine[];
  mounts: DiskCleanMount[];
  /** Total of the `safe` lines: the plan. */
  safeBytes: number;
  at: number;
  /** When the scan behind this report finished. Null while the first one runs. */
  generatedAt?: number | null;
  /** `scanning`: nothing has finished yet, so ask again in a few seconds. */
  state?: "ready" | "scanning";
  /** What to say when there is no report yet. */
  note?: string;
  /** Things that could not be read (Docker missing, gh signed out...), in plain words. */
  problems: string[];
  /** Set only on a kept scan read back on open: why it should not be trusted (a clean ran since, or it is too old). */
  staleWhy?: string | null;
  /** The engine's report on this scan, kept with it. Absent until one is asked for. */
  explain?: DiskExplain;
}
export interface DiskCleanLineResult {
  id: string;
  label: string;
  /** planned: dry run. needs-sudo: root owns part of it, nothing was escalated. */
  status: "planned" | "freed" | "nothing" | "needs-sudo" | "refused" | "failed";
  /** Bytes the disk gained, df before/after on the line's mount; 0 when it did not grow. */
  freed: number;
  detail?: string;
}
export interface DiskCleanRunResult {
  ok: boolean;
  error?: string;
  dryRun: boolean;
  lines: DiskCleanLineResult[];
  /** Free bytes on each mount before the first deletion and after the last. */
  mounts: { mount: string; before: number; after: number }[];
  freed: number;
}

export interface FindReport {
  ok: boolean;
  files: string[];
  /** Directories whose path matches too.
   *
   *  Typing `guest-checkout-v2` used to answer with the forty files inside
   *  that folder and never with the folder — which is the one result that says
   *  "here is the thing you named". Kept apart from `files` rather than mixed
   *  in, because opening one is a different action: a file opens in the
   *  viewer, a directory moves the tree. */
  dirs: string[];
  truncated: boolean;
  via: string;
  error?: string;
}
/** A folder the machine search may be rooted at — see server/src/disk.ts.
 *  `places` is a menu, `roots` is the boundary; the two are not the same list. */
export interface DiskPlace { path: string; label: string }
/** One row of the finder's DEVICES list: a volume udisks knows, as the sidebar draws it. */
/** One line of GTK's bookmarks file: a pinned place. `path` is set for a folder of this machine; a remote (sftp, smb) has only its `uri`. */
export interface PinnedPlace { uri: string; label: string; path?: string }

export interface Volume {
  /** The block device the actions name (`/dev/sdb1`); the server resolves it against its own last listing. */
  id: string; name: string;
  encrypted: boolean; locked: boolean; mounted: boolean; mountPoint?: string;
  /** What the eject button does and says: "eject" for removable media, "unmount" for the rest, none for neither. */
  release: "eject" | "unmount" | null;
  size: number;
  /** Set on a mounted remote (`id` is then its address): which protocol, so the row is drawn and offered Disconnect as Strata's. */
  remote?: "smb" | "sftp";
}
/** One step of connecting to a remote: what gio is waiting for, or how it ended. Everything in `message` is gio's own text and is shown as text, never run. */
export type RemoteStep =
  | { state: "password"; session: string; message: string; fields: ("User" | "Domain" | "Password")[]; defaults: { User?: string; Domain?: string } }
  | { state: "question"; session: string; message: string; choices: string[] }
  | { state: "done"; mountPoint?: string; uri: string }
  | { state: "error"; error: string; missing?: boolean };
/** What the Network row finds: addresses gio can list on `network:///`. */
export interface NetworkList { ok: boolean; entries: { name: string; uri: string }[]; error?: string }
export interface VolumeList { ok: boolean; devices: Volume[]; error?: string }
export interface DiskPlaces { ok: boolean; home: string; roots: string[]; places: DiskPlace[]; error?: string }

/* --- browsing a place, and looking at a file ------------------------------
 * Mirrors server/src/browse.ts, which is the authority. One pair of shapes for
 * BOTH worlds the finder can see — the open checkout and the home folders —
 * because the split between them was invisible to whoever was using it. */

export type BrowseKind = "dir" | "file" | "link";

export interface BrowseEntry {
  name: string;
  kind: BrowseKind;
  /** Bytes for a file; null for a folder, which shows `items` instead. */
  bytes: number | null;
  items: number | null;
  /** Epoch millis; rendered relative on the client, where the clock is. */
  mtime: number;
  hidden: boolean;
  /** Listed but not openable: the finder may name a dotted entry, not enter or read it. */
  locked?: boolean;
  /** Why it is locked, when that deserves its own sentence. */
  why?: string;
}

export interface BrowseReport {
  ok: boolean;
  path: string;
  /** Null at the boundary, which is what stops `..` from walking out of it. */
  parent: string | null;
  entries: BrowseEntry[];
  more: number;
  /** How many entries the dotted-path rule left out — said rather than hidden. */
  hiddenSkipped: number;
  error?: string;
}

/** One page of a folder, `/browse/list`: the disk's order, 128 at a time. Mirrors server/src/browselist.ts. */
export interface BrowsePage {
  ok: boolean;
  path: string;
  /** Entries in the folder after the hidden rule, known from the first page. */
  total: number;
  entries: BrowseEntry[];
  /** Where the next page starts; null on the last. */
  next: number | null;
  hiddenSkipped: number;
  error?: string;
}

export type PreviewKind = "image" | "image-convert" | "text" | "pdf" | "video" | "audio" | "binary" | "dir";

export interface FileFacts {
  ok: boolean;
  path: string;
  name: string;
  kind: PreviewKind;
  mime: string;
  bytes: number;
  mtime: number;
  /** Read from the file's own header — no decoder, no dependency. */
  width?: number;
  height?: number;
  /** The head of a text file, so a preview needs no second call. */
  text?: string;
  textTruncated?: boolean;
  /** For an image the browser cannot draw: the tool on this machine that
   *  could convert it, or null when there is none. */
  converter?: string | null;
  error?: string;
}
/** What ffprobe says about an audio or video file. Mirrors server/src/mediafacts.ts. */
export interface MediaFacts {
  ok: boolean;
  duration?: number;
  video?: { codec: string; width: number; height: number; fps?: number };
  audio?: { codec: string; channels?: number; sampleRate?: number };
  bitRate?: number;
  title?: string;
  artist?: string;
  album?: string;
  track?: string;
  error?: string;
}
/** What git knows about one file the finder has selected. Mirrors server/src/fileGit.ts. */
export type FileGitStatus = "clean" | "modified" | "added" | "deleted" | "renamed" | "untracked" | "ignored" | "conflict";
export interface FileGitFacts {
  ok: boolean;
  /** False for a file that is not inside a repository. */
  repo: boolean;
  status?: FileGitStatus;
  /** The path as the repository names it: the checkout's folder name, then the path inside it. */
  path?: string;
  added?: number;
  removed?: number;
  branch?: string;
  commit?: { hash: string; subject: string; at: number };
  error?: string;
}
export interface GrepHit { rel: string; line: number; text: string; at: number; len: number }
export interface GrepReport { ok: boolean; hits: GrepHit[]; files: number; truncated: boolean; via: string; error?: string }

// --- github issues ---------------------------------------------------------
// Mirrors server/src/issues.ts, which is the authority.

export interface IssueLabel { name: string; color: string }
export interface IssueRow {
  number: number;
  title: string;
  state: string;
  author: string;
  labels: IssueLabel[];
  assignees: string[];
  comments: number;
  updatedAt: string;
  url: string;
}
/** How work on an issue was started, and where it lives. */
export type StartMode = "worktree" | "shell" | "claude" | "plan" | "branch";
export interface IssueWork {
  number: number;
  repo: string;
  branch: string;
  path: string;
  mode: StartMode;
  window?: string;
  startedAt: number;
}
/** One comment under an issue. */
export interface IssueComment {
  author: string;
  body: string;
  createdAt: string;
  url: string;
}
export interface IssueDetail extends IssueRow {
  body: string;
  /** Oldest first, the newest 50 of a longer thread. */
  thread: IssueComment[];
  createdAt: string;
  milestone: string | null;
  work: IssueWork | null;
}
/**
 * A pull request that has something to do with an issue.
 *
 * `linked` is the difference between the two things GitHub's timeline calls a
 * reference, and it is not cosmetic: a linked pull request is one somebody
 * attached to the issue and is what will close it, while a mention is a `#123`
 * that appeared in a body somewhere. Showing the second as the first promises
 * a fix nobody committed to.
 */
export interface IssuePr {
  number: number;
  title: string;
  /** OPEN | CLOSED | MERGED, as GitHub spells it. */
  state: string;
  url: string;
  draft: boolean;
  linked: boolean;
}
export interface IssuePrsReport { ok: boolean; prs: IssuePr[]; error?: string }
export interface IssuesReport { ok: boolean; issues: IssueRow[]; error?: string }
/** What the issue filters count: yours, open, everything. `/issues/counts`. */
export interface IssueViewCounts { mine: number; open: number; all: number }
export interface IssueStartResult {
  ok: boolean; error?: string; work?: IssueWork; prompt?: string; cwd?: string;
}
export interface IssueActionResult { ok: boolean; error?: string; detail?: string; dirty?: string[] }

/**
 * A tmux pane, and the agent found running inside it.
 *
 * `agentCwds` is the join key the UI matches a waiting session against — the
 * directories the agent processes inside this pane are in, which is what their
 * hook events report. Deliberately not `path`: that is the shell's directory,
 * and on a real machine several panes share it while the agent in one of them
 * sits in a worktree. A list because panes nest agents, and taking only the
 * outermost named the wrong directory. Empty where none was found, or off
 * Linux, where /proc is not there to ask.
 */
export interface AgentPane {
  session: string;
  sessionId: string;
  windowId: string;
  windowIndex: string;
  windowName: string;
  paneId: string;
  path: string;
  agentCwds: string[];
  /**
   * A tmux popup — a session that is only ever shown INSIDE another one.
   *
   * Read off the client's TERM (see `nestedSessions` on the server), which is
   * knowable only while the popup is open, so the route remembers every session
   * it has ever seen marked. The phone drops these from its strip: a scratchpad
   * is what you open over your work and dismiss, not a place to go.
   */
  popup?: boolean;
  /**
   * Somebody has this session on a screen.
   *
   * Here, in the contract, and that placement is the whole point. It used to be
   * declared inline in `listPanes`'s return type, where only the server could
   * see it — so renaming it typechecked green on the server AND on the desk
   * (which never reads it) while the phone's `pane.attached === false` filter
   * quietly became `undefined === false` and stopped firing, putting every
   * detached session on the machine back into the tab strip. tabs.ts records
   * that as a bug already fixed once.
   *
   * Optional because absent is a THIRD answer the phone acts on: a server too
   * old to say, whose panes it keeps rather than hides. That is why the test is
   * `=== false` and not `!attached`.
   */
  attached?: boolean;
  /** The agent session this pane last reported, from the `tmux_pane` its hooks
   *  carry. An exact answer where `agentCwds` can only offer a directory two
   *  agents may share — null when nothing ever reported one, which is every
   *  agent not started under a hook-wired CLI. */
  agentSession: string | null;
  /** What the agent in this pane is doing; absent when there is none. The same
   *  answer the tab strip draws, so the window switcher can sort every window
   *  on the machine by it, not only the ones in the attached session. */
  status?: import("./windowStatus.ts").WindowStatus;
  /** The project the pane's directory belongs to — the main checkout's root,
   *  so every worktree of a repository answers the same (see TmuxWindow.repo).
   *  Null in no repository; absent while the server is still finding out. */
  repo?: string | null;
  /** The group its window was put in by hand — tmux's `@agx-group` option,
   *  the same answer `TmuxWindow.group` gives the desk. Absent means "by its
   *  project". Read-only here: nothing on the phone writes it. */
  group?: string;
  /** Its window is pinned first in its group (`@agx-pin`) — where the
   *  orchestrator's window sits. Absent when not. */
  pinned?: boolean;
  /**
   * This pane is on the tmux server agentglass itself works on.
   *
   * A machine has several. `listPanes` walks the socket directory and answers
   * for every server somebody is attached to, so a tmux the test suite left
   * running — or another agent's — arrives beside the one you work in, and on
   * the wire the two are indistinguishable: the socket is a filesystem path
   * and the panes route strips it on purpose. Measured on a rig with two
   * servers, one real and one a test's: both sessions came back `attached:
   * true`, and both panes were `%0`, because pane ids are per SERVER.
   *
   * Names are no help either. Three servers on this machine each held a
   * session called `agentglass-understudy`.
   *
   * So the server says which is its own, and says only that — a boolean
   * carries the distinction without carrying the path. The phone drops the
   * rest; the desk ignores it, since its terminal panel is on that server by
   * construction.
   *
   * Optional because absent is a THIRD answer, the same way `attached` is: a
   * server too old to say, whose panes the phone keeps rather than hides. It
   * is also absent-meaning-unknown when this app has never attached anything
   * and has no server of its own to compare against. Hence `=== false`.
   */
  own?: boolean;
}

/**
 * What GET /terminal/panes answers — the desk's pane picker and the phone's
 * whole tab strip.
 *
 * Written down because two of the three ends had their own idea of it: the desk
 * declared the body inline and left `canAttach` out, the phone typed it as
 * `{ panes?: unknown }` and cast. Neither could be wrong about a field it did
 * not name, which is another way of saying neither could notice one changing.
 */
export interface PanesResponse {
  ok: boolean;
  /** Why there is nothing to point at, when the answer is not ok. The live
   *  route always answers ok; this is the demo build's sentence. */
  reason?: string;
  panes: AgentPane[];
  /**
   * This server understands `?pane=` on the terminal socket.
   *
   * A build without it ignores the parameter and opens a plain shell, so a
   * phone tapping a tab gets an empty prompt where the running session should
   * be, with nothing anywhere to say why. Optional, and checked as
   * `canAttach !== true` rather than `=== false`, because the build that cannot
   * do it is exactly the build that does not send the flag.
   */
  canAttach?: boolean;
}

// ---------------------------------------------------------------------------
// local tasks (Taskwarrior-backed)
// ---------------------------------------------------------------------------

/** Whether this machine can read a local task list, and if not, why not. The
 *  two failures are different and the panel says different things about them:
 *  a missing binary is a thing to install, an unconfigured one is a question
 *  only the user can answer. */
export interface TaskCapability {
  available: boolean;
  configured: boolean;
  version?: string;
  reason?: string;
}

/**
 * One task as this app models it.
 *
 * Taskwarrior's `id` is deliberately absent: it is a display number, reassigned
 * whenever the store is garbage-collected, so anything holding one across a
 * refresh acts on whatever task inherited it. `uuid` is the only reference.
 *
 * Notes and URLs are one field in Taskwarrior (annotations) and two here,
 * because one is prose to read and the other is a link to follow.
 */
export interface LocalTask {
  uuid: string;
  description: string;
  status: "pending" | "completed" | "deleted";
  project: string | null;
  priority: "H" | "M" | "L" | null;
  tags: string[];
  /** Local calendar dates, "YYYY-MM-DD" — converted from Taskwarrior's UTC. */
  due: string | null;
  created: string | null;
  completed: string | null;
  urgency: number;
  notes: string[];
  urls: string[];
}

export interface TasksListResponse {
  ok: boolean;
  tasks: LocalTask[];
  capability: TaskCapability;
  error?: string;
  /** The soonest live reminder per task uuid, so a list of rows can show its
   *  own without a request per row. */
  byTask?: Record<string, Reminder>;
  /** What the store looked like when this was read. Handed back with a write as
   *  its precondition: if the store has moved since, the row on screen is not
   *  the row being acted on. */
  fingerprint?: string;
}

export interface TaskWriteResponse {
  ok: boolean;
  error?: string;
  /** The store moved underneath — the caller re-renders from `tasks` rather
   *  than retrying, because a retry against a moved store is the clobber. */
  conflict?: boolean;
  tasks?: LocalTask[];
  fingerprint?: string;
}

/**
 * When to tell somebody about something.
 *
 * agentglass's own, not Taskwarrior's — which is what lets a reminder fire on a
 * machine where the task list cannot be read at all. `taskUuid` is nullable and
 * first-class: a reminder with nothing behind it is a legitimate thing to want.
 *
 * `civil` + `zone` are what the human asked for; `due` is those two resolved.
 * Keeping the pair rather than only the instant is what makes "Monday 9:00"
 * still mean nine o'clock after the clocks change.
 */
export interface Reminder {
  id: string;
  taskUuid: string | null;
  title: string;
  root: string | null;
  /** "2026-08-05T09:00" — local wall clock, as typed. */
  civil: string;
  /** IANA zone the civil time was written in. */
  zone: string;
  due: number;
  created: number;
  /** The ledger. Written inside the claim, before any delivery is attempted. */
  firedAt: number | null;
  ackedAt: number | null;
  cancelledAt: number | null;
  snoozeOf: string | null;
}

export interface RemindersResponse {
  ok: boolean;
  reminders: Reminder[];
  /** Keyed by task uuid — the soonest live reminder for each, so a list of rows
   *  can show its own without a query per row. */
  byTask?: Record<string, Reminder>;
}

// ---------------------------------------------------------------------------
// recipes — commands you saved, as opposed to commands we found
// ---------------------------------------------------------------------------

/**
 * A hole in a recipe, and what may fill it.
 *
 * Typed rather than free text wherever the app already knows the answer: a
 * `worktree` is chosen from the ones this repo has, so it cannot be misspelled
 * and cannot be anything else. That is not only convenience — see renderSteps
 * for why a typed value is also the safe one.
 */
export interface RecipeParam {
  /** What `{{this}}` is called in the steps. */
  key: string;
  label: string;
  /** `flag` is a yes/no — the `--rebuild-fe` of any script. */
  type: "text" | "choice" | "flag" | "repo" | "worktree" | "branch";
  /** For `choice`, the closed list. Ignored otherwise. */
  options?: string[];
  value?: string;
}

/**
 * A command with a name, saved by the person who wrote it.
 *
 * The other half of the terminal's command list: `ProjectCommand` is what we
 * DISCOVER by walking a repo's Makefiles and package.json, and it can only ever
 * be a single line with no arguments. This is what somebody keeps — several
 * steps, parameters, and a decision about where it runs.
 */
export interface Recipe {
  id: string;
  name: string;
  desc: string;
  /** In order. A step that fails stops the rest. */
  steps: string[];
  /** `repo` narrows it to one checkout and its worktrees. */
  scope: "global" | "repo";
  /** The repository root, when scoped to one. */
  repo?: string;
  params?: RecipeParam[];
  /** Long ones belong in tmux, so closing the app cannot take them with it. */
  tmux?: boolean;
  /** Ask before running, every time. Set by the author, and forced on by the
   *  server for anything that reads as destructive. */
  confirm?: boolean;
  /** Run in the docked console each time the app starts, without being asked.
   *  Mutually exclusive with parameters, a confirm, and anything destructive —
   *  there is nobody at boot to ask. */
  boot?: boolean;
  addedAt: number;
  /** When a step starts `claude`, the permission mode it is started in.
   *  Absent follows the global setting. */
  permissionMode?: LaunchMode;
}

export interface RecipesResponse { recipes: Recipe[] }

/**
 * One entry in the "Review with Claude" menu: a title, the prompt behind it,
 * and optionally the skill it runs instead.
 *
 * Kept as data because a review is not one job — reviewing a colleague's change
 * for the first time, going back over one you have already reviewed, replying
 * to comments on your own — and because the wording is the whole product here.
 * The defaults live in the server's catalogue; anything the user edits is
 * stored by the same id and wins over the default, so a built-in can be
 * reworded without becoming a copy that never gets the next improvement.
 */
export interface ReviewRecipe {
  /** Stable. A built-in keeps its id when edited, which is how an edit stays
   *  an edit rather than a duplicate. */
  id: string;
  /** What the menu shows. */
  title: string;
  /** The prompt, with `{number}`, `{repo}`, `{head}`, `{branch}`, `{title}`,
   *  `{author}`, `{url}`, `{since}` and `{card}` filled in when it is used. */
  body: string;
  /**
   * A skill to run instead of — or before — the prose, written the way you
   * would type it: `/pr-resolve-reviews {number} interactive`. Placeholders
   * work here too. When set, this is the first line of what Claude receives and
   * `body` follows it, so a skill can still carry a sentence of context.
   */
  skill?: string;
  /** Which heading it sits under in the menu. */
  group: ReviewRecipeGroup;
  /** The situation it is FOR. Only ever decides what goes first — every recipe
   *  is always in the menu, because GitHub's fields describe what somebody
   *  remembered to set. */
  when: ReviewRecipeWhen;
  /** It came from the catalogue rather than from this user. */
  builtIn?: boolean;
  /** A built-in the user deleted. Kept as a tombstone, or the catalogue would
   *  hand it straight back on the next start. */
  hidden?: boolean;
  /** A built-in whose saved wording differs from the one that ships. */
  edited?: boolean;
  /** Sort order inside a group, ascending. Absent means "where the catalogue
   *  put it". */
  rank?: number;
  /** Conflict prompts only: the checkout this one is FOR. Absent means every
   *  project; set, it wins over the global one inside that project. */
  repo?: string;
  /** Conflict prompts only: which model the tab opens on. `auto` (or absent)
   *  lets the conflict decide — see shared/conflictModel.ts. */
  model?: ConflictModel;
  effort?: ConflictEffort;
  /** The permission mode the terminal this prompt opens starts in. Absent
   *  follows the global setting (Settings ▸ Terminal ▸ Launch permissions). */
  permissionMode?: LaunchMode;
}

/** `auto` is a setting, not a model: it means "let the conflict decide". */
export const CONFLICT_MODELS = ["auto", "haiku", "sonnet", "opus"] as const;
export const CONFLICT_EFFORTS = ["auto", "low", "medium", "high"] as const;
export type ConflictModel = (typeof CONFLICT_MODELS)[number];
export type ConflictEffort = (typeof CONFLICT_EFFORTS)[number];

/**
 * `telling` is the odd one and deliberately in the same catalogue: it is not a
 * prompt for reading a pull request but for saying it is ready, and it is there
 * because the thing that matters about both is identical — the wording is
 * PERSONAL, it must be editable, and it must not live in this repository. The
 * "Review with Claude" menu lists its three groups by name, so this one does
 * not appear in it; Settings lists them all, which is where it is edited.
 */
export type ReviewRecipeGroup = "reviewing" | "focused" | "mine" | "telling" | "conflicts";

/**
 * Which day a recipe is written for:
 *   any           — always sensible, never the top suggestion on its own
 *   asked         — your review has been requested
 *   reviewed      — you have reviewed it before and it has moved since
 *   card          — it carries a tracker id
 *   mine          — you opened it
 *   mine-changes  — you opened it and the review asked for changes
 */
export type ReviewRecipeWhen = "any" | "asked" | "reviewed" | "card" | "mine" | "mine-changes";

/** What a prompt's placeholders are filled in from. */
export interface ReviewRecipeContext {
  number: number;
  repo: string;
  head: string;
  branch: string;
  title: string;
  author: string;
  url: string;
  /** The commit your last review was written against, when you have one. */
  since?: string | null;
  /** The tracker id in the branch or title, when there is one. */
  card?: string | null;
  /** That card's address, when the tracker is one we can link to. `{card}` is
   *  the name people say; this is the thing you click, and a message asking for
   *  a review carries both. */
  cardUrl?: string | null;
  /** Who the message is for, by name — the person on the card, not a login.
   *  Empty when nobody is on it, which is a message addressed to a channel
   *  rather than to somebody. */
  who?: string | null;
  /** Anything typed into the box beside the button, verbatim: what to look at
   *  first, why it is urgent, a caveat. Empty most of the time. */
  note?: string | null;
  /** Conflict prompts: what the branch is being merged into. */
  base?: string | null;
  /** Conflict prompts: the conflicted files, one per line. */
  files?: string | null;
  /** Conflict prompts: the worktree the conflict is in. */
  worktree?: string | null;
}

export interface ReviewRecipesResponse {
  ok: boolean;
  recipes?: ReviewRecipe[];
  /** The built-ins the person hid, as they ship: what "N hidden" lists. */
  hidden?: ReviewRecipe[];
  error?: string;
}

/** What waits on the person: a review somebody asked for, a review that asked
 *  for changes, a person writing on their own pull request, a mention. `bot` is
 *  the fifth and it is never a row on that view — see `yourTurn`. */
export type InboxTurnKind = "review" | "changes" | "person" | "mention" | "bot";

export interface InboxTurn {
  kind: InboxTurnKind;
  /** Who wrote it (or, for a review request, who opened the pull request). */
  by?: string;
  /** The first words of what they wrote, on one line. */
  snippet?: string;
}

/**
 * One row of GitHub's notification inbox.
 *
 * Read through `gh api /notifications` — see server/src/ghinbox.ts. The id is
 * the THREAD's, which is what every write takes and is not the pull request's
 * number; `number` is the pull request or issue this is about, absent for a
 * subject that has none (a release, a check suite).
 */
export interface InboxItem {
  id: string;
  unread: boolean;
  /** GitHub's own word: mention, review_requested, author, subscribed… */
  reason: string;
  /** PullRequest, Issue, Release, Discussion, CheckSuite. */
  type: string;
  repo: string;
  title: string;
  at: number;
  number?: number;
  /** Why this row waits on the person, when it does. Only ever set by the
   *  server, from what GitHub said about the thread; absent means "not one of
   *  the things the Your turn view is for". */
  turn?: InboxTurn;
  /** What plugins that declared `inboxAnnotations` say about this row. Only
   *  ever added by the server, never stored with the notification, and never a
   *  reason for a row to be missing. */
  annotations?: InboxAnnotation[];
}

/**
 * A plugin as the reviewer sees it. Mirrors server/src/plugins.ts'
 * `PublicPlugin` — the running/pid pair is live process state, never
 * persisted, so a restart with nothing running is the honest default rather
 * than a stale "on".
 */
/** Where a plugin came from — mirrors `InstallSource` in
 *  server/src/plugin-sources.ts. A marketplace install carries both the
 *  catalogue it was found in and the plugin entry inside it. */
export type InstallSource =
  | { kind: "local-path"; path: string }
  | { kind: "git"; url: string; ref: string | null }
  | {
      kind: "marketplace";
      marketplace: { url: string; ref: string | null; resolvedCommit: string | null };
      plugin: { url: string; ref: string | null; sha256?: string };
    };

/** What an update did, in the words the window and the terminal both print. */
export interface PluginUpdateReport {
  /** False when there was nothing newer to install; the plugin is untouched. */
  changed: boolean;
  /** The ref installed before and the one installed now (or still), null for a default branch. */
  from: string | null;
  to: string | null;
  /** The tree was held to a content hash the source named. */
  sha256Verified: boolean;
  /** The plugin cannot run until somebody approves what it now declares. */
  needsApproval: boolean;
  message: string;
}

export interface PublicPlugin {
  name: string;
  publisher: string;
  description: string;
  entrypoint: string;
  scope: DeviceScope;
  source: InstallSource;
  installDir: string;
  manifestHash: string;
  /** Hash of everything under `installDir` except `.git`. */
  contentHash: string;
  /** Folds the declared capability set and `contentHash` together — what
   *  `enablePlugin` actually gates on. See `consentFingerprint`. */
  fingerprint: string;
  /** The commit a git/marketplace source resolved to, or `null` for a
   *  local-path install. */
  resolvedCommit: string | null;
  /** The hash reviewed when a human last enabled this, or `null` if it has
   *  never been reviewed. Differs from `manifestHash` exactly when the
   *  install on disk asks for something the last approval did not cover. */
  approvedHash: string | null;
  approvedFingerprint: string | null;
  enabled: boolean;
  installedAt: number;
  /** Has a human ever approved a version of this plugin, whether or not that
   *  approval still holds. Distinguishes "never reviewed" from "an update
   *  asked for something different since it was approved". */
  hadApproval: boolean;
  /** Where it draws — see shared/pluginUi.ts. Empty for a plugin that only
   *  runs in the background. */
  contributes: import("./pluginUi.ts").Contributes;
  settings?: Record<string, unknown>;
  icon?: string;
  color?: string;
  /** What it asks to be given inside a box — see shared/pluginSandbox.ts.
   *  Enforced when this host can build a bwrap box; see `boxPlan` for what a
   *  start does when it cannot. */
  sandbox?: import("./pluginSandbox.ts").PluginSandbox;
  running: boolean;
  pid: number | null;
  /** Whether the running process is actually inside a bwrap box, and why not
   *  when it isn't — see `BoxState` in server/src/plugins.ts. Absent when the
   *  plugin is not running: a stopped plugin has no box to report on.
   *  `refused` on the boxed variant: a grant or program that resolved but was
   *  still turned away (a symlink, a live socket dir) — boxed either way, but
   *  worth a red line rather than silence. */
  boxState?:
    | { kind: "boxed"; refused?: { path: string; why: string }[] }
    | { kind: "unboxed"; reason: "no-block" | "missing" | "userns-blocked" | "failed"; detail?: string };
  /** Whether THIS HOST can build a box at all, present only when `sandbox` is
   *  declared — see `PublicSandboxProbe` in server/src/plugins.ts. Checked
   *  before a start is ever attempted, so the approval screen can say a box
   *  cannot be built before the person switches the plugin on. */
  sandboxProbe?: { ok: true; landlock: boolean; abstractScope: boolean; seccomp?: boolean; seccompDetail?: string } | { ok: false; reason: "missing" | "userns-blocked" | "failed"; detail: string };
  /** What a start does on this host — see `boxPlan` in shared/pluginBoxPlan.ts.
   *  Present only when `sandbox` is declared. The probe alone cannot draw the
   *  screen: it says "missing" on every non-Linux host, where the plugin
   *  starts unboxed all the same. */
  boxPlan?: import("./pluginBoxPlan.ts").BoxPlan;
  /** This plugin's own consent to run unboxed on a host that cannot build its
   *  box (`POST /plugins/allow-unboxed`). Absent or false: not given. */
  allowUnboxed?: boolean;
  /** The first line bwrap wrote to stderr the last time this plugin's box
   *  died in its opening instant. Set only while nothing is running. */
  lastBoxFailure?: string;
  /** How the last run ended when it ended within ~10 s of starting: exit code
   *  or signal, the last lines it wrote to stderr (redacted, at most 2 KB) and
   *  how long it lived. Kept in memory until the next start; a plugin that ran
   *  longer has none. Set only while nothing is running. */
  lastExit?: { code: number | null; signal: string | null; stderrTail: string; afterMs: number };
  /** The other plugins whose key this one can read — see `PublicPlugin` in
   *  server/src/plugins.ts. Present only while it runs outside its box. */
  canReadKeysOf?: string[];
}

export interface PluginsStatus {
  master: boolean;
  /** `AGENTGLASS_PLUGINS_UNBOXED=1` is set: every plugin may run unboxed. */
  envAllowsUnboxed?: boolean;
  plugins: PublicPlugin[];
}

/** One entry in somebody else's catalogue. Mirrors `CataloguePlugin` in
 *  server/src/plugin-catalogue.ts. */
export interface CataloguePlugin {
  id: string;
  source: { kind: "git"; url: string; ref: string | null };
  sha256?: string;
  description: string;
  categories: string[];
  title?: string;
  publisher?: string;
  draws?: string[];
  added?: string;
  minApp?: string;
  preview?: string;
  /** What the plugin may do once it runs, as its manifest says: the shelf's filter, not a grant. */
  scope?: DeviceScope;
  /** The licence identifier its author wrote. */
  license?: string;
}

/** A fetched catalogue document. Mirrors `Catalogue` in
 *  server/src/plugin-catalogue.ts — fetched fresh every browse, never cached
 *  as something to trust between reads. */
export interface Catalogue {
  name: string;
  owner: string;
  plugins: CataloguePlugin[];
  /** What the document listed, which is more than `plugins` when it listed
   *  more than the server's cap. */
  total: number;
  /** Entries listed but not returned: refused as invalid, or past the cap. */
  skipped: number;
}

/** What the server's own error log says, folded into what is worth a look. */
export interface LogDigest {
  since: number;
  total: number;
  /** `sig` is the grouping key with placeholders; `example` is the latest real
   *  line of the group, emoji stripped, and is what gets shown. */
  groups: { sig: string; example: string; level: "error" | "warn"; count: number; first: number; last: number }[];
  crashLoops: { sig: string; example: string; count: number; at: number }[];
  spikes: { sig: string; example: string; recent: number; perHourBefore: number }[];
  /** Nothing worth a look; the badge is drawn only when this is false. */
  quiet: boolean;
}

/** One file operation, as POST /fs/op takes it (server/src/fsroute.ts). */
export interface FsBody {
  op: "mkdir" | "newfile" | "folder-with" | "rename" | "trash" | "restore" | "empty-trash" | "delete" | "copy" | "move" | "duplicate" | "compress" | "chmod" | "undo" | "redo";
  path?: string; paths?: string[]; parent?: string; dest?: string; name?: string; ids?: string[];
  confirm?: number; conflict?: "fail" | "keep-both"; format?: "zip" | "7z" | "tar.gz" | "tar"; password?: string; mode?: number;
}
export interface FsJob { id: string; kind: string; label: string; state: "running" | "done" | "error" | "cancelled"; total: number | null; done: number; items: number; error?: string; output?: string; started: number; ended?: number }
/** What every operation answers: ok, or the sentence that says why not, plus what Ctrl+Z would undo now. */
export interface FsAnswer {
  ok: boolean; error?: string; path?: string; created?: string[]; job?: FsJob;
  undo?: { available: boolean; label: string | null };
  redo?: { available: boolean; label: string | null };
}
/** One application Open With offers: the id is all the server takes back. */
export interface OpenWithApp { id: string; name: string; comment: string; icon: string }
export interface OpenWithList { ok: boolean; error?: string; mimes?: string[]; defaultId?: string | null; recommended?: OpenWithApp[]; other?: OpenWithApp[]; empty?: string }
/** One of the person's own finder actions, as the server lists it (server/src/finderactions.ts holds the rules). */
export interface FinderAction {
  schema_version: 1; id: string; name: string; description: string; icon: string; enabled: boolean; menu: "submenu" | "top";
  when: { kinds: ("file" | "folder")[]; extensions: string[]; mime_types: string[]; min_items: number; max_items: number | null };
  run: { runtime: "python" | "bash" | "command"; entrypoint: string; program: string; args: string[]; mode: "whole-selection" | "per-item"; on_error: "continue" | "stop"; working_directory: "parent" | "home" | "action"; confirm: boolean };
  unavailable?: string; script?: string;
}
export interface FinderActionList { ok: boolean; error?: string; actions: FinderAction[]; problems: { id: string; error: string }[] }
export interface FsTrashRow { id: string; name: string; from: string; deleted: string; kind: "dir" | "file" | "link"; bytes: number | null }
export interface FsProps { path: string; name: string; kind: "dir" | "file" | "link"; bytes: number | null; mtime: number; mode: number; owner: string; group: string; link: string | null; hidden: boolean; mine: boolean }

/* ── Flight plan: who flies ── */

/** Who flies a project's plans: the person (manual), the person with the coordinator doing the work (copilot), or the coordinator saying Go itself (autopilot). */
export type Pilot = "manual" | "copilot" | "autopilot";
export const PILOTS: readonly Pilot[] = ["manual", "copilot", "autopilot"];

/**
 * Why a plan needs the person before it flies. null = nothing stops the
 * coordinator. One word per rule, so the view and the refusal sentence key on the same thing.
 */
export type StopReason =
  | "ask-finding"      // a finding the orchestrator cannot decide: a product call
  | "open-blocker"     // Preflight still has a blocker after the allowed second looks
  | "large"            // an L plan, while askOnLarge is on
  | "sensitive"        // touches auth, migrations, secrets, payments, CI or a dependency, while askOnSensitive is on
  | "budget"           // the day's or the week's Flight plan spend reached its cap
  | "builder-blocked"  // a launched builder was denied a tool twice or reported "blocked"
  | "sensitive-diff"   // the builder's real diff touches what "sensitive" lists: stops at Integrate
  | "required-step"   // a step the saved flow marks required has no passing result: stops at Integrate
  | "rounds-used";     // a step failed as many times as its fail edge allows: stops at Integrate

/**
 * What the plans list says about a launched plan's builder tab: "live" has a
 * live pane, "gone" is a tab tmux no longer has, "none" never had one on
 * record, "unknown" is tmux not answering (the view then claims nothing).
 */
export type BuilderState = "live" | "gone" | "none" | "unknown";

/** A project's Flight plan flying state, as the view and the coordinator read it. */
export interface PilotState {
  pilot: Pilot;
  /** Held: no new Go by the coordinator, launches frozen. Only the person clears it. */
  held: boolean;
  /** Autopilot dropped to co-pilot because a cap was reached, until this time (ms). */
  budgetUntil: number | null;
}
