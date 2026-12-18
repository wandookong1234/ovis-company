import { expect, spyOn, test } from "bun:test";
import type { Server, ServerWebSocket, Socket, SocketOptions } from "bun";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as checkedFs from "./company-fs.ts";
import { CompanyAuth } from "./company-auth.ts";
import { createServer } from "./index.ts";
import type { AgentStatus, ClientMessage, ServerMessage } from "../shared/protocol.ts";

const host = "127.0.0.1:17317";
const origin = `http://${host}`;
const paneId = "fixture-pane";
const token = "fixture-login";
const openCodeInput = "  ┃\n  ┃  Ask anything…\n  ┃\n  ┃  Build · GLM Fixture local\n  ╹▀▀▀▀▀▀▀▀\n  tab agents  ctrl+p commands\n";
const openCodeSessionInput = openCodeInput.replace("tab agents", "/fixture/project  225 (0%)");

function request(path: string, method = "GET", headers?: HeadersInit, body?: unknown): Request {
  return new Request(origin + path, {
    method, headers: { host, origin, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function companyBridge(submitDelayMs = 0, extra: Partial<Parameters<typeof createServer>[0]> = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-company-regression-"));
  const previousMode = process.env["HERDR_WEB_LOCAL_ONLY"];
  const previousSocket = process.env["HERDR_SOCKET"];
  process.env["HERDR_WEB_LOCAL_ONLY"] = "1";
  process.env["HERDR_SOCKET"] = join(stateDir, "fixture.sock");
  type Listener = Parameters<typeof Bun.serve<unknown>>[0];
  let listener: Listener;
  let ws: ServerWebSocket<unknown>;
  let agent = "";
  let agentStatus: AgentStatus = "idle";
  let terminalId = "fixture-terminal";
  let agentSession: string | undefined;
  let paneUnavailable = false;
  /** every herdr call is answered with this error: a herdr restarting, or a pane it lost */
  let herdrError: string | null = null;
  /** pane.read alone is answered with this error */
  let readError: string | null = null;
  let screen = "";
  let cwd = stateDir;
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const closes: number[] = [];
  const messages: ServerMessage[] = [];
  /** the socket the next upgrade opens reports here: the first one's are `messages` */
  let sink = messages;
  let main: ServerWebSocket<unknown>;
  const input = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const beforeWrite = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  let blockConnect = false;

  const server = {
    port: 17317,
    requestIP: () => ({ address: "127.0.0.1", port: 55001 }),
    timeout() {},
    stop() {},
    upgrade(_request: Request, options: { data: unknown }) {
      const target = sink;
      const socket = {
        data: options.data,
        getBufferedAmount: () => 0,
        send(data: string) { target.push(JSON.parse(data) as ServerMessage); return 1; },
        close(code: number) { closes.push(code); listener.websocket!.close?.(socket, code, ""); },
      } as unknown as ServerWebSocket<unknown>;
      ws = socket;
      return true;
    },
  } as unknown as Server<unknown>;
  const serve = spyOn(Bun, "serve").mockImplementation((options) => { listener = options; return server; });
  const connect = spyOn(Bun, "connect").mockImplementation(async (options: SocketOptions<unknown>) => {
    if (blockConnect) {
      blockConnect = false;
      beforeWrite.resolve();
      await releaseWrite.promise;
    }
    const socket = {
      end() {},
      write(data: string) {
        const call = JSON.parse(data) as { id: string; method: string; params: Record<string, unknown> };
        calls.push(call);
        const pane = {
          pane_id: paneId, agent: agent || null, agent_status: agentStatus, cwd, foreground_cwd: cwd, terminal_id: terminalId,
          agent_session: agentSession ? { agent, kind: "id", source: "fixture", value: agentSession } : null,
        };
        const snapshot = { panes: [pane], workspaces: [], tabs: [], agents: [], layouts: [] };
        const values: Record<string, unknown> = {
          "session.snapshot": { snapshot },
          "events.subscribe": { type: "subscription_started" },
          "pane.get": { pane },
          "pane.read": { read: { text: screen } },
          "pane.process_info": { process_info: { foreground_processes: [] } },
          "ping": { version: "fixture", protocol: 1 },
        };
        const answer = herdrError ? { error: { code: herdrError } }
          : call.method === "pane.read" && readError ? { error: { code: readError } }
          : call.method === "pane.get" && paneUnavailable
            ? { error: { code: "pane_not_found" } } : { result: values[call.method] ?? {} };
        const send = () => options.socket.data?.(socket, Buffer.from(JSON.stringify({ id: call.id, ...answer }) + "\n"));
        if (call.method === "pane.send_text") {
          input.resolve();
          void reply.promise.then(send);
        } else {
          send();
        }
        return data.length;
      },
    } as unknown as Socket<unknown>;
    return socket;
  });
  const spawn = process.platform === "win32" ? spyOn(Bun, "spawnSync").mockImplementation((args) => {
    expect(args).toContain(join(import.meta.dir, "..", "scripts", "company-state-acl.ps1"));
    return { exitCode: 0 } as ReturnType<typeof Bun.spawnSync>;
  }) : undefined;
  // No real listener or herdr socket is opened.
  const instance = createServer({
    stateDir, hostname: "127.0.0.1", port: 0, companyLaunchToken: token,
    terminalAttach: false, sidecar: false, submitDelayMs, ...extra,
  });

  async function fetch(req: Request): Promise<Response> {
    if (!listener.fetch) throw new Error("Missing fixture fetch handler");
    const handler = listener.fetch as (req: Request, server: Server<unknown>) => Response | Promise<Response> | undefined;
    return (await handler(req, server)) ?? new Response(null, { status: 200 });
  }
  return {
    fetch, calls, closes, messages, input, reply, beforeWrite, releaseWrite,
    stallConnect() { blockConnect = true; },
    setTerminal(id: string) { terminalId = id; },
    setAgentSession(id?: string) { agentSession = id; },
    losePaneRead() { paneUnavailable = true; },
    /** herdr answers every call with `code` (null: herdr answers again) */
    failHerdr(code: string | null) { herdrError = code; },
    failRead(code: string | null) { readError = code; },
    setPane(kind: string, text: string, path = stateDir, status: AgentStatus = "idle") {
      agent = kind; screen = text; cwd = path; agentStatus = status;
    },
    async login() {
      const response = await fetch(request("/api/auth", "POST", {}, { token }));
      expect(response.status).toBe(200);
      const { session } = await response.json() as { session: string };
      return session;
    },
    async open(session: string) {
      await fetch(request("/ws", "GET", { "sec-websocket-protocol": `ovis-company, ${session}` }));
      main = ws;
      await listener.websocket!.open?.(ws);
    },
    /** a second signed-in tab: its own socket and the frames it hears */
    async openSecond(session: string) {
      const own: ServerMessage[] = [];
      sink = own;
      await fetch(request("/ws", "GET", { "sec-websocket-protocol": `ovis-company, ${session}` }));
      sink = messages;
      const socket = ws;
      await listener.websocket!.open?.(socket);
      return { messages: own, send: (message: ClientMessage) => listener.websocket!.message(socket, JSON.stringify(message)) };
    },
    send(message: ClientMessage) {
      return listener.websocket!.message(main, JSON.stringify(message));
    },
    stop() {
      reply.resolve();
      releaseWrite.resolve();
      instance.stop();
      serve.mockRestore();
      connect.mockRestore();
      spawn?.mockRestore();
      if (previousSocket === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = previousSocket;
      if (previousMode === undefined) delete process.env["HERDR_WEB_LOCAL_ONLY"];
      else process.env["HERDR_WEB_LOCAL_ONLY"] = previousMode;
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

const bearer = (session: string) => ({ authorization: `Bearer ${session}` });
function submit(id: number, typed = true): Extract<ClientMessage, { type: "submit" }> {
  return { id, type: "submit", pane_id: paneId, typed, text: "fixture text", payload: "fixture text" };
}
const writes = (bridge: ReturnType<typeof companyBridge>) =>
  bridge.calls.filter(({ method }) => method === "agent.prompt" || method.startsWith("pane.send_")).map(({ method }) => method);

for (const end of ["logout", "expiry"] as const) {
  test(`company ${end} stops an in-flight Enter and a queued terminal submission`, async () => {
    const bridge = companyBridge();
    const now = Date.now;
    try {
      const session = await bridge.login();
      const auth = bearer(session);
      await bridge.open(session);
      bridge.setPane(end === "logout" ? "" : "opencode", openCodeInput);
      const pending = bridge.send(submit(1, end === "logout"));
      await bridge.input.promise;
      const queued = bridge.send(submit(2));
      if (end === "logout") {
        expect((await bridge.fetch(request("/api/auth", "DELETE", auth))).status).toBe(204);
      } else {
        const expired = now() + 9 * 60 * 60_000;
        Date.now = () => expired;
      }
      bridge.reply.resolve();
      await Promise.all([pending, queued]);
      expect(writes(bridge)).toEqual(["pane.send_text"]);
      expect(bridge.closes).toEqual([1008]);
      expect((await bridge.fetch(request("/api/session", "GET", auth))).status).toBe(401);
    } finally {
      Date.now = now;
      bridge.stop();
    }
  });
}

test("signed-in company chat pastes the agent message before its separate Enter", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    const pending = bridge.send(submit(1, false));
    await bridge.input.promise;
    expect(writes(bridge)).toEqual(["pane.send_text"]);
    bridge.setPane("opencode", openCodeSessionInput);
    bridge.reply.resolve();
    await pending;
    expect(writes(bridge)).toEqual(["pane.send_text", "pane.send_keys"]);
    expect(bridge.calls.find(({ method }) => method === "pane.send_text")?.params.text).toBe("\u001b[200~fixture text\u001b[201~");
  } finally { bridge.stop(); }
});

for (const typed of [false, true]) {
  for (const transition of ["question", "exit"] as const) {
    test(`company ${typed ? "terminal input" : "chat"} stops after pasting when OpenCode ${transition === "question" ? "opens a question" : "exits"}`, async () => {
      const bridge = companyBridge(300);
      try {
        await bridge.open(await bridge.login());
        bridge.setPane("opencode", openCodeInput, undefined, "working");
        const pending = bridge.send(submit(1, typed));
        await bridge.input.promise;
        const afterPaste = bridge.calls.length;
        if (transition === "question") bridge.setPane("opencode", "question", undefined, "blocked");
        else bridge.setPane("", "", undefined, "unknown");
        bridge.reply.resolve();
        await pending;
        expect(writes(bridge)).toEqual(["pane.send_text"]);
        expect(bridge.calls.slice(afterPaste).map(({ method }) => method)).toContain("pane.get");
        expect(bridge.messages).toContainEqual(expect.objectContaining({
          type: "submit-result", id: 1, ok: false, code: "submit_changed",
          message: expect.stringContaining("may have reached the terminal"),
        }));
      } finally { bridge.stop(); }
    });
  }
}

for (const change of ["terminal", "session", "missing session", "unavailable"] as const) {
  test(`company chat leaves Enter unsent when its target changes (${change})`, async () => {
    const bridge = companyBridge();
    try {
      await bridge.open(await bridge.login());
      bridge.setPane("opencode", openCodeInput);
      bridge.setAgentSession("first");
      const pending = bridge.send(submit(1, false));
      await bridge.input.promise;
      if (change === "terminal") bridge.setTerminal("replacement");
      if (change === "session") bridge.setAgentSession("replacement");
      if (change === "missing session") bridge.setAgentSession();
      if (change === "unavailable") bridge.losePaneRead();
      bridge.reply.resolve();
      await pending;
      expect(writes(bridge)).toEqual(["pane.send_text"]);
      expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: false, code: "submit_changed" }));
    } finally { bridge.stop(); }
  });
}

test("company terminal input can answer a question already open on the same target", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", "question", undefined, "blocked");
    const pending = bridge.send(submit(1));
    await bridge.input.promise;
    bridge.reply.resolve();
    await pending;
    expect(writes(bridge)).toEqual(["pane.send_text", "pane.send_keys"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: true }));
  } finally { bridge.stop(); }
});

