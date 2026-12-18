import type { HerdrPane, PlanSummary } from "../shared/protocol.ts";
import { checkedSqlitePath, statSync } from "./company-fs.ts";
import { panePathsAllowed } from "./local-only.ts";
import { readOpencodeActivities, opencodeSessionId, type OpencodeActivity } from "./opencode.ts";
import { planSummary } from "./session-plan.ts";

const POLL_MS = 2000;
const RECHECK_MS = 30_000;
const EMPTY: OpencodeActivity = { running: 0, tasks: [], steps: null };

/** The same reported session id that binds the native conversation, after the local path checks. */
function sessionOf(pane: HerdrPane): string | null {
  return (pane.agent ?? pane.agent_session?.agent) === "opencode" && panePathsAllowed(pane) ? opencodeSessionId(pane) : null;
}

/** A WAL writer need not touch the main database until checkpointing. Check both, and the
 * rollback journal for stores using it. A changed file is read again on the next poll. */
function storeSignature(path: string): string | null {
  try {
    checkedSqlitePath(path);
    const main = statSync(path);
    if (!main.isFile()) return null;
    const signature = (stat: typeof main) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const parts = [signature(main)];
    for (const suffix of ["-wal", "-journal"]) {
      try { parts.push(signature(statSync(path + suffix))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; parts.push("-"); }
    }
    return parts.join("/");
  } catch { return null; }
}

/** One cache for all OpenCode panes, one database open at most per poll. Snapshot refreshes
 * only change the pane bindings; a detail request uses the same cache and budget as the badges. */
export class OpencodeActivityStatus {
  private panes = new Map<string, string>();
  private activities = new Map<string, OpencodeActivity>();
  private path: string | null = null;
  private signature: string | null = null;
  private lastPoll = -Infinity;
  private lastRead = -Infinity;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: { path: () => string | null; onChange: (paneId: string) => void; now?: () => number }) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.poll(), POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** A detail endpoint checks a current pane report before exposing even cached session data. */
  activityOf(pane: HerdrPane | undefined): OpencodeActivity {
    if (pane === undefined || this.path !== this.deps.path()) return EMPTY;
    const session = sessionOf(pane);
    return session !== null && this.panes.get(pane.pane_id) === session ? this.activities.get(session) ?? EMPTY : EMPTY;
  }

  countOf(paneId: string): number { return this.cached(paneId).running; }
  summaryOf(paneId: string): PlanSummary | null { return planSummary(this.cached(paneId).steps); }
  tracks(paneId: string): boolean { return this.panes.has(paneId); }

  private cached(paneId: string): OpencodeActivity {
    const session = this.panes.get(paneId);
    return session === undefined ? EMPTY : this.activities.get(session) ?? EMPTY;
  }

  refresh(panes: readonly HerdrPane[]): void {
    const previous = this.panes;
    this.panes = new Map();
    for (const pane of panes) {
      const session = sessionOf(pane);
      if (session !== null) this.panes.set(pane.pane_id, session);
    }
    for (const [paneId, session] of previous) if (this.panes.get(paneId) !== session) this.deps.onChange(paneId);
    const sessions = new Set(this.panes.values());
    for (const session of this.activities.keys()) if (!sessions.has(session)) {
      this.activities.delete(session);
      this.signature = null;
    }
    // The first snapshot can already carry the counts. Frequent snapshots cannot cause extra opens.
    this.poll();
  }

  forget(paneId: string): void {
    const session = this.panes.get(paneId);
    this.panes.delete(paneId);
    if (session !== undefined && ![...this.panes.values()].includes(session)) {
      this.activities.delete(session);
      this.signature = null;
    }
  }

  private replace(next: Map<string, OpencodeActivity>): void {
    const before = this.activities;
    this.activities = next;
    for (const [paneId, session] of this.panes) {
      const old = before.get(session) ?? EMPTY;
      const current = this.cached(paneId);
      if (old.running !== current.running || JSON.stringify(planSummary(old.steps)) !== JSON.stringify(planSummary(current.steps))) this.deps.onChange(paneId);
    }
  }

  poll(): void {
    if (this.panes.size === 0) return;
    const now = this.deps.now?.() ?? Date.now();
    if (now - this.lastPoll < POLL_MS) return;
    this.lastPoll = now;
    const path = this.deps.path();
    if (path !== this.path) {
      this.path = path;
      this.signature = null;
      this.replace(new Map());
    }
    const sig = path === null ? null : storeSignature(path);
    if (sig === null || path === null) {
      this.signature = null;
      this.replace(new Map());
      return;
    }
    const sessions = [...new Set(this.panes.values())].sort();
    const key = `${sig}\0${sessions.join("\0")}`;
    if (key === this.signature && now - this.lastRead < RECHECK_MS) return;
    const next = readOpencodeActivities(path, sessions, now);
    if (next === null) return; // SQLite was busy; neither the cache nor the signature advances.
    this.signature = key;
    this.lastRead = now;
    this.replace(next);
  }
}
