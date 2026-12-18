import { isAbsolute } from "node:path";
import { fileInfo } from "./file-view.ts";
import { createHmac, randomBytes } from "node:crypto";
import { matches, unauthorizedJson } from "./auth.ts";
import { badRequest, jsonResponse } from "./http.ts";

const SESSION_MS = 8 * 60 * 60_000;
const TICKET_MS = 30_000;
const AUTH_LIMIT = 128;
const TICKET_PATH = "/api/auth/resource";
const resourcePaths = new Set(["/api/fs/file", "/api/pane/conversation/image", "/api/site-preview"]);
const secret = () => randomBytes(32).toString("hex");

type Session = { sitePreview: boolean; deadline: number; timer: ReturnType<typeof setTimeout>; close: Set<() => void> };

export class CompanyAuth {
  private readonly sessions = new Map<string, Session>();
  private readonly tickets = new Map<string, { id: string; target: URL; deadline: number }>();
  private readonly signingKey = secret();
  private readonly failures = new Map<number, { count: number; until: number }>();
  private readonly launchDeadline = Date.now() + 60_000;

  constructor(private readonly token: string, private launchCode?: string, private readonly sessionMs = SESSION_MS) {}

  session(id: string | undefined): string | undefined {
    if (!id || !/^[a-f0-9]{64}$/.test(id)) return;
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.deadline <= Date.now()) { this.revoke(id); return; }
    return id;
  }

  httpSession(request: Request): string | undefined {
    return this.session(/^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("authorization") ?? "")?.[1]);
  }

  watch(id: string, close: () => void): () => void {
    const session = this.session(id) && this.sessions.get(id);
    if (!session) { close(); return () => {}; }
    session.close.add(close);
    return () => { session.close.delete(close); };
  }

  private revoke(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    clearTimeout(session.timer);
    for (const [key, ticket] of this.tickets) if (ticket.id === id) this.tickets.delete(key);
    for (const close of session.close) close();
  }

  stop(): void {
    for (const id of this.sessions.keys()) this.revoke(id);
  }

  async auth(request: Request, connection: number, current: string | undefined): Promise<Response> {
    if (request.method === "DELETE") {
      if (!current) return unauthorizedJson();
      this.revoke(current);
      return new Response(null, { status: 204 });
    }
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST or DELETE");
    let body: unknown;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
    const offered = (body as { token?: unknown } | null)?.token;
    if (typeof offered !== "string" || offered.length > 256) return badRequest("invalid_token", "token is required");
    const now = Date.now();
    const failure = this.failures.get(connection);
    if (failure && failure.until > now) {
      return jsonResponse({ error: { code: "too_many_attempts", message: "Wait before retrying on this connection" } }, 429,
        { "retry-after": String(Math.ceil((failure.until - now) / 1000)) });
    }
    const launch = this.launchCode !== undefined && now < this.launchDeadline && matches(offered, this.launchCode);
    if (!launch && !matches(offered, this.token)) {
      const count = (failure?.count ?? 0) + 1;
      this.failures.delete(connection);
      this.failures.set(connection, { count, until: now + (count < 5 ? 0 : Math.min(30_000, 2 ** (count - 5) * 500)) });
      if (this.failures.size > 512) this.failures.delete(this.failures.keys().next().value!);
      return unauthorizedJson();
    }
    this.failures.delete(connection);
    if (this.sessions.size >= AUTH_LIMIT) return jsonResponse({ error: { code: "session_limit", message: "Restart Ovis or sign out of another session" } }, 429);
    if (launch) this.launchCode = undefined;
    if (current) this.revoke(current);
    const id = secret();
    const timer = setTimeout(() => this.revoke(id), this.sessionMs);
    timer.unref();
    this.sessions.set(id, { sitePreview: false, deadline: now + this.sessionMs, timer, close: new Set() });
    return jsonResponse({ session: id });
  }

  sitePreviewEnabled(id: string | undefined): boolean {
    return !!id && !!this.session(id) && this.sessions.get(id)?.sitePreview === true;
  }

  setSitePreview(id: string, enabled: boolean): boolean {
    const session = this.session(id) && this.sessions.get(id);
    if (!session) return false;
    session.sitePreview = enabled;
    if (!enabled) for (const [key, ticket] of this.tickets) {
      if (ticket.id === id && ticket.target.pathname === "/api/site-preview") this.tickets.delete(key);
    }
    return true;
  }

  private signature(nonce: string, target: URL): string {
    return createHmac("sha256", this.signingKey).update(nonce).update(target.pathname + target.search).digest("hex");
  }

  async issueTicket(request: Request, id: string | undefined): Promise<Response> {
    if (request.method !== "POST" || !id) return unauthorizedJson();
    let body: { path?: unknown; media?: unknown } | null;
    try { body = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
    const path = body?.path;
    if (typeof path !== "string" || path.length > 8192 || !path.startsWith("/")) return badRequest("invalid_path", "resource path is required");
    const target = URL.parse(path, request.url);
    if (!target || target.origin !== new URL(request.url).origin || target.hash || !resourcePaths.has(target.pathname)) {
      return badRequest("invalid_path", "resource cannot be ticketed");
    }
    const session = this.session(id) && this.sessions.get(id);
    if (!session) return unauthorizedJson();
    if (target.pathname === "/api/site-preview" && !session.sitePreview) return jsonResponse({ error: { code: "site_preview_disabled", message: "Site preview is disabled" } }, 403);
    const media = body?.media === true;
    if (media) {
      const file = target.searchParams.get("path");
      const info = target.pathname === "/api/fs/file" && file && isAbsolute(file) ? fileInfo(file) : null;
      if (!info || (info.kind !== "audio" && info.kind !== "video")) {
        return badRequest("invalid_path", "A media ticket requires an absolute audio or video file");
      }
      // Keep range requests independent of a pane's changing directory.
      target.search = new URLSearchParams({ path: info.path }).toString();
    }
    const now = Date.now();
    for (const [key, ticket] of this.tickets) {
      if (ticket.deadline <= now) this.tickets.delete(key);
      else if (media && ticket.id === id && ticket.deadline === session.deadline && ticket.target.href === target.href) {
        return this.ticketResponse(key, target);
      }
    }
    if (this.tickets.size >= 2048) return jsonResponse({ error: { code: "ticket_limit", message: "Wait before opening more files" } }, 429);
    const nonce = secret();
    this.tickets.set(nonce, { id, target, deadline: media ? session.deadline : now + TICKET_MS });
    return this.ticketResponse(nonce, target);
  }

  private ticketResponse(nonce: string, target: URL): Response {
    return jsonResponse({ url: `${TICKET_PATH}?ticket=${nonce}.${this.signature(nonce, target)}` });
  }

  resource(request: Request, url: URL): { id: string; target: URL } | undefined {
    if (url.pathname !== TICKET_PATH || !["GET", "HEAD"].includes(request.method) || request.headers.get("sec-fetch-site") !== "same-origin") return;
    const match = /^\?ticket=([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(url.search);
    if (!match) return;
    const [, nonce, mac] = match;
    const ticket = this.tickets.get(nonce!);
    if (ticket && this.session(ticket.id) && ticket.deadline > Date.now() && matches(mac!, this.signature(nonce!, ticket.target))) return ticket;
  }
}