for (const [label, screen] of Object.entries({
  shell: 'fixture@host:~$ ',
  blank: "\n\n",
  loading: "Loading OpenCode…\n  tab agents  ctrl+p commands\n",
  "old composer above shell": openCodeInput + "\nfixture@host:~$ ",
})) {
  test(`company chat sends zero writes on a ${label} screen with a stale OpenCode identity`, async () => {
    const bridge = companyBridge();
    try {
      await bridge.open(await bridge.login());
      bridge.setPane("opencode", screen);
      bridge.setAgentSession("unchanged");
      await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
      bridge.reply.resolve();
      await bridge.send(submit(1, false));
      await bridge.send({ ...submit(2, false), text: "", payload: "" });
      await bridge.send({ ...submit(3, false), delivery: "queue" });
      expect(writes(bridge)).toEqual([]);
      for (const id of [1, 2, 3]) {
        expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id, ok: false, code: "agent_not_ready" }));
      }
    } finally { bridge.stop(); }
  });
}

test("company chat verifies the agent screen again before pressing Enter for the pasted text", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    bridge.setAgentSession("unchanged");
    const send = bridge.send(submit(1, false));
    await bridge.input.promise;
    bridge.setPane("opencode", "Loading OpenCode…\n");
    bridge.reply.resolve();
    await send;
    expect(writes(bridge)).toEqual(["pane.send_text"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: false, code: "submit_changed" }));
  } finally { bridge.stop(); }
});

