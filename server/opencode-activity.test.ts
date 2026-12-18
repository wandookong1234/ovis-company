import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../shared/protocol.ts";
import { OpencodeActivityStatus } from "./opencode-activity.ts";
import { readOpencodeActivities } from "./opencode.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const roots: string[] = [];
const writers: Database[] = [];
afterEach(() => {
  for (const db of writers.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function store(journal = "WAL") {
  const root = mkdtempSync(join(tmpdir(), "twbg-opencode-"));
  roots.push(root);
  const path = join(root, "opencode.db");
  const db = new Database(path);
  writers.push(db);
  db.exec(`PRAGMA journal_mode = ${journal}`);
  // Activity columns of the 1.19.6 schema (session.parent_id and todo's position primary key).
  db.exec(`CREATE TABLE session (id text PRIMARY KEY, parent_id text, title text, time_created integer, time_updated integer);
    CREATE INDEX session_parent_idx ON session(parent_id);
    CREATE TABLE message (id text PRIMARY KEY, session_id text, time_created integer, time_updated integer, data text);
    CREATE INDEX message_session_time_created_id_idx ON message(session_id, time_created, id);
    CREATE TABLE part (id text PRIMARY KEY, message_id text, session_id text, time_created integer, time_updated integer, data text);
    CREATE INDEX part_session_idx ON part(session_id);
    CREATE TABLE todo (session_id text, content text, status text, priority text, position integer, time_created integer, time_updated integer, PRIMARY KEY(session_id, position));`);
  const session = (id: string, parent: string | null, title = id) => db.query("INSERT INTO session VALUES (?, ?, ?, ?, ?)").run(id, parent, title, T0, T0);
  let serial = 0;
  const message = (child: string, data: object) => {
    const at = T0 + ++serial;
    db.query("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(`msg_${serial}`, child, at, at, JSON.stringify(data));
  };
  const call = (child: string, status: string, background = false) => {
    const at = T0 + ++serial;
    const state = { status, metadata: { sessionId: child, background }, time: { start: T0, end: status === "running" ? undefined : at }, output: "PRIVATE_TOOL_OUTPUT" };
    db.query("INSERT INTO part VALUES (?, 'msg_parent', 'ses_parent', ?, ?, ?)").run(`prt_${serial}`, at, at, JSON.stringify({ type: "tool", tool: "task", state }));
  };
  const todo = (id: string, content: string, status: string, position: number) => db.query("INSERT INTO todo VALUES (?, ?, ?, 'medium', ?, ?, ?)").run(id, content, status, position, T0, T0);
  session("ses_parent", null);
  return { root, path, db, session, message, call, todo };
}

const pane = (root: string, session = "ses_parent", source = "herdr:opencode"): HerdrPane => ({
  pane_id: "pane", terminal_id: "term", tab_id: "tab", workspace_id: "ws", revision: 1, focused: true,
  cwd: root, agent: "opencode", agent_status: "working", agent_session: { agent: "opencode", source, kind: "id", value: session },
});

describe("OpenCode local activity", () => {
  it("counts only direct children, follows completed Task calls and exposes no message or tool bodies", () => {
    const s = store();
    s.session("ses_running", "ses_parent", "Inspect source");
    s.call("ses_running", "running");
    s.message("ses_running", { role: "assistant", finish: "tool-calls", time: { completed: T0 + 10 }, private: "PRIVATE_MESSAGE" });
    s.session("ses_done", "ses_parent", "Run checks");
    s.call("ses_done", "completed");
    s.session("ses_nested", "ses_running");
    s.message("ses_nested", { role: "user" });
    s.session("ses_other", null);
    s.session("ses_unrelated", "ses_other");
    s.message("ses_unrelated", { role: "user" });
    const read = () => readOpencodeActivities(s.path, ["ses_parent"], T0 + 100)!.get("ses_parent")!;
    expect(read().running).toBe(1);
    expect(read().tasks.map(({ title, status }) => [title, status])).toEqual([["Inspect source", "running"], ["Run checks", "completed"]]);
    expect(read().tasks[0]).toMatchObject({ started_at: new Date(T0).toISOString(), ended_at: null });
    expect(JSON.stringify(read())).not.toContain("PRIVATE_");
    s.call("ses_running", "completed");
    expect(read().running).toBe(0);
    expect(read().tasks.every((task) => task.status === "completed" && task.ended_at !== null)).toBe(true);
    s.message("ses_running", { role: "user" });
    expect(read().running).toBe(1); // a child resumed after the earlier synchronous call ended
  });

  it("keeps a promoted child running after its parent tool returned, until the child finishes or aborts", () => {
    const s = store();
    s.session("ses_async", "ses_parent");
    s.call("ses_async", "completed", true);
    s.message("ses_async", { role: "user" });
    s.message("ses_async", { role: "assistant", finish: "tool-calls", time: { completed: T0 + 10 } });
    const read = () => readOpencodeActivities(s.path, ["ses_parent"], T0 + 100)!.get("ses_parent")!;
    expect(read().running).toBe(1);
    s.message("ses_async", { role: "assistant", finish: "stop", time: { completed: T0 + 15 } });
    s.db.query("INSERT INTO part VALUES ('prt_childtool', (SELECT id FROM message WHERE session_id = 'ses_async' ORDER BY time_created DESC LIMIT 1), 'ses_async', ?, ?, ?)")
      .run(T0 + 15, T0 + 15, JSON.stringify({ type: "tool", tool: "bash", state: { status: "completed" } }));
    expect(read().running).toBe(1); // the prompt loop continues after a local tool, even with finish=stop
    s.message("ses_async", { role: "assistant", finish: "stop", time: { completed: T0 + 20 } });
    expect(read().tasks[0]).toMatchObject({ status: "completed", ended_at: new Date(T0 + 20).toISOString() });
    expect(read().running).toBe(0);
    s.message("ses_async", { role: "user" });
    expect(read().running).toBe(1);
    s.message("ses_async", { role: "assistant", error: { name: "MessageAbortedError", data: { message: "PRIVATE_ERROR" } } });
    expect(read().tasks[0]?.status).toBe("cancelled");
    expect(read().running).toBe(0);
    expect(JSON.stringify(read())).not.toContain("PRIVATE_ERROR");
  });

  it("maps parent todos in position order and drops unsupported statuses without mixing child todos", () => {
    const s = store();
    s.todo("ses_parent", "Finish review", "pending", 2);
    s.todo("ses_parent", "Inspect code", "completed", 0);
    s.todo("ses_parent", "Run tests", "in_progress", 1);
    s.todo("ses_parent", "Obsolete", "cancelled", 3);
    s.todo("ses_child", "Other todo", "pending", 0);
    const steps = readOpencodeActivities(s.path, ["ses_parent"])!.get("ses_parent")!.steps!;
    expect(steps.map(({ id, label, status }) => [id, label, status])).toEqual([
      ["0", "Inspect code", "completed"], ["1", "Run tests", "in_progress"], ["2", "Finish review", "pending"],
    ]);
    expect(steps[1]).toMatchObject({ blocked_by: [], started_at: null, ended_at: null });
    s.db.exec("DELETE FROM todo WHERE session_id = 'ses_parent'");
    expect(readOpencodeActivities(s.path, ["ses_parent"])!.get("ses_parent")!.steps).toBeNull();
  });

  it("hides absent tables or columns independently and refuses an unknown session", () => {
    const s = store();
    s.db.exec("DROP INDEX session_parent_idx; ALTER TABLE session DROP COLUMN parent_id");
    s.todo("ses_parent", "Still readable", "pending", 0);
    const first = readOpencodeActivities(s.path, ["ses_parent", "ses_missing"])!;
    expect(first.get("ses_parent")).toMatchObject({ running: 0, tasks: [], steps: [{ label: "Still readable" }] });
    expect(first.has("ses_missing")).toBe(false);
    s.db.exec("DROP TABLE todo");
    expect(readOpencodeActivities(s.path, ["ses_parent"])!.get("ses_parent")).toEqual({ running: 0, tasks: [], steps: null });
    s.db.exec("DROP TABLE session; DROP TABLE part; DROP TABLE message");
    expect(readOpencodeActivities(s.path, ["ses_parent"])!.size).toBe(0);
  });

  it("reads 2.x child message records and idle events without relying on the old message table", () => {
    const s = store();
    s.db.exec("ALTER TABLE session RENAME TO session_v2; DROP TABLE message; DROP TABLE part; CREATE TABLE session_message (id text, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
    s.db.query("INSERT INTO session_v2 VALUES ('ses_child', 'ses_parent', 'Child', ?, ?)").run(T0, T0);
    s.db.query("INSERT INTO session_message VALUES ('msg_1', 'ses_child', 'assistant', 1, ?, ?, ?)").run(T0, T0, JSON.stringify({ finish: "tool-calls", time: { completed: T0 + 10 } }));
    const read = () => readOpencodeActivities(s.path, ["ses_parent"], T0 + 100)!.get("ses_parent")!;
    expect(read().running).toBe(1);
    s.db.query("INSERT INTO session_message VALUES ('msg_2', 'ses_child', 'idle', 2, ?, ?, ?)").run(T0 + 20, T0 + 20, JSON.stringify({ outcome: "succeeded" }));
    expect(read().running).toBe(0);
    expect(read().tasks[0]?.status).toBe("completed");
  });

  it("updates a WAL-backed cache on the poll, clears a replaced session, and isolates a mismatched report", () => {
    const s = store();
    s.session("ses_child", "ses_parent");
    s.call("ses_child", "running");
    s.todo("ses_parent", "Review", "in_progress", 0);
    let now = T0 + 100;
    const changes: string[] = [];
    const tracker = new OpencodeActivityStatus({ path: () => s.path, now: () => now, onChange: (id) => changes.push(id) });
    const parent = pane(s.root);
    tracker.refresh([parent]);
    expect(tracker.countOf("pane")).toBe(1);
    expect(tracker.summaryOf("pane")).toEqual({ done: 0, total: 1, current: "Review" });
    expect(tracker.activityOf(pane(s.root, "ses_child")).tasks).toEqual([]);
    expect(tracker.activityOf(pane(s.root, "ses_parent", "other-source")).steps).toBeNull();
    s.call("ses_child", "completed");
    s.db.exec("UPDATE todo SET status = 'completed'");
    tracker.refresh([parent]);
    expect(tracker.countOf("pane")).toBe(1); // repeated snapshots cannot open the DB again
    now += 2000;
    tracker.poll();
    expect(tracker.countOf("pane")).toBe(0);
    expect(tracker.summaryOf("pane")).toEqual({ done: 1, total: 1, current: null });
    expect(changes).toEqual(["pane", "pane"]);
    tracker.refresh([pane(s.root, "ses_other")]);
    expect(tracker.summaryOf("pane")).toBeNull();
    expect(tracker.activityOf(parent).tasks).toEqual([]);
    tracker.refresh([]);
    expect(tracker.countOf("pane")).toBe(0);
  });

  it("keeps the last coherent answer under an exclusive SQLite lock and retries after release", () => {
    const s = store("DELETE");
    s.session("ses_child", "ses_parent");
    s.call("ses_child", "running");
    let now = T0 + 100;
    const tracker = new OpencodeActivityStatus({ path: () => s.path, now: () => now, onChange: () => {} });
    tracker.refresh([pane(s.root)]);
    expect(tracker.countOf("pane")).toBe(1);
    s.db.exec("BEGIN EXCLUSIVE");
    try {
      s.call("ses_child", "completed");
      expect(readOpencodeActivities(s.path, ["ses_parent"])).toBeNull();
      now += 2000;
      tracker.poll();
      expect(tracker.countOf("pane")).toBe(1);
    } finally { s.db.exec("COMMIT"); }
    now += 2000;
    tracker.poll();
    expect(tracker.countOf("pane")).toBe(0);
  });
});