test("company Enter-only chat submission sends one key on the live agent screen", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    bridge.reply.resolve();
    await bridge.send({ ...submit(1, false), text: "", payload: "" });
    expect(writes(bridge)).toEqual(["pane.send_keys"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: true }));
  } finally { bridge.stop(); }
});

test("company held message stops after its paste when the agent's session changes", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    bridge.setAgentSession("first");
    await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await bridge.send({ ...submit(1, false), type: "submit", delivery: "hold" });
    const held = bridge.messages.find((message) => message.type === "submit-result" && message.id === 1);
    const id = held?.type === "submit-result" ? held.pending?.id : undefined;
    if (!id) throw new Error("The fixture did not hold a message");
    const send = bridge.send({ type: "pending-action", id: 2, pane_id: paneId, pending_id: id, action: "steer" });
    await bridge.input.promise;
    bridge.setAgentSession();
    bridge.reply.resolve();
    await send;
    expect(writes(bridge)).toEqual(["pane.send_text"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "pending-result", id: 2, ok: false, code: "submit_changed" }));
  } finally { bridge.stop(); }
});

test("company mirrored secret stops after typing when the terminal changes", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("", "Password:", undefined, "unknown");
    await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    const send = bridge.send({ type: "secret", id: 1, pane_id: paneId, secret: "fixture-value", prompt: "Password:" });
    await bridge.input.promise;
    bridge.setTerminal("replacement");
    bridge.reply.resolve();
    await send;
    expect(writes(bridge)).toEqual(["pane.send_text"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "secret-result", id: 1, ok: false }));
  } finally { bridge.stop(); }
});

async function until(check: () => boolean, label: string, ms = 5000): Promise<void> {
  for (const deadline = Date.now() + ms; !check();) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}
const frames = (messages: ServerMessage[], type: ServerMessage["type"]) => messages.filter((message) => message.type === type);
const sentTexts = (bridge: ReturnType<typeof companyBridge>) =>
  bridge.calls.filter(({ method }) => method === "pane.send_text").map(({ params }) => params.text);

test("company typing and keys that waited across a herdr restart never reach the restored terminal", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await until(() => frames(bridge.messages, "input-ready").length === 1, "the mirror's input");
    void bridge.send({ type: "input", pane_id: paneId, text: "a" });
    await bridge.input.promise;
    // behind the typing herdr has not answered yet
    void bridge.send({ type: "input", pane_id: paneId, text: "DANGEROUS_AFTER_RESTART" });
    const keys = bridge.send({ type: "keys", pane_id: paneId, keys: ["Enter"] });
    bridge.failHerdr("connect_failed");
    await until(() => frames(bridge.messages, "pty-exit").length === 1, "the loss");
    bridge.setTerminal("term-2-new-shell");
    bridge.failHerdr(null);
    await until(() => frames(bridge.messages, "input-ready").length === 2, "the recovery");
    bridge.reply.resolve();
    await keys;
    await until(() => bridge.messages.filter((m) => m.type === "error" && m.code === "input_failed").length === 2, "both refusals");
    expect(writes(bridge)).toEqual(["pane.send_text"]);
    expect(sentTexts(bridge)).toEqual(["a"]);
  } finally { bridge.stop(); }
});

test("company mirror tells a tab that joins while herdr restores the pane, and every tab when it ends", async () => {
  const bridge = companyBridge(0, { attachRelookupForMs: 50 });
  try {
    const session = await bridge.login();
    await bridge.open(session);
    bridge.setPane("opencode", openCodeInput);
    await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await until(() => frames(bridge.messages, "input-ready").length === 1, "the mirror's input");
    bridge.failHerdr("server_unavailable");
    await until(() => frames(bridge.messages, "pty-exit").length === 1, "the loss");
    const second = await bridge.openSecond(session);
    await second.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    expect(frames(second.messages, "pty-exit")).toHaveLength(1);
    expect(frames(second.messages, "input-ready")).toHaveLength(0);
    // herdr is back, and the pane is not
    bridge.failHerdr("pane_not_found");
    await until(() => frames(second.messages, "pty-exit").length === 2, "the end");
    expect(frames(bridge.messages, "pty-exit")).toHaveLength(2);
  } finally { bridge.stop(); }
});

test("company mirror ends a pane whose screen herdr never restores", async () => {
  const bridge = companyBridge(0, { mirrorRestoreWaitMs: 100 });
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("opencode", openCodeInput);
    await bridge.send({ type: "attach", pane_id: paneId, cols: 80, rows: 24 });
    await until(() => frames(bridge.messages, "input-ready").length === 1, "the mirror's input");
    // pane.get still finds the pane, without a restore error: herdr is restoring it
    bridge.failRead("pane_not_found");
    await until(() => frames(bridge.messages, "pty-exit").length === 2, "the end");
  } finally { bridge.stop(); }
});

test("company chat sends nothing into a shell under a Claude box left on the screen", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    const rule = "─".repeat(40);
    bridge.setPane("claude", `${rule}\n❯ \n${rule}\nPS C:\\Users\\dev> `);
    bridge.setAgentSession("unchanged");
    bridge.reply.resolve();
    await bridge.send(submit(1, false));
    await bridge.send({ ...submit(2, false), text: "", payload: "" });
    expect(writes(bridge)).toEqual([]);
    for (const id of [1, 2]) {
      expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id, ok: false, code: "agent_not_ready" }));
    }
  } finally { bridge.stop(); }
});

test("company chat presses Enter for a message Codex shows on several rows", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.setPane("codex", "› Ask Codex to do anything\n\n  gpt-5.1 high · 100% context left\n");
    const send = bridge.send({ ...submit(1, false), text: "line 1\nline 2", payload: "line 1\nline 2" });
    await bridge.input.promise;
    bridge.setPane("codex", "› line 1\n  line 2\n\n  gpt-5.1 high · 100% context left\n");
    bridge.reply.resolve();
    await send;
    expect(writes(bridge)).toEqual(["pane.send_text", "pane.send_keys"]);
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: true }));
  } finally { bridge.stop(); }
});

test("company chat sends to OpenCode after an answer from a model without a context limit, and Stops it", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    const screen = readFileSync(join(import.meta.dir, "fixtures", "opencode-1.19.6-session-cost-sidebar.txt"), "utf8");
    bridge.setPane("opencode", screen);
    bridge.reply.resolve();
    await bridge.send(submit(1, false));
    expect(bridge.messages).toContainEqual(expect.objectContaining({ type: "submit-result", id: 1, ok: true }));
    bridge.setPane("opencode", readFileSync(join(import.meta.dir, "fixtures", "opencode-1.19.6-working-interrupt.txt"), "utf8"), undefined, "working");
    await bridge.send({ type: "input", pane_id: paneId, text: "\u001b", stop: true });
    await until(() => sentTexts(bridge).length === 2, "the Stop");
    expect(sentTexts(bridge).at(-1)).toBe("\u001b");
  } finally { bridge.stop(); }
});

test("company Stop needs the agent's target, not its input box", async () => {
  const bridge = companyBridge();
  try {
    await bridge.open(await bridge.login());
    bridge.reply.resolve();
    // an agent whose screen shows no input box (a layout this check does not know): Esc still goes
    bridge.setPane("opencode", "  working on it…\n", undefined, "working");
    await bridge.send({ type: "input", pane_id: paneId, text: "\u001b", stop: true });
    await until(() => sentTexts(bridge).length === 1, "the Stop");
    // no agent on the pane: nothing goes
    bridge.setPane("", "fixture@host:~$ ", undefined, "unknown");
    await bridge.send({ type: "input", pane_id: paneId, text: "\u001b", stop: true });
    await until(() => bridge.messages.some((m) => m.type === "error" && m.code === "agent_not_ready"), "the refusal");
    // an open question keeps its own rule
    bridge.setPane("opencode", "question", undefined, "blocked");
    await bridge.send({ type: "input", pane_id: paneId, text: "\u001b", stop: true });
    await until(() => bridge.messages.some((m) => m.type === "error" && m.code === "agent_blocked"), "the question's refusal");
    expect(sentTexts(bridge)).toEqual(["\u001b"]);
  } finally { bridge.stop(); }
});

test("company input rechecks authority after connecting to herdr", async () => {
  const bridge = companyBridge();
  try {
    const auth = bearer(await bridge.login());
    bridge.stallConnect();
    const pending = bridge.fetch(request("/api/pane/keys", "POST", auth, { pane_id: paneId, keys: ["Enter"] }));
    await bridge.beforeWrite.promise;
    expect((await bridge.fetch(request("/api/auth", "DELETE", auth))).status).toBe(204);
    bridge.releaseWrite.resolve();
    expect((await pending).ok).toBe(false);
    expect(writes(bridge)).toEqual([]);
  } finally { bridge.stop(); }
});

test("company prompt reads and answers never enter the OmO store", async () => {
  const bridge = companyBridge();
  const previous = process.env["OMO_CODING_AGENT_DIR"];
  process.env["OMO_CODING_AGENT_DIR"] = join(tmpdir(), "fixture-omo-store");
  const pathReads = [
    spyOn(checkedFs, "realpathSync"), spyOn(checkedFs, "readdirSync"), spyOn(checkedFs, "openSync"),
  ];
  try {
    const auth = bearer(await bridge.login());
    for (const agent of ["pi", "claude", "", "omo"]) {
      bridge.setPane(agent, "1-9 select");
      const result = await bridge.fetch(request(`/api/pane/prompt?pane_id=${paneId}`, "GET", auth));
      expect(await result.json()).toMatchObject({ prompt: null });
      expect((await bridge.fetch(request("/api/pane/prompt/answer", "POST", auth,
        { pane_id: paneId, prompt_id: "missing", option_index: 0 }))).ok).toBe(false);
    }
    expect(bridge.calls.filter(({ method }) => method === "pane.process_info")).toEqual([]);
    for (const operation of pathReads) {
      expect(operation.mock.calls.filter(([path]) => String(path).includes("fixture-omo-store"))).toEqual([]);
    }
    expect(writes(bridge)).toEqual([]);
  } finally {
    for (const operation of pathReads) operation.mockRestore();
    if (previous === undefined) delete process.env["OMO_CODING_AGENT_DIR"];
    else process.env["OMO_CODING_AGENT_DIR"] = previous;
    bridge.stop();
  }
});

for (const extension of ["mp4", "mp3"]) {
  test(`company ${extension} range requests keep their file ticket until sign-out`, async () => {
    const temp = mkdtempSync(join(tmpdir(), "ovis-company-media-"));
    const path = join(temp, `fixture.${extension}`);
    await Bun.write(path, "media fixture");
    const auth = new CompanyAuth(token);
    const now = Date.now;
    try {
      const login = await auth.auth(request("/api/auth", "POST", {}, { token }), 1, undefined);
      const { session } = await login.json() as { session: string };
      const resource = `/api/fs/file?${new URLSearchParams({ path, pane_id: paneId })}`;
      const issue = (media: boolean, target = resource) => auth.issueTicket(
        request("/api/auth/ticket", "POST", {}, { path: target, media }), session);
      const { url } = await (await issue(true)).json() as { url: string };
      const { url: short } = await (await issue(false)).json() as { url: string };
      expect((await issue(true, "/api/fs/file?path=relative.mp4")).status).toBe(400);
      expect((await (await issue(true)).json() as { url: string }).url).toBe(url);
      Date.now = () => now() + 31_000;
      const range = (ticket: string) => {
        const req = request(ticket, "GET", { "sec-fetch-site": "same-origin", range: "bytes=4-7" });
        return auth.resource(req, new URL(req.url));
      };
      expect(range(short)).toBeUndefined();
      expect(range(url)?.target.searchParams.get("path")).toBe(path);
      expect(range(url)?.target.searchParams.has("pane_id")).toBe(false);
      expect((await auth.auth(request("/api/auth", "DELETE"), 1, session)).status).toBe(204);
      expect(range(url)).toBeUndefined();
    } finally {
      Date.now = now;
      auth.stop();
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

test("company harness listing requires a session and a pane, and uses only its cwd", async () => {
  const bridge = companyBridge();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tw-harness-company-")));
  const path = join(root, "repo");
  const cwd = join(path, "nested");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(path, ".git"));
  writeFileSync(join(root, "AGENTS.md"), "outside fixture");
  writeFileSync(join(path, "AGENTS.md"), "inside fixture");
  const route = `/api/fs/harness?pane_id=${paneId}&path=${encodeURIComponent(root)}`;
  try {
    bridge.setPane("opencode", "", cwd);
    expect((await bridge.fetch(request(route))).status).toBe(401);
    const auth = bearer(await bridge.login());
    expect((await bridge.fetch(request(route, "GET", { ...auth, origin: "http://127.0.0.1:9999" }))).status).toBe(403);
    expect((await bridge.fetch(request("/api/fs/harness", "GET", auth))).status).toBe(400);
    const response = await bridge.fetch(request(route, "GET", auth));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ root: path, files: [{ path: join(path, "AGENTS.md"), relative: "AGENTS.md" }], truncated: false });
    expect(bridge.calls.some(({ method, params }) => method === "pane.get" && params["pane_id"] === paneId)).toBe(true);
    bridge.losePaneRead();
    expect((await bridge.fetch(request(route, "GET", auth))).status).toBe(404);
    expect((await bridge.fetch(request("/api/auth", "DELETE", auth))).status).toBe(204);
    expect((await bridge.fetch(request(route, "GET", auth))).status).toBe(401);
  } finally {
    bridge.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
