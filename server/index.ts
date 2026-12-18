import { sitePreviewFromApp, sitePreviewResponse } from "./site-preview.ts";
import { harnessFiles } from "./harness-files.ts";
import { CompanyAuth } from "./company-auth.ts";
import { companyChatInputVisible } from "./company-chat.ts";
import { readHerdrProfiles, type HerdrMachineProfile } from "./herdr-profiles.ts";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "./company-fs.ts";
import { homedir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";
import type { ServerWebSocket } from "bun";

import type { AgentKind, AgentRenameRequest, AgentStatus, ClientMessage, ClientRole, DirectoryCreated, HealthAuth, HerdrPane, IntegrationsResponse, PaneDirection, PanePlan, PaneResized, PaneSplit, PaneSwapped, PaneZoomed, PendingMessage, PlanSummary, PluginActionsResponse, ReadFormat, ReadSource, ServerFeature, ServerMessage, SessionSnapshot, TabMoved } from "../shared/protocol.ts";
import { alertStatus, paneTitle } from "../shared/notify-policy.ts";
import { DEFAULT_PORT } from "../shared/protocol.ts";
import { DEVICE_COOKIE, authClient, handleAuthRequest, isAuthenticated, parseCookies, presentedToken, presentedTokenHeld, recordPresentedTokenFailure, requiresAuth, unauthorizedJson } from "./auth.ts";
import { cameThroughProxy, decideAccess, isLoopbackAddress, isLoopbackBind, isServeOwnerRequest, lanExposed } from "./access.ts";
import { DeviceStore, handleDeviceRequest, type DeviceMatch } from "./devices.ts";
import { handlePreferencesRequest, PreferenceStore } from "./preferences.ts";
import { remoteAccess, TailnetIdentitySource } from "./tailscale.ts";
import { paneCommands } from "./commands.ts";
import { paneFiles } from "./files.ts";
import { badRequest, conflictResponse, errorResponse, isCount, isJsonObject, jsonResponse } from "./http.ts";
import { allowsFilesystemPath, companyChildEnvironment, companyRequestAllowed, httpHost, localOnly, panePathsAllowed, requireLocalBind, requireLocalSocket } from "./local-only.ts";
import { companyStateDir, companyToken, windowsPowerShell } from "./company-token.ts";
import { serveStatic } from "./static.ts";
import { compressResponse } from "./compress.ts";
import { isMouseReport, sameAttachment } from "./input-guard.ts";
import { startStatusCollector } from "./collector.ts";
import { claudePanePid, claudePaneSession, conversationImage, ConversationUnavailable, forgetPaneTranscriptState, HistoryChanged, paneConversation, paneRunsOmo, toolOutput } from "./conversation.ts";
import { OPENCODE_TOOL_REF, opencodeDatabasePath } from "./opencode.ts";
import { OpencodeActivityStatus } from "./opencode-activity.ts";
import { DevinHistoryChanged } from "./devin.ts";
import { ConversationMonitor } from "./conversation-monitor.ts";
import { omoPanes } from "./omo.ts";
import { createGjcStatus, gjcPanes, readOmoSnapshot, reconcileProviderStatus } from "./gjc-status.ts";
import { OMO_ALIASES, OmoStatus, processAlive } from "./omo-status.ts";
import { omoRuns, omoTasks } from "./omo-tasks.ts";
import { ClaudeSubagentStatus, claudeSubagents, within } from "./claude-subagents.ts";
import { BackgroundWait } from "./background-wait.ts";
import { SessionPlans, planSummary } from "./session-plan.ts";
import { codexOpenRollout, paneCodexHome } from "./codex.ts";
import { CompletionTracker, type OmoRest } from "./completion.ts";
import { freeAgentName } from "./agent-name.ts";
import { launchedAgents } from "./launched-agents.ts";
import { SHELL_AGENTS, isShellAgentKind, shellAgentExecutable, startShellAgent } from "./shell-agent.ts";
import { createDirectory, listDirectories } from "./directories.ts";
import { claudeSessionTempDir } from "./claude-store.ts";
import { fileResponse, locateFile, locateFileInFolder, crossSiteFileRead } from "./file-view.ts";
import { repoDiffResponse } from "./repo-diff.ts";
import {
  agentManifests,
  agentPrompt,
  agentRename,
  agentStart,
  HerdrError,
  herdrSocketPath,
  integrationList,
  layoutSetSplitRatio,
  paneClear,
  paneClose,
  paneFocus,
  paneGet,
  paneProcessInfo,
  paneRead,
  paneResize,
  paneScroll,
  paneScrollInfo,
  paneFind,
  paneSelectionRead,
  paneRename,
  paneSendKeys,
  paneSendText,
  paneSplit,
  paneSwap,
  paneSwapWith,
  paneZoom,
  ping,
  pluginActionInvoke,
  pluginActionList,
  pluginList,
  pluginLogList,
  type PluginInvocationContext,
  sessionSnapshot,
  tabClose,
  tabCreate,
  tabRename,
  tabMove,
  workspaceClose,
  workspaceCreate,
  workspaceMove,
  workspaceRename,
  worktreeCreate,
  worktreeList,
  worktreeOpen,
  worktreeRemove,
} from "./herdr/client.ts";
import { type AlertTiming, createPushService, defaultStateDir, handlePushRequest } from "./push.ts";
import { CLAUDE_CLEAR_INPUT_KEYS, claudeClearableDraft, claudeHeldIsGrey, claudeInputBoxContent, claudeInputDraft, hermesInputDraft, shownInputBox, claudeInputEmpty, viewportShowsLive, codexQuestionsCollapsed, handlePromptRequest, isClaudeHeld, heldCandidate, modelListWaits, noteSubmitted, parseInteractivePrompt, promptWaitEnded, claudeRestoredDraft, lastChatSubmitted } from "./prompt.ts";
import { secretPrompt, validSecret } from "../shared/secret-prompt.ts";
import { PasteImageError, readImageBody, savePaneImage } from "./paste.ts";
import { PtySession } from "./pty/session.ts";
import { PaneWatch } from "./watch.ts";
import { AttachOutputTail, AttachStartupProbes, isTakeoverExit } from "./attach-output.ts";
import { attachableIdentity, sidecarAvailable } from "./pty/sidecar.ts";
import { MIRROR_RESTORE_WAIT_MS, MirrorSession } from "./mirror.ts";
import { mirrorInput } from "./mirror-input.ts";
import { PendingInputs, PendingInputError, samePendingIdentity, type PendingIdentity, type PendingRecord } from "./pending-input.ts";
import { processStartedAt } from "./process-start.ts";
import { PendingRequestBook } from "./pending-requests.ts";
import { interruptCodexSteering } from "./codex-steering.ts";
import { OutputWindow, OUTPUT_HIGH_BYTES, OUTPUT_HARD_BYTES, OUTPUT_STALL_MS, ReplayBuffer, wireBytes } from "./output-window.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../shared/terminal-flow.ts";
import { connectUpdater, handleUpdateRequest, type UpdateService } from "./update-api.ts";
import { handleHerdrUpdateRequest, HerdrUpdater } from "./herdr-update.ts";
import { handlePortalRequest, PortalService } from "./portal.ts";
import { handleTelemetryRequest, Telemetry } from "./telemetry.ts";
import { handleUsageRequest, UsageService } from "./usage.ts";
import { handleVoiceRequest, VoiceService } from "./voice.ts";

import { BRIDGE_PROTOCOL } from "../shared/machines.ts";
import { MAX_LABEL_CHARS } from "../shared/labels.ts";
import { bridgeIdentity, registerBridge } from "./bridge.ts";
import { bridgeAgentNews, MachineManager } from "./machines.ts";
import { handleMachineRequest } from "./machine-api.ts";
import { MachineRelay } from "./machine-relay.ts";
import { sameOrigin } from "./machine-security.ts";
import { PLUGIN_LOG_LIMIT, pluginActionResult, pluginLogEntry, pluginPaneContext, waitForPluginAction } from "./plugin-actions.ts";

const MAX_REPLAY_BYTES = 128 * 1024;
/** How herdr's plugin manifests name the platform this server (and so its herdr) runs on. */
const PLUGIN_PLATFORM = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
/** How long POST /api/plugin/action waits for the command herdr started to end before it answers `running`. */
const PLUGIN_ACTION_WAIT_MS = 5_000;
const livePaneIds = async (timeoutMs?: number): Promise<string[]> => (await sessionSnapshot(undefined, timeoutMs)).panes.map((pane) => pane.pane_id);
/**
 * herdr's refusal of an attach while a read of the same terminal is in progress; it asks
 * for a retry. A read of more lines than an idle alt-screen agent (Codex) shows, like the
 * transcript match's 400, makes herdr scroll the agent's history back with wheel events:
 * up to 15 s, and 5 more to restore it (herdr 0.9, src/server/alt_screen_read.rs). A
 * 400-line read of an idle Codex pane took about a second, refusing every attach meanwhile.
 */
const ATTACH_READ_RACE_RE = /has a read in progress; retry/;
/**
 * herdr's refusal when another client holds the terminal's one attach slot. It is the attach's
 * last line, after its teardown: the same words earlier in the pane's own output are not it.
 */
const ATTACH_HELD_RE = /terminal attach failed: [^\r\n]*(?:already has an attached client|retry with --takeover)[^\r\n]*\s*$/;
/** how long refused attaches are retried: herdr's longest read of that kind */
const ATTACH_RETRY_FOR_MS = 20_000;
const ATTACH_RETRY_MS = 50;
const ATTACH_RETRY_MAX_MS = 500;
/** a refused attach says so within milliseconds of its first bytes: those are held this long */
const ATTACH_HOLD_MS = 100;
/**
 * What `herdr terminal attach` writes itself before herdr has answered, and as the teardown of a
 * refused one: terminal modes set and reset (mouse reporting off, the alternate screen on, then
 * off) and the cursor style restored (`ESC [ 0 SP q`), the last one maybe cut short. The answer
 * can come any time after them, later than the hold on a busy PC, and herdr writes its refusal
 * apart from the teardown before it, so they say nothing about whether the attach took and do
 * not start the hold. A refusal and a screen both begin with something else.
 */
const ATTACH_PREAMBLE_RE = /^(?:\x1b\[(?:\?[\d;]+[hl]|\d* q))*(?:\x1b(?:\[(?:\?[\d;]*|\d+ ?| )?)?)?$/;
/** how often a terminal another web bridge holds is tried again, while clients here still want it */
const ATTACH_HELD_RETRY_MS = 3_000;
/**
 * herdr refusing an attach, its line (maybe not all of it yet) the last output, before the
 * exit has come. The same words earlier in the pane's own output, with more after them, are not it.
 */
const ATTACH_REFUSING_RE = /terminal attach failed[^\r\n]*\s*$/;
/** how long a refusal's exit is waited for before its output is taken for the pane's own */
const ATTACH_REFUSAL_EXIT_MS = 2_000;
const ATTACH_HELD_MESSAGE = "Another web bridge has this pane open. It connects here as soon as that bridge lets go.";
/**
 * How long a pane whose attach herdr ended is looked up again before its terminal is taken for
 * ended. A live handoff (`herdr update --handoff`, `herdr server live-handoff`) moves every pane
 * to a new server under a new terminal id and cuts each attach with "server shut down", the
 * words a pane that exited gets too. Measured on herdr 0.9.3: the socket answers
 * server_unavailable for ~200 ms, then the pane is back under its new terminal; an exited
 * pane is gone from the snapshot within ~30 ms.
 */
const ATTACH_RELOOKUP_FOR_MS = 5_000;
const ATTACH_RELOOKUP_MS = 100;
/** what a pane lookup answers for a pane that has no terminal to attach any more */
const PANE_GONE_CODES = new Set(["pane_not_found", "pane_not_restored", "no_terminal"]);
/** The gap between a composer message's text and its Enter (see submitText). */
export const SUBMIT_DELAY_MS = 120;
const AGENT_SUBMIT_DELAY_MS = 300;
const COMPANY_CHAT_NOT_READY = "The AI is not ready for input yet.";
const COMPANY_SUBMIT_CHANGED = "The text may have reached the terminal. Check the terminal before sending again.";
/**
 * herdr holds a lone ESC typed through the attach pty ~150ms (measured) to tell it from
 * an Alt+key: a composer message waits this long after the pane's last keystroke, so a
 * Stop tapped just before Send still reaches the pane first.
 */
const TYPED_SETTLE_MS = 300;
/**
 * A terminal key (WS `keys`) goes through herdr's RPC, around the attach pty: it waits this long
 * after the pane's last pty keystroke so it never overtakes typing on its way through the
 * sidecar and the attach, and the whole TYPED_SETTLE_MS when that keystroke ended in an ESC
 * herdr may still be holding. Short enough that a held arrow between typed letters shows no lag.
 */
const KEY_SETTLE_MS = 40;
/** Keys that may wait to join one `pane.send_keys` while herdr answers the one before (a held arrow repeats ~30/s). */
const MAX_WAITING_KEYS = 256;
/**
 * Nothing of a composer message is typed once this long has passed since it reached the
 * server (it can wait behind a stalled one in the pane's queue): it answers submit_timeout
 * instead. A send that starts in time ends within two more 10s RPCs, before the client
 * stops waiting (SUBMIT_TIMEOUT_MS in src/lib/ws.ts), so a message it gave up on never
 * reaches the pane later.
 */
export const SUBMIT_DEADLINE_MS = 45_000;
const CLAUDE_INPUT_DRAFT_MESSAGE = "Claude Code's input box is not empty (a draft, bash mode, or a box that could not be read); send or clear it in the terminal, then send this message";
const HERMES_INPUT_DRAFT_MESSAGE = "Hermes' input in the terminal is not empty (a draft, or an input that could not be read); send or clear it there, then send this message";
/** How long a cleared Claude input box may take to read empty before the send is refused after all. */
const DRAFT_CLEAR_WAIT_MS = 1_500;
const DRAFT_CLEAR_POLL_MS = 50;

/**
 * input_draft, naming the one-row draft the chat may offer to clear (claudeClearableDraft), or none.
 * `box`: the input box as read, whole (claudeInputBoxContent; the client is shown it cut), which a refusal naming no draft shows so the
 * user may send anyway; null where the refusal offers nothing (after a clear began).
 */
class InputDraftError extends HerdrError {
  readonly draft: string | null;
  constructor(draft: string | null, readonly identity?: PendingIdentity, readonly box: string | null = null, message = CLAUDE_INPUT_DRAFT_MESSAGE) {
    super("input_draft", message);
    this.draft = draft;
  }
}
/** between the two Esc presses that empty Claude Code's restored copy of the chat's message */
const RESTORED_CLEAR_GAP_MS = 200;
/** after them, before the box is read again */
const RESTORED_CLEAR_SETTLE_MS = 300;
/** what a send must still have of its deadline before the copy is cleared: the clear, the box read again, then the send */
const RESTORED_CLEAR_RESERVE_MS = 2_000;
const SERVER_FEATURES: ServerFeature[] = ["submit", "pending-input", "pending-hold", "secret-input", "input-ready", "take-over", "watch", "conversation-watch", "ping"];

/** the sides herdr's pane.swap and pane.resize take; anything else is refused before the RPC, which would answer invalid_request */
const isPaneDirection = (value: unknown): value is PaneDirection => value === "left" || value === "right" || value === "up" || value === "down";
/** pane.read's own enums; a read outside them is refused here rather than sent to herdr as a guess (the generated types are open-ended) */
const READ_SOURCES = new Set<ReadSource>(["detection", "recent", "recent_unwrapped", "visible"]);
const READ_FORMATS = new Set<ReadFormat>(["ansi", "text"]);

const AGENT_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  omp: "Oh My Pi",
  omo: "OmO",
  gjc: "Gajae Code",
  pi: "pi",
  gemini: "Gemini CLI",
  cursor: "Cursor",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  kimi: "Kimi",
  amp: "Amp",
};

function expandedDirectory(value: string): string | null {
  const expanded = value === "~" ? homedir() : value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : resolve(value);
  if (!allowsFilesystemPath(expanded)) return null;
  try {
    return statSync(expanded).isDirectory() ? expanded : null;
  } catch {
    return null;
  }
}

async function paneContext(paneId: string): Promise<{ agent: string | null; cwd: string }> {
  const pane = await paneGet(paneId);
  const cwd = pane.foreground_cwd ?? pane.cwd;
  if (!cwd || !panePathsAllowed(pane) || !allowsFilesystemPath(cwd)) throw new HerdrError("cwd_not_found", `pane ${paneId} has no working directory`);
  return { agent: pane.agent ?? pane.agent_session?.agent ?? null, cwd };
}

/** The temp folder of the Claude Code session in a pane, or null when the pane runs none or it has none. */
async function claudeTempFolder(paneId: string): Promise<string | null> {
  try {
    const pane = await paneGet(paneId);
    if ((pane.agent ?? pane.agent_session?.agent) !== "claude") return null;
    const session = await claudePaneSession(pane);
    return session === null ? null : await claudeSessionTempDir(session.path);
  } catch { return null; /* herdr busy or the pane gone: the path stays not found */ }
}

type AgentPayload = { kind?: unknown; name?: unknown; args?: unknown };

/** What is wrong with a request's `agent`, in the API's words; null when it can be started. */
function agentFault(agent: AgentPayload | undefined): string | null {
  if (agent === undefined) return null;
  if (typeof agent !== "object" || typeof agent.kind !== "string" || agent.kind.length === 0) return "agent.kind is required";
  if (localOnly() && isShellAgentKind(agent.kind)) return "This agent is unavailable in company mode";
  if ((agent.name !== undefined && typeof agent.name !== "string")
    || (agent.args !== undefined && (!Array.isArray(agent.args) || !agent.args.every((arg) => typeof arg === "string")))) {
    return "agent.name must be a string and agent.args must be an array of strings";
  }
  return null;
}

/**
 * Starts a checked `agent` in a pane herdr just made. A failure is answered, not thrown: the
 * workspace, tab or worktree around the pane is there either way.
 */
async function agentLaunch(paneId: string, agent: AgentPayload): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> {
  try {
    const kind = agent.kind as string;
    const args = agent.args as string[] | undefined;
    if (isShellAgentKind(kind)) await startShellAgent(kind, paneId, args);
    else {
      const given = typeof agent.name === "string" && agent.name.length > 0 ? agent.name : null;
      // herdr refuses a name another agent holds. Two creations at once can pick the same
      // free one: the refused one picks again. It also refuses a pane whose shell is not up
      // yet (`agent_pane_busy`, herdr 0.9.3), which a pane made a moment ago can be.
      const shellDeadline = Date.now() + 10_000;
      for (let attempt = 1; ; ) {
        try {
          await agentStart({
            name: given ?? freeAgentName(kind, (await sessionSnapshot()).agents.map((running) => running.name)),
            kind,
            paneId,
            ...(args === undefined ? {} : { args }),
            timeoutMs: 60_000,
          });
          break;
        } catch (error) {
          if (!(error instanceof HerdrError)) throw error;
          if (error.code === "agent_pane_busy" && Date.now() < shellDeadline) {
            await Bun.sleep(100);
            continue;
          }
          if (given !== null || attempt === 3 || error.code !== "agent_name_taken") throw error;
          attempt += 1;
        }
      }
    }
    launchedAgents.launched(paneId, kind);
    return { agent_started: true };
  } catch (error) {
    return {
      agent_started: false,
      error: {
        code: error instanceof HerdrError ? error.code : "agent_start_failed",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

interface SocketData {
  deviceId?: string;
  readOnly?: boolean;
  revoked?: boolean;
  unwatchDevice?: () => void;
  relay?: MachineRelay;
  companySession?: string;
  unwatchCompany?: () => void;
  /** A fresh claim per attach lifetime; deleting it invalidates queued terminal keys. */
  attached: Map<string, { keepSize: boolean }>;
  conversationInterests: Set<string>;
  watches: Map<string, PaneWatch>;
  output: Map<string, OutputWindow>;
  closing: boolean;
  /** the connection's authority: observe connections cannot type or resize */
  mode: ClientRole;
  /** how often `mode` changed: a switch away and back during an await is still a change */
  roles: number;
}

/** A `presence` frame's answer, or null for any other frame. A relayed frame is only parsed when it can be one. */
function presenceOf(raw: string | Buffer): boolean | null {
  const text = String(raw);
  if (!text.includes("\"presence\"")) return null;
  try {
    const message = JSON.parse(text) as { type?: unknown; active?: unknown };
    return message?.type === "presence" ? message.active === true : null;
  } catch {
    return null;
  }
}

type Client = ServerWebSocket<SocketData>;

/**
 * What Bun.serve admits before a route runs (64 MiB). The ~55.9 MB body of a 40 MiB file is under it,
 * so the attachment route answers it with its JSON reason. The browser refuses a file over
 * MAX_ATTACHMENT_BYTES before it uploads (src/lib/api.ts), so only a non-browser client that sends
 * more than this can still see Bun's own empty 413.
 */
const BUN_BODY_CEILING = 64 * 1024 * 1024;

/**
 * One live PTY per pane, shared by every client watching that pane.
 *
 * The terminal is a real `herdr terminal attach` on a PTY rather than repeated
 * `pane.read` snapshots, so the browser receives an actual byte stream: xterm.js
 * keeps screen state and selection, while herdr owns scrollback.
 */
interface PaneAttachment {
  ready: boolean;
  pty: PtySession | MirrorSession;
  /** set when herdr cannot attach here: `pty` repaints the pane's screen (server/mirror.ts), on the pane's own grid */
  mirror?: MirrorSession;
  clients: Set<Client>;
  /** the pty's current grid: interact clients set it, observe clients adopt it */
  cols: number;
  rows: number;
  /** each interact client's own grid while it shows the terminal, the latest last (`release-size` hands the pty to it) */
  grids: Map<Client, { cols: number; rows: number }>;
  /** the client whose grid the pty took last: only its release may hand the pty on */
  driver?: Client;
  /** bounded tail so a client joining late still sees the current screen */
  replay: ReplayBuffer;
  /** when each client without ACKs (no OutputWindow) became blocked on its transport queue */
  stalled: Map<Client, number>;
  /** another web bridge holds herdr's one attach slot for this terminal: waiting for it to let go */
  held?: boolean;
  /** the next held or read-race retry; takeover and close both cancel it */
  retry?: ReturnType<typeof setTimeout>;
  /** a held terminal's next try takes the slot from the other bridge for this client (`take-over`); a pty attachment only */
  takeOver?: (client: Client) => void;
  /** the next look for the terminal a pane lives on after herdr ended its attach; a closed attachment cancels it */
  relookup?: ReturnType<typeof setTimeout>;
  /**
   * A company mirror's input generation: it moves on when herdr stops answering for the pane and
   * again when the pane comes back, so typing, keys and secrets that waited across a herdr restart
   * never reach the terminal the restored pane runs now.
   */
  generation: number;
}

function send(client: Client, message: ServerMessage): number {
  if (client.data.closing) return 0;
  try {
    const encoded = JSON.stringify(message);
    // Include JSON escaping in the transport budget, before Bun could drop a
    // frame at its own cap. An overload close is explicit and never auto-replayed.
    if (client.getBufferedAmount() + Buffer.byteLength(encoded) > OUTPUT_HARD_BYTES) {
      client.close(OUTPUT_STALLED_CLOSE_CODE, "terminal output transport stalled");
      return 0;
    }
    // -1 means ALREADY queued. Never retry that frame, or terminal bytes repeat.
    const result = client.send(encoded);
    if (result === 0) client.close(OUTPUT_STALLED_CLOSE_CODE, "output delivery failed");
    return result;
  } catch {
    /* client vanished mid-send */
    return 0;
  }
}

export interface ServerInstance {
  port: number;
  hostname: string;
  statusReady: Promise<void>;
  alertsSettled: () => Promise<void>;
  stop: () => void;
}

export function createServer(
  options: {
    port?: number;
    hostname?: string;
    token?: string;
    /** where VAPID keys and push subscriptions persist; tests pass a temp dir */
    stateDir?: string;
    /** the PC's own Tailscale login, for the identity check; tests set it, otherwise `tailscale status` says */
    tailscaleOwner?: string | null;
    /** the operator declares `tailscale serve` as this install's only ingress; HERDR_WEB_TAILSCALE_SERVE_ONLY=1 says the same */
    tailscaleServeOnly?: boolean;
    /** the tailnet identity behind the access check; unset, the tailscale CLI says. Tests pass one with their own status reader. */
    tailnet?: TailnetIdentitySource;
    /** Native Codex store; defaults to CODEX_HOME. Tests use an isolated store. */
    codexHome?: string;
    grokHome?: string;
    /** OpenCode's database; defaults to where OpenCode finds it (OPENCODE_DB, XDG_DATA_HOME). Tests use an isolated store. */
    opencodeDb?: string;
    /** Native Devin store; tests pass an isolated SQLite database. */
    devinDbPath?: string;
    /** Native Hermes store; pane process HERMES_HOME wins when this is unset. Tests use an isolated store. */
    hermesHome?: string;
    updates?: UpdateService;
    /** updates herdr itself (server/herdr-update.ts); unset, the app offers no herdr update. Tests pass one that runs a stand-in herdr. */
    herdrUpdate?: HerdrUpdater;
    /** a public address through Portal (server/portal.ts); unset, the app offers none. Tests pass one that runs a stand-in portal. */
    portal?: PortalService;
    /** anonymous install and update counts (server/telemetry.ts); unset, the server sends none and answers 404. Only the real entrypoint passes one. */
    telemetry?: Telemetry;
    /** plan limits of the AI subscriptions signed in here; tests pass one without real sign-ins */
    usage?: UsageService;
    /** voice input's key, provider and models; tests pass one with their own env and fetch */
    voice?: VoiceService;
    machines?: boolean;
    /** Read-only saved profiles from the local herdr client; tests supply their own catalog. */
    herdrProfiles?: () => Promise<HerdrMachineProfile[]>;
    registerBridge?: boolean;
    /** PLUGIN_ACTION_WAIT_MS; a test shortens it to see a run that outlasts the wait */
    pluginActionWaitMs?: number;
    /** SUBMIT_DEADLINE_MS; tests shorten it */
    submitDeadlineMs?: number;
    /** SUBMIT_DELAY_MS; a test lengthens it to hold a second message behind the first */
    submitDelayMs?: number;
    /** How long a queued send waits for a confirmed new turn to start; tests shorten it. */
    pendingStartTimeoutMs?: number;
    /** how long a push alert waits for the pane to change first (server/push.ts); tests send at once */
    alertTiming?: Partial<AlertTiming>;
    /** accept plain-http loopback push endpoints (server/push.ts); only tests delivering to push.fake.ts set it */
    pushLoopbackHttp?: boolean;
    /** how long a turn's end is held for its background work (server/background-wait.ts); tests shorten it */
    backgroundWait?: { grace: number; limit: number };
    /** Clock for background holds and alert turn durations; tests advance it explicitly. */
    statusNow?: () => number;
    /** ATTACH_RETRY_FOR_MS; tests shorten it */
    attachRetryForMs?: number;
    /** ATTACH_HELD_RETRY_MS; tests shorten it */
    attachHeldRetryMs?: number;
    /** ATTACH_RELOOKUP_FOR_MS; tests shorten it */
    attachRelookupForMs?: number;
    /** MIRROR_RESTORE_WAIT_MS; tests shorten it */
    mirrorRestoreWaitMs?: number;
    /** ATTACH_HOLD_MS; a test lengthens it so an attach's exit always comes before its hold ends */
    attachHoldMs?: number;
    /** whether herdr can `terminal attach`; unset, its ping says, and this runtime's PTY sidecar has to be runnable. Tests give a Windows herdr's answer, at once or as late as a ping's. */
    terminalAttach?: boolean | (() => Promise<boolean>);
    /** whether this runtime can run the PTY sidecar; unset, server/pty/sidecar.ts says. Tests give a runtime without Node or node-pty, while herdr keeps its own answer. */
    sidecar?: boolean;
    companyLaunchToken?: string;
    companySessionMs?: number;
  } = {},
): ServerInstance {
  const companyMode = localOnly();
  const hostname = options.hostname ?? process.env["HOST"] ?? "127.0.0.1";
  if (companyMode) {
    requireLocalBind(hostname);
    requireLocalSocket(herdrSocketPath());
  }
  const stateDir = options.stateDir ?? (companyMode ? companyStateDir() : defaultStateDir());
  const configuredToken = companyMode && !process.argv.includes("--allow-company-token")
    ? ""
    : options.token ?? process.env["HERDR_WEB_TOKEN"] ?? "";
  const token = companyMode ? companyToken(stateDir, configuredToken) : configuredToken;
  const companyAuth = companyMode ? new CompanyAuth(token, options.companyLaunchToken, options.companySessionMs) : undefined;
  const portal = companyMode ? undefined : options.portal;
  const attachments = new Map<string, PaneAttachment>();
  /** whether this bridge can `terminal attach`: herdr is asked once, and the PTY sidecar has to be runnable here (server/pty/sidecar.ts) */
  /** whether the sidecar can run, settled as the server starts so that attach, /api/health and /api/bridge tell one answer; a forced answer (tests) stands in for it */
  const sidecar = options.sidecar ?? (companyMode && process.platform === "win32" ? false : options.terminalAttach === undefined ? sidecarAvailable() : options.terminalAttach !== false);
  let terminalAttachKnown: boolean | null = typeof options.terminalAttach === "boolean" ? options.terminalAttach : null;
  const terminalAttach = async (): Promise<boolean> => {
    if (terminalAttachKnown === null) {
      terminalAttachKnown = typeof options.terminalAttach === "function" ? await options.terminalAttach() : attachableIdentity(await ping(), sidecar).terminal_attach !== false;
    }
    return terminalAttachKnown;
  };
  const retryFor = options.attachRetryForMs ?? ATTACH_RETRY_FOR_MS;
  const heldRetry = options.attachHeldRetryMs ?? ATTACH_HELD_RETRY_MS;
  const relookupFor = options.attachRelookupForMs ?? ATTACH_RELOOKUP_FOR_MS;
  const holdFor = options.attachHoldMs ?? ATTACH_HOLD_MS;
  /** attachments still resolving their terminal, so concurrent attaches share one pty */
  const pendingAttachments = new Map<string, Promise<PaneAttachment>>();
  // herdr releases its exclusive attach slot only after the old process exits.
  const retiringAttachments = new Map<string, Promise<void>>();
  const clients = new Set<Client>();
  /** connections whose page is in use (`presence`), relayed ones included: while any is, no web push goes out */
  const present = new Set<Client>();
  type PendingLease = { attachment: PaneAttachment; pty: PtySession | MirrorSession; authority: object };
  const pendingAuthorities = new WeakMap<Client, Map<string, object>>();
  type PendingItem = PendingRecord<Client, PendingLease>;
  const pending = new PendingInputs<Client, PendingLease>((owner, paneId, messages, removed) => {
    send(owner, { type: "pending-messages", pane_id: paneId, messages, ...(removed ? { removed } : {}) });
  }, Date.now, options.pendingStartTimeoutMs);
  const pendingDrains = new Set<string>();
  type SubmitReply = { ok: boolean; pending?: PendingMessage; code?: string; message?: string };
  const pendingRequests = new WeakMap<Client, PendingRequestBook<SubmitReply>>();
  // the last input_draft refusal per pane: its named draft (Clear it and send), or none (Send anyway)
  const draftConfirmations = new WeakMap<Client, Map<string, { draft: string | null; identity: PendingIdentity; box?: string | null }>>();
  let stopped = false;
  const conversations = new ConversationMonitor((paneId, signature) => {
    for (const client of clients) {
      if (!client.data.closing && client.readyState === WebSocket.OPEN && client.data.attached.has(paneId) && client.data.conversationInterests.has(paneId)) {
        send(client, { type: "conversation-changed", pane_id: paneId, signature });
      }
    }
  }, options.codexHome, options.devinDbPath, options.opencodeDb, options.hermesHome, options.grokHome);

  function releaseConversation(paneId: string): void {
    for (const client of clients) {
      if (!client.data.closing && client.readyState === WebSocket.OPEN && client.data.attached.has(paneId) && client.data.conversationInterests.has(paneId)) return;
    }
    conversations.unwatch(paneId);
  }
  /** each pane's input while a composer message is in flight, one step after another */
  const paneQueues = new Map<string, Promise<unknown>>();
  /** when each pane last got keystrokes through its attach pty */
  const lastTyped = new Map<string, number>();
  /** panes whose last pty keystroke ended in an ESC, which herdr holds ~150ms: a key waits TYPED_SETTLE_MS there */
  const typedEscape = new Set<string>();
  /** per pane, the WS keys still waiting at the tail of the pane's queue: later keys of the same sender join them */
  const waitingKeys = new Map<string, { keys: string[]; client: unknown; origin: unknown; pty: unknown; claim: unknown; roles: number; generation: number | undefined; run: Promise<unknown> | null; sent: boolean }>();
  /** paired devices (server/devices.ts) and the PC's Tailscale login: the two ways in besides the token and this PC itself */
  const devices = companyMode ? null : new DeviceStore(stateDir);
  const preferences = new PreferenceStore(stateDir);
  const usage = companyMode ? null : options.usage ?? new UsageService();
  const voice = companyMode ? null : options.voice ?? new VoiceService({ stateDir, env: process.env, fetch });
  /** a login named here is taken as it is: a tagged node has none of its own to read (HERDR_WEB_TAILSCALE_OWNER) */
  const namedOwner = options.tailscaleOwner !== undefined ? options.tailscaleOwner : process.env["HERDR_WEB_TAILSCALE_OWNER"]?.trim() || undefined;
  const tailnet = companyMode ? null : options.tailnet ?? new TailnetIdentitySource();
  const identityOf = async (grantPath: boolean, host: string | null) => {
    if (tailnet === null) return { owner: null, soleLogin: null, dnsName: null, tailnetIp: null, tagged: false };
    if (namedOwner !== undefined) return { ...(grantPath ? await tailnet.freshIdentity(host) : { soleLogin: null, dnsName: null, tailnetIp: null }), owner: namedOwner, tagged: false };
    return grantPath ? tailnet.freshIdentity(host) : tailnet.identity();
  };
  identityOf(false, null);
  const serveOnly = !companyMode && (options.tailscaleServeOnly ?? process.env["HERDR_WEB_TAILSCALE_SERVE_ONLY"] === "1");

  /**
   * Runs `task` after everything queued for the pane. While a composer message is in
   * flight, the pane's other input (keystrokes, keys, prompt answers) waits behind it:
   * a Stop tapped right after Send must not land between the text and its Enter.
   */
  function serialize<T>(paneId: string, task: () => T | Promise<T>): Promise<T> {
    const run = (paneQueues.get(paneId) ?? Promise.resolve()).catch(() => {}).then(task);
    paneQueues.set(paneId, run);
    run.catch(() => {}).finally(() => { if (paneQueues.get(paneId) === run) paneQueues.delete(paneId); });
    return run;
  }

  /**
   * Waits until input sent through herdr's RPC can no longer overtake the pane's last pty keystroke
   * still on its way through the sidecar and the attach: KEY_SETTLE_MS after it, or TYPED_SETTLE_MS
   * when it ended in an ESC herdr may still be holding.
   */
  async function settleAfterTyping(paneId: string): Promise<void> {
    const settle = typedEscape.has(paneId) ? TYPED_SETTLE_MS : KEY_SETTLE_MS;
    const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
    if (typed < settle) await Bun.sleep(settle - typed);
  }

  /**
   * Types a composer message and submits it, with its own Enter after the text: arriving
   * in the same chunk as the paste, a TUI still busy with it (turning an image path into
   * an attachment, redrawing after the phone keyboard closed) could take it for a newline
   * and leave the message unsent in its input box. Done here rather than in the browser,
   * the gap survives a jittery connection and the Enter still goes when the phone locks.
   *
   * Agent chat uses a bracketed paste and waits 300ms before Enter. It checks for
   * a blocking question first, except Codex's collapsed queue. Company mode sends
   * the steps separately so it can recheck the session. A pane without an agent
   * in front gets `payload`, shaped for its own paste mode,
   * through send_text, then Enter SUBMIT_DELAY_MS later; both return once the pane has
   * the bytes, so the pane sees the whole gap.
   */
  /**
   * A message whose last word is an `@file` mention leaves the agent's file suggestions open over
   * it, and the Enter after the paste takes the suggestion instead of sending: the message stays in
   * the input box (Claude Code 2.1.295, #404). A space after the mention closes them first; a
   * payload already in bracketed-paste markers gets it inside them.
   */
  const closeMention = (text: string): string => {
    const open = text.startsWith("\u001b[200~") ? "\u001b[200~" : "";
    const close = open && text.endsWith("\u001b[201~") ? "\u001b[201~" : "";
    const body = text.slice(open.length, text.length - close.length);
    return /(?:^|\s)@\S+$/.test(body) ? `${open}${body} ${close}` : text;
  };

  /**
   * `clearDraft`: the draft an input_draft refusal named, which the user asked to clear and send
   * over. It goes only while the box still holds exactly that, and the message only once the box
   * reads empty.
   * `sendAnyway`: the user saw the box a refusal naming no draft showed and chose to send: only into
   * the Claude terminal and session that refusal was for (`confirmation` with no draft), and only while
   * the box still shows what they saw or reads empty.
   */
  async function submitText(paneId: string, text: string, payload: string, arrivedAt: number, fromTerminal = false, authorize: () => void = () => {},
    clearDraft?: string, confirmation?: { draft: string | null; identity: PendingIdentity; box?: string | null }, sendAnyway = false): Promise<void> {
    let clearedDraft = false;
    let companyAgentPaste: string | undefined;
    let companyPane: HerdrPane | undefined;
    let companyPasted = false;
    const inTime = (reserve = 0): void => {
      authorize();
      if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS) - reserve) {
        throw new HerdrError("submit_timeout", "the message waited too long behind earlier input; nothing was typed");
      }
    };
    const allowed = (): boolean => {
      try { inTime(); return true; } catch { return false; }
    };
    authorize();
    const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
    if (typed < TYPED_SETTLE_MS) await Bun.sleep(TYPED_SETTLE_MS - typed);
    lastTyped.delete(paneId);
    inTime();
    // the terminal's input line stands in for the keyboard: it types what the user wrote, an
    // answer into an open menu included, where agent.prompt would refuse
    try {
      if (!fromTerminal) {
        const pane = await paneGet(paneId).catch((error: unknown) => {
          if (error instanceof HerdrError && error.code === "pane_not_found") return undefined;
          throw error;
        });
        inTime();
        const identity = pane ? pendingIdentity(pane) : null;
        if (companyMode && pane && !identity?.agent) throw new HerdrError("agent_not_ready", COMPANY_CHAT_NOT_READY);
        if (companyMode && pane && identity?.agent === "claude") await requireCompanyChatInput(pane);
        const sameClaude = (current: PendingIdentity | null): boolean => current?.agent === "claude"
          && confirmation !== undefined && confirmation.draft === clearDraft
          && current.terminalId === confirmation.identity.terminalId && current.session === confirmation.identity.session;
        if (clearDraft !== undefined && !sameClaude(identity)) {
          throw new HerdrError("pending_target_changed", "The named draft's Claude terminal or session changed; nothing was cleared or sent");
        }
        if (sendAnyway && !(identity?.agent === "claude" && confirmation !== undefined && confirmation.draft === null
          && identity.terminalId === confirmation.identity.terminalId && identity.session === confirmation.identity.session)) {
          throw new HerdrError("pending_target_changed", "The refused message's Claude terminal or session changed, or nothing was refused; nothing was sent");
        }
        if (sendAnyway) {
          // only over the box the user was shown: anything typed there since is refused again, and shown
          const reads = await claudeBoxReads(paneId);
          inTime();
          const box = claudeInputBoxContent(reads[0]);
          // a box that cannot be read whole cannot be compared: it is refused, and offers no send anyway
          if (claudeInputDraft(...reads) && (box === null || box !== confirmation!.box)) throw new InputDraftError(claudeClearableDraft(...reads), identity ?? undefined, box);
          // the reads waited on herdr: the pane may hold another Claude by now, checked again right before the write
          const now = pendingIdentity(await paneGet(paneId));
          inTime();
          if (now.agent !== "claude" || now.terminalId !== confirmation!.identity.terminalId || now.session !== confirmation!.identity.session) {
            throw new HerdrError("pending_target_changed", "The refused message's Claude terminal or session changed; nothing was sent");
          }
        }
        if ((pane?.agent ?? pane?.agent_session?.agent) === "claude" && !sendAnyway) {
          if (clearDraft === undefined) {
            try {
              await freeClaudeBox(paneId, pane?.agent_status === "working", authorize, arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS));
            } catch (error) {
              if (error instanceof InputDraftError) throw new InputDraftError(error.draft, identity ?? undefined, error.box);
              throw error;
            }
          }
          let reads = await claudeBoxReads(paneId);
          inTime();
          // reads the pane's state first, then the screen the checks and the caller use, so a prompt
          // that opens while the state is read is on that screen
          const clearScreenReady = async (): Promise<void> => {
            const current = await paneGet(paneId);
            if (clearDraft !== undefined && !sameClaude(pendingIdentity(current))) {
              throw new HerdrError("pending_target_changed", "The named draft's Claude terminal or session changed; nothing was cleared or sent");
            }
            reads = await claudeBoxReads(paneId);
            if (secretPrompt(reads[0], attachments.get(paneId)?.cols) !== null
              || parseInteractivePrompt("claude", reads[0], null, true, [], heldCandidate(paneId)) !== null
              || modelListWaits("claude", reads[0]) || current.agent_status === "blocked") {
              throw new HerdrError("agent_blocked", "The terminal is waiting for an answer; its draft was not cleared");
            }
            if (!["working", "idle", "done"].includes(current.agent_status)) {
              throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
            }
            if (companyMode) await requireCompanyChatInput(current, reads[0]);
          };
          if (clearDraft !== undefined) await clearScreenReady();
          if (claudeInputDraft(...reads)) {
            // only the draft the user was shown goes, never what has since replaced it
            const draft = claudeClearableDraft(...reads);
            if (clearDraft === undefined || draft !== clearDraft) throw new InputDraftError(draft, identity ?? undefined, clearDraft === undefined ? claudeInputBoxContent(reads[0]) : null);
            const reserve = DRAFT_CLEAR_WAIT_MS + 500;
            inTime(reserve);
            // A confirmation names the earlier draft, not text typed while it was inspected.
            await clearScreenReady();
            inTime(reserve);
            const currentDraft = claudeClearableDraft(...reads);
            if (currentDraft !== clearDraft) throw new InputDraftError(currentDraft, identity ?? undefined);
            // The final draft comparison and clearing keys are not atomic (herdr has no compare-and-clear),
            // so terminal text another client types moments after the user's explicit "Clear it and send"
            // click can also be cleared.
            // Connecting to herdr also yields: check the budget and authority again at the write.
            const allowed = (): boolean => {
              try { inTime(reserve); clearedDraft = true; return true; } catch { return false; }
            };
            try {
              await paneSendKeys(paneId, CLAUDE_CLEAR_INPUT_KEYS, undefined, allowed);
            } catch (error) {
              if (error instanceof HerdrError && error.code === "cancelled") inTime(reserve);
              throw error;
            }
            clearedDraft = true;
            for (const deadline = Date.now() + DRAFT_CLEAR_WAIT_MS; await clearScreenReady(), claudeInputDraft(...reads);) {
              if (Date.now() >= deadline) throw new InputDraftError(claudeClearableDraft(...reads));
              await Bun.sleep(DRAFT_CLEAR_POLL_MS);
            }
            await clearScreenReady();
            if (!claudeInputEmpty(...reads)) throw new InputDraftError(null);
            inTime();
          }
          if (clearDraft !== undefined && !claudeInputEmpty(...reads)) throw new InputDraftError(null);
        }
        // a clear request or send anyway reached a Hermes pane only to be refused above: both are Claude's
        if ((pane?.agent ?? pane?.agent_session?.agent) === "hermes") {
          await freeHermesInput(paneId, identity ?? undefined);
          inTime();
        }
        if (companyMode) {
          // agent.prompt pastes and presses Enter inside herdr. Keep both writes in
          // the bridge so a revoked login cannot authorize a delayed Enter.
          const current = pane ? await paneGet(paneId) : undefined;
          if (current && (current.terminal_id !== pane?.terminal_id || current.agent !== pane?.agent
            || pendingIdentity(current).session !== identity?.session)) {
            throw new HerdrError("pending_target_changed", "The agent changed while preparing the message");
          }
          companyPane = current;
          if (current?.agent || current?.agent_session?.agent) {
            if (current.agent_status === "blocked" && !await blockedOnlyByCodexQueue(paneId)) {
              throw new HerdrError("agent_blocked", "The terminal is waiting for an answer");
            }
            if (!["idle", "working", "done", "blocked"].includes(current.agent_status)) {
              throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
            }
            const body = closeMention(text).replace(/\r\n?/g, "\n");
            if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(body)) {
              throw new HerdrError("invalid_submit_text", "Chat text contains terminal control characters");
            }
            companyAgentPaste = `\u001b[200~${body}\u001b[201~`;
          }
        } else {
          try {
            await agentPrompt(paneId, closeMention(text));
            noteSubmitted(paneId, text);
            return;
          } catch (error) {
            if (!(error instanceof HerdrError)) throw error;
            if (clearDraft !== undefined || sendAnyway) throw error;
            const queuedOnly = error.code === "agent_blocked" && await blockedOnlyByCodexQueue(paneId);
            if (error.code !== "agent_not_found" && error.code !== "agent_not_ready" && !queuedOnly) throw error;
          }
        }
      }
      inTime();
      // a mirrored pane's browser never learned the program's paste mode, so `payload` came as bare
      // lines: several of them are shaped here as the same block typed into the mirror is. herdr is
      // asked only for such a block, so a one-line message never waits on it.
      const shaped = companyAgentPaste ?? await mirrorInput(closeMention(payload), async () => await terminalAttach() ? null : (await paneContext(paneId)).agent);
      if (companyMode && fromTerminal) companyPane = await paneGet(paneId);
      const beforePaste = companyPane;
      if (companyMode && !beforePaste?.terminal_id) throw new HerdrError("pane_not_found", "The target terminal could not be confirmed");
      if (beforePaste && !fromTerminal) await requireCompanyChatInput(beforePaste);
      inTime();
      if (!companyMode || fromTerminal || text.trim() !== "") {
        await paneSendText(paneId, shaped, undefined, companyMode ? allowed : undefined);
        companyPasted = companyMode;
        await Bun.sleep(options.submitDelayMs ?? (companyAgentPaste === undefined ? SUBMIT_DELAY_MS : AGENT_SUBMIT_DELAY_MS));
      }
      authorize();
      if (beforePaste) {
        const current = await paneGet(paneId);
        assertCompanyInputTarget(beforePaste, current);
        if (!fromTerminal && current.agent_status === "blocked") {
          if (!await blockedOnlyByCodexQueue(paneId)) throw new HerdrError("agent_blocked", "The terminal is waiting for an answer");
          assertCompanyInputTarget(beforePaste, await paneGet(paneId));
        }
        if (!fromTerminal) await requireCompanyChatInput(current, undefined, { afterPaste: companyPasted });
        inTime();
      }
      await paneSendKeys(paneId, ["Enter"], undefined, companyMode ? allowed : undefined);
      noteSubmitted(paneId, text);
    } catch (error) {
      if (companyPasted) throw new HerdrError("submit_changed", COMPANY_SUBMIT_CHANGED);
      if (clearedDraft) {
        throw new HerdrError("submit_partial", "Claude Code's terminal draft was cleared or may have changed, but sending was not confirmed. Your chat text stayed here. Check the terminal before sending again.");
      }
      throw error;
    }
  }

  const companySessionActive = (id: string | undefined): boolean => !companyAuth || companyAuth.session(id) !== undefined;
  const companySendGuard = (id: string | undefined): (() => boolean) | undefined =>
    companyAuth ? () => companySessionActive(id) : undefined;

  /** authorizeSocket as a test: may this connection type now? */
  const mayType = (client: Client): boolean => clients.has(client) && !client.data.closing && !client.data.revoked
    && !client.data.readOnly && client.data.mode !== "observe" && companySessionActive(client.data.companySession);

  function authorizeSocket(client: Client): void {
    if (!companySessionActive(client.data.companySession) || (companyMode && client.data.closing)) {
      throw new HerdrError("session_ended", "The company session ended");
    }
    if (client.data.revoked) throw new HerdrError("device_revoked", "this device's access was revoked");
    if (client.data.readOnly || client.data.mode === "observe") throw new HerdrError("read_only", "this connection can only watch");
  }

  /** Is this pane's agent Codex, blocked only by questions waiting collapsed in its queue (codexQuestionsCollapsed)? */
  async function blockedOnlyByCodexQueue(paneId: string): Promise<boolean> {
    const pane = await paneGet(paneId).catch((error: unknown) => {
      if (error instanceof HerdrError && error.code === "pane_not_found") return undefined;
      throw error;
    });
    if ((pane?.agent ?? pane?.agent_session?.agent) !== "codex") return false;
    // A collapsed queue in scrollback must not bypass an approval on the live screen.
    return codexQuestionsCollapsed((await paneRead({ paneId, source: "detection", format: "text" })).text);
  }

  const pendingIdentity = (pane: HerdrPane): PendingIdentity => ({
    agent: pane.agent ?? pane.agent_session?.agent ?? null, terminalId: pane.terminal_id,
    session: pane.agent_session ? `${pane.agent_session.kind}:${pane.agent_session.source}:${pane.agent_session.value}` : null,
  });
  /**
   * The company chat writes only into an agent's live input box on the same pane, terminal and
   * agent session. `afterPaste`: the check before Enter, over the chat's own paste. `stop`: the
   * composer's Stop, a lone Esc that no shell runs, checks the target and an open question only.
   */
  async function requireCompanyChatInput(pane: HerdrPane, screen?: string, check: { afterPaste?: boolean; stop?: boolean } = {}): Promise<void> {
    const agent = pendingIdentity(pane).agent;
    const notReady = () => new HerdrError("agent_not_ready", COMPANY_CHAT_NOT_READY);
    if (!agent) throw notReady();
    const text = screen ?? (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text;
    if (!check.stop && !companyChatInputVisible(agent, text, { afterPaste: check.afterPaste === true })) throw notReady();
    // a Stop on an agent waiting for an answer it cannot be shown would dismiss the question
    if (check.stop && pane.agent_status === "blocked" && !await blockedOnlyByCodexQueue(pane.pane_id)) {
      throw new HerdrError("agent_blocked", "The terminal is waiting for an answer");
    }
    if (secretPrompt(text, attachments.get(pane.pane_id)?.cols) !== null
      || parseInteractivePrompt(agent, text) !== null || modelListWaits(agent, text)) {
      throw new HerdrError("agent_blocked", "The terminal is waiting for an answer");
    }
    assertCompanyInputTarget(pane, await paneGet(pane.pane_id));
  }
  function assertCompanyInputTarget(before: HerdrPane, after: HerdrPane | undefined): void {
    if (!before.terminal_id || !after?.terminal_id || before.pane_id !== after.pane_id) {
      throw new HerdrError("pending_target_changed", "The target terminal could not be confirmed");
    }
    const expected = pendingIdentity(before);
    const current = pendingIdentity(after);
    if (expected.terminalId !== current.terminalId || expected.agent !== current.agent || expected.session !== current.session) {
      throw new HerdrError("pending_target_changed", "The terminal or agent session changed");
    }
    if (before.agent_status !== "blocked" && after.agent_status === "blocked") {
      throw new HerdrError("agent_blocked", "The terminal is waiting for an answer");
    }
    if (!["idle", "working", "done", "blocked"].includes(after.agent_status) && !(current.agent === null && after.agent_status === "unknown")) {
      throw new HerdrError("agent_not_ready", "The terminal's current input state is not known");
    }
  }
  const pendingText = (text: string): string => {
    const normalized = text.replace(/[\r\n]+$/, "").replace(/\r\n?/g, "\n");
    if (!normalized.trim() || normalized.length > 20_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(normalized)) {
      throw new HerdrError("invalid_submit_text", "A pending chat message must be nonempty text, at most 20000 characters, without terminal control characters");
    }
    return normalized;
  };
  function pendingLease(owner: Client, paneId: string): PendingLease {
    const attachment = attachments.get(paneId);
    if (!attachment) throw new HerdrError("input_not_ready", "The pane is not attached and ready");
    let authorities = pendingAuthorities.get(owner);
    if (!authorities) { authorities = new Map(); pendingAuthorities.set(owner, authorities); }
    let authority = authorities.get(paneId);
    if (!authority) { authority = {}; authorities.set(paneId, authority); }
    const lease = { attachment, pty: attachment.pty, authority };
    authorizePending(owner, paneId, lease);
    return lease;
  }
  // Losing authority cancels already-running checks too. Rejoining the same shared
  // attachment or returning to interact must never revive a captured lease.
  function holdPending(owner: Client, paneId?: string): void {
    if (paneId === undefined) pendingAuthorities.delete(owner);
    else pendingAuthorities.get(owner)?.delete(paneId);
    pending.hold(owner, paneId);
  }
  function holdPendingPane(paneId: string, fault: { code: string; message: string }): void {
    for (const owner of clients) pendingAuthorities.get(owner)?.delete(paneId);
    pending.holdPane(paneId, fault);
  }
  function authorizePending(owner: Client, paneId: string, lease: PendingLease): void {
    authorizeSocket(owner);
    if (!clients.has(owner) || owner.data.closing) throw new HerdrError("disconnected", "The pending message's connection closed");
    if (pendingAuthorities.get(owner)?.get(paneId) !== lease.authority) throw new HerdrError("pending_lease_lost", "The pending message's authority changed; review it before sending again");
    const attachment = attachments.get(paneId);
    if (attachment?.held) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
    if (attachment !== lease.attachment || attachment.pty !== lease.pty || !owner.data.attached.has(paneId)
      || !attachment.clients.has(owner) || !attachment.ready) throw new HerdrError("input_not_ready", "The pending message's pane connection changed");
  }
  async function pendingContext(owner: Client, paneId: string, lease: PendingLease, identity?: PendingIdentity, pasted = false): Promise<{ pane: HerdrPane; identity: PendingIdentity; working: boolean; screen: string }> {
    authorizePending(owner, paneId, lease);
    // The same normalized snapshot the client sees includes a known Codex finish that
    // herdr reports as unknown. Nothing is inferred from a bare unknown state.
    const pane = (await clientSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
    if (!pane) throw new HerdrError("pane_not_found", `pane ${paneId} not found`);
    const info = await paneProcessInfo(paneId);
    const pid = info?.foreground_processes?.[0]?.pid ?? null;
    const current: PendingIdentity = {
      ...pendingIdentity(pane), processPid: pid, processBirth: pid === null ? null : processStartedAt(pid),
      omoSession: omo.sessionOf(paneId)?.sessionId ?? null,
    };
    if (identity && !samePendingIdentity(identity, current)) {
      throw new HerdrError("pending_target_changed", "The pane's terminal or agent session changed; review the message before sending it again");
    }
    if (identity) {
      // Keep newly learned parts so a replacement before Enter is checked against them too.
      identity.session ??= current.session;
      identity.processPid ??= current.processPid;
      identity.processBirth ??= current.processBirth;
      identity.omoSession ??= current.omoSession;
    }
    // the live screen, not the viewport: a pane scrolled into its history still draws its next
    // menu or password prompt at the bottom (server/prompt.ts liveScreen)
    const screen = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (secretPrompt(screen, lease.attachment.cols) !== null) {
      throw new HerdrError("agent_blocked", "The terminal is waiting for masked input; answer it with the secret-input form first");
    }
    const collapsed = current.agent === "codex" && codexQuestionsCollapsed(screen);
    // a message Claude Code holds for its invisible characters is a card to answer first, also once its hint has gone.
    // Not so with this delivery's own paste in the box (`pasted`), which the check before the paste found
    // free of a held message: the same words as the message noted before would be taken for that one,
    // and so would any paste under a hint left up from it (typing does not take Claude's hint down)
    const held = !pasted && current.agent === "claude" ? heldCandidate(paneId) : null;
    const prompt = current.agent ? parseInteractivePrompt(current.agent, screen, null, true, [], held) : null;
    // as the card's own reader decides it: Claude's grey text under a hint left behind is no held message
    const waits = prompt !== null && !(pasted && isClaudeHeld(prompt)) && !(await claudeHeldIsGrey(paneId, prompt));
    if (current.agent && (waits || modelListWaits(current.agent, screen) || (pane.agent_status === "blocked" && !collapsed))) {
      throw new HerdrError("agent_blocked", "The agent is waiting for an answer in the terminal");
    }
    if (current.agent && !["working", "idle", "done"].includes(pane.agent_status) && !collapsed) {
      throw new HerdrError("agent_not_ready", "The agent's current input state is not known");
    }
    authorizePending(owner, paneId, lease);
    return { pane, identity: current, working: current.agent !== null && (pane.agent_status === "working" || collapsed), screen };
  }
  const pendingFault = (error: unknown) => ({
    code: error instanceof HerdrError || error instanceof PendingInputError ? error.code : "submit_failed",
    message: error instanceof Error ? error.message : String(error),
  });
  /**
   * The live screen for claudeInputDraft, and the viewport's colors when viewportShowsLive verifies
   * they show it. Read last, the live screen holds anything typed meanwhile. An empty box (or none)
   * needs no colors.
   */
  /**
   * Hermes' input, refused with input_draft unless hermesInputDraft knows it empty. As claudeBoxReads,
   * the viewport's colors are read only for an input row with text, and count only once
   * viewportShowsLive verifies them; the live read comes last, so text typed meanwhile is in it.
   * Hermes offers nothing to clear from here: the user sends or clears it in the terminal.
   */
  async function freeHermesInput(paneId: string, identity?: PendingIdentity): Promise<void> {
    const before = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (!hermesInputDraft(before, null)) return;
    const scrollBefore = await paneScrollInfo(paneId);
    const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    const scrollAfter = await paneScrollInfo(paneId);
    const live = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (hermesInputDraft(live, viewportShowsLive(scrollBefore, scrollAfter, colors, before, live) ? colors : null)) {
      throw new InputDraftError(null, identity, null, HERMES_INPUT_DRAFT_MESSAGE);
    }
  }

  async function claudeBoxReads(paneId: string): Promise<[string, string | null]> {
    const before = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    if (!claudeInputDraft(before, null)) return [before, null];
    const scrollBefore = await paneScrollInfo(paneId);
    const colors = (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
    const scrollAfter = await paneScrollInfo(paneId);
    const live = (await paneRead({ paneId, source: "detection", format: "text" })).text;
    return [live, viewportShowsLive(scrollBefore, scrollAfter, colors, before, live) ? colors : null];
  }

  /**
   * The box check both chat sends share: a Claude Code input box that is not known to be empty is
   * refused, except the chat's own last message, which Claude puts back as typed text when the send
   * right after it is cancelled. That copy, while the agent is not working, two Esc presses empty
   * again — never Ctrl+C, which would arm "press Ctrl-C again to exit" — then the box is read once
   * more before the send. Every other draft, and a box still not empty after them, refuses as before.
   * `authorize` throws once the sender may no longer send: it is asked before each Esc, and again
   * right before herdr is written to. A send with less than RESTORED_CLEAR_RESERVE_MS left before its
   * `deadline` clears nothing: it would erase the copy, then time out without sending.
   */
  async function freeClaudeBox(paneId: string, working: boolean, authorize: () => void, deadline: number): Promise<void> {
    const allowed = (): boolean => { try { authorize(); return true; } catch { return false; } };
    const [live, colors] = await claudeBoxReads(paneId);
    if (!claudeInputDraft(live, colors)) return;
    if (working || claudeRestoredDraft(live, colors, lastChatSubmitted(paneId)) === null) {
      throw new InputDraftError(claudeClearableDraft(live, colors), undefined, claudeInputBoxContent(live));
    }
    if (deadline - Date.now() < RESTORED_CLEAR_RESERVE_MS) throw new HerdrError("submit_timeout", "Too little time was left to clear Claude Code's input box and send; nothing was typed");
    const before = companyMode ? await paneGet(paneId) : undefined;
    if (before) await requireCompanyChatInput(before, live);
    // the read proved the box holds the copy: a lone Esc on an EMPTY box would open Claude's
    // rewind dialog instead
    authorize();
    await paneSendKeys(paneId, ["esc"], undefined, allowed);
    await Bun.sleep(RESTORED_CLEAR_GAP_MS);
    if (before) await requireCompanyChatInput(before);
    authorize();
    await paneSendKeys(paneId, ["esc"], undefined, allowed);
    await Bun.sleep(RESTORED_CLEAR_SETTLE_MS);
    if (claudeInputDraft(...await claudeBoxReads(paneId))) throw new HerdrError("input_draft", CLAUDE_INPUT_DRAFT_MESSAGE);
  }

  async function dispatchPendingText(owner: Client, paneId: string, text: string, lease: PendingLease, identity: PendingIdentity,
    automatic: boolean, arrivedAt: number, committing: (working: boolean, restarting?: boolean) => void = () => {}, interruptWorkingCodex = false): Promise<SubmitReply> {
    let wrote = false;
    // what the checks below read is older than a status event that arrives while they run
    let mark = pending.mark(paneId);
    try {
      const typed = Date.now() - (lastTyped.get(paneId) ?? 0);
      if (typed < TYPED_SETTLE_MS) await Bun.sleep(TYPED_SETTLE_MS - typed);
      mark = pending.mark(paneId);
      const context = await pendingContext(owner, paneId, lease, identity);
      if (automatic && context.working) {
        pending.observe(paneId, "working", mark);
        throw new HerdrError("pending_wait", "The agent is working again; this message still waits for its next turn");
      }
      if (companyMode && context.identity.agent === "claude") await requireCompanyChatInput(context.pane);
      // a draft typed in the terminal is the user's: the paste would join it and the Enter send both (#609).
      // The box is the live screen's; only the viewport read tells Claude's grey text from a draft. The live
      // read comes after the colors, so text typed between the two is in the box and holds the message.
      if (context.identity.agent === "claude") await freeClaudeBox(paneId, context.working, () => authorizePending(owner, paneId, lease), arrivedAt + (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS));
      else if (context.identity.agent === "hermes") await freeHermesInput(paneId, context.identity);
      const beforePaste = companyMode ? await paneGet(paneId) : undefined;
      if (beforePaste) {
        assertCompanyInputTarget(context.pane, beforePaste);
        await requireCompanyChatInput(beforePaste);
      }
      if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "The pending message waited too long; nothing was typed");
      authorizePending(owner, paneId, lease);
      // asked again right before herdr is written to: its connect is awaited (#666)
      const allowed = (): boolean => {
        try { authorizePending(owner, paneId, lease); return true; } catch { return false; }
      };
      // Pending input is a guarded literal paste + Enter, never Codex's native Tab queue.
      // Keep the final key here so a disconnect, pane switch or new menu can cancel it.
      wrote = true;
      await paneSendText(paneId, `\u001b[200~${closeMention(text)}\u001b[201~`, undefined, allowed).catch((error: unknown) => {
        // a paste the guard refused was never written: the message is unsent, not uncertain
        if (error instanceof HerdrError && error.code === "cancelled") { wrote = false; authorizePending(owner, paneId, lease); }
        throw error;
      });
      await Bun.sleep(options.submitDelayMs ?? SUBMIT_DELAY_MS);
      const beforeEnter = await pendingContext(owner, paneId, lease, identity, true);
      const currentPane = beforePaste ? await paneGet(paneId) : beforeEnter.pane;
      if (beforePaste) {
        assertCompanyInputTarget(beforePaste, currentPane);
        await requireCompanyChatInput(currentPane, undefined, { afterPaste: true });
      }
      const working = beforeEnter.working || currentPane.agent_status === "working";
      if (automatic && working) throw new HerdrError("pending_wait", "The agent started another turn before this queued message could be committed");
      authorizePending(owner, paneId, lease);
      const steering = !automatic && working;
      committing(steering);
      // Claude Code queues what Enter commits during a turn; Ctrl+Enter sends it now (#737). herdr
      // encodes the key as the pane asked, and as a plain CR for a program that asked for nothing.
      await paneSendKeys(paneId, [steering && beforeEnter.identity.agent === "claude" ? "ctrl+enter" : "Enter"], undefined, allowed);
      // the status the panel was read under; a status event since (a finish, an approval) stales the Escape
      let statusAtRead = pending.current(paneId);
      await interruptCodexSteering(interruptWorkingCodex, closeMention(text), { agent: beforeEnter.identity.agent, working, screen: beforeEnter.screen }, {
        read: async () => {
          const current = await pendingContext(owner, paneId, lease, identity, true);
          if (beforePaste) {
            assertCompanyInputTarget(beforePaste, current.pane);
            await requireCompanyChatInput(current.pane);
          }
          statusAtRead = pending.current(paneId);
          return { agent: current.identity.agent, working: current.working, screen: current.screen };
        },
        restarting: () => committing(true, true),
        // herdr has no compare-and-send: the screen can change between this read and the write, so the
        // write is refused when the lease, the deadline or the pane's status moved meanwhile
        escape: (fresh) => paneSendKeys(paneId, ["Escape"], undefined, () => allowed() && fresh() && pending.current(paneId) === statusAtRead),
      });
      noteSubmitted(paneId, text);
      return { ok: true };
    } catch (error) {
      const fault = wrote ? { code: "submit_changed", message: companyMode ? COMPANY_SUBMIT_CHANGED : "Pending-message delivery could not be confirmed. Check the terminal before sending again." } : pendingFault(error);
      if (automatic && !wrote && fault.code === "agent_blocked") pending.observe(paneId, "blocked", mark);
      return { ok: false, ...fault };
    }
  }
  async function dispatchPending(item: PendingItem, automatic: boolean, arrivedAt: number, interruptWorkingCodex = false): Promise<SubmitReply> {
    const reply = await dispatchPendingText(item.owner, item.paneId, item.message.text, item.lease, item.identity,
      automatic, arrivedAt, (working, restarting) => pending.committing(item, working, restarting), interruptWorkingCodex);
    pending.settle(item, reply.ok ? undefined : { code: reply.code!, message: reply.message! }, reply.code === "submit_changed",
      automatic && ["pending_wait", "agent_blocked"].includes(reply.code ?? ""));
    return reply;
  }
  function drainPending(paneId: string): void {
    if (pendingDrains.has(paneId) || pending.next(paneId) === null) return;
    pendingDrains.add(paneId);
    const arrivedAt = Date.now();
    void serialize(paneId, async () => {
      const item = pending.next(paneId);
      if (item && pending.claim(item, true)) await dispatchPending(item, true, arrivedAt);
    }).catch((error) => console.warn("pending message:", pendingFault(error).code)).finally(() => {
      pendingDrains.delete(paneId);
      drainPending(paneId);
    });
  }
  function replayPendingOutcome(owner: Client, paneId: string, id: string): boolean {
    const outcome = pending.outcome(owner, paneId, id);
    if (!outcome) return false;
    send(owner, { type: "pending-messages", pane_id: paneId, messages: pending.list(owner, paneId), removed: [{ id, outcome }] });
    return true;
  }

  function killWatches(client: Client): void {
    for (const watch of client.data.watches.values()) watch.kill();
    client.data.watches.clear();
  }

  function stopSlowClient(client: Client): void {
    if (client.data.closing) return;
    client.data.closing = true;
    killWatches(client);
    pending.close(client);
    clients.delete(client);
    for (const paneId of client.data.attached.keys()) detach(paneId, client);
    client.data.attached.clear();
    client.data.conversationInterests.clear();
    client.data.output.clear();
    client.close(OUTPUT_STALLED_CLOSE_CODE, "terminal output consumer stalled");
  }

  function reconcileOutput(paneId: string): void {
    const attachment = attachments.get(paneId);
    if (!attachment?.pty) return;
    let paused = false;
    for (const client of attachment.clients) {
      const window = client.data.output.get(paneId);
      const buffered = client.getBufferedAmount();
      if (window) {
        // an ACK client: measured by its ACK progress, and a joiner draining its replay never pauses the pty
        const verdict = window.check(buffered);
        if (verdict === "stop") stopSlowClient(client);
        else if (verdict === "pause") paused = true;
        continue;
      }
      // a client without ACKs has only its transport queue to go by
      const blocked = buffered >= OUTPUT_HIGH_BYTES;
      if (!blocked) {
        attachment.stalled.delete(client);
        continue;
      }
      const since = attachment.stalled.get(client) ?? Date.now();
      attachment.stalled.set(client, since);
      if (Date.now() - since >= OUTPUT_STALL_MS || buffered >= OUTPUT_HARD_BYTES) {
        stopSlowClient(client);
      } else {
        paused = true;
      }
    }
    if (attachments.get(paneId) !== attachment) return;
    if (paused) attachment.pty.pause();
    else attachment.pty.resume();
  }

  function sendOutput(client: Client, paneId: string, data: string): void {
    const window = client.data.output.get(paneId);
    const bytes = Buffer.byteLength(data);
    if ((window && window.pending + bytes > OUTPUT_HARD_BYTES) || client.getBufferedAmount() >= OUTPUT_HARD_BYTES) {
      stopSlowClient(client);
      return;
    }
    send(client, {
      type: "pty-data", pane_id: paneId, data,
      ...(window ? { flow: { stream_id: window.id, offset: window.write(bytes, wireBytes(data)) } } : {}),
    });
  }
  const push = companyMode ? null : createPushService({
    stateDir,
    timing: options.alertTiming,
    now: options.statusNow,
    loopbackHttp: options.pushLoopbackHttp === true,
    canDeliver: (id) => id === null || (id === undefined ? !devices?.gated : devices?.has(id) === true),
    inUse: () => present.size > 0,
    lookupTitle: async (paneId) => {
      return paneTitle(await paneGet(paneId));
    },
  });

  /** `done` for agents herdr loses track of (server/completion.ts), kept across restarts */
  const completions = new CompletionTracker(join(stateDir, "completions.json"));
  /** OmO panes get their status from OmO's session files: herdr reports none for them (server/omo-status.ts) */
  const omo = new OmoStatus({
    discover: (panes) => companyMode ? Promise.resolve(new Map()) : omoPanes(panes),
    snapshot: sessionSnapshot,
    onChange: (paneId, derived, background, turn, rest) => omoChanged(paneId, derived, background, turn, rest),
    // herdr called it `claude` or `pi` until now: what it finished under that name is its own
    // a wait another agent left is not OmO's; one OmO held before it was missed a while goes on
    onFound: (paneId, again) => { completions.adopt(paneId, "omo", OMO_ALIASES); if (!again) waits.forget(paneId); },
  });
  const omoSnapshot = () => companyMode ? sessionSnapshot() : readOmoSnapshot(sessionSnapshot, omo);
  /** GJC panes get their status from gjc's own transcript: herdr's `working` can be a provider child's (server/gjc-status.ts) */
  const gjc = createGjcStatus({
    discover: (panes) => companyMode ? Promise.resolve(new Map()) : gjcPanes(panes),
    snapshot: omoSnapshot,
    onChange: (paneId, derived, _background, turn, rest) => gjcChanged(paneId, derived, turn, rest),
    onFound: (paneId) => completions.adopt(paneId, "gjc", []),
  }, omo);
  /** Claude panes whose turn ended while work it started runs in the background (server/background-wait.ts) */
  const waits = new BackgroundWait(options.statusNow ?? Date.now, options.backgroundWait);
  /** the pane whose status event is reading its background work now: that event sends the one frame and alert of it */
  let settling: string | null = null;
  /** Claude panes count the subagents and commands they run as background tasks, read from the session's own files (server/claude-subagents.ts) */
  const claudeAgents = new ClaudeSubagentStatus({
    resolve: claudePaneSession,
    pid: claudePanePid,
    onReset: (paneId) => {
      const held = waits.waiting(paneId);
      waits.reset(paneId);
      claudeAgentsChanged(paneId, 0, 0, null, held);
    },
    onChange: (paneId, running, turnRunning, promptAt) => claudeAgentsChanged(paneId, running, turnRunning, promptAt),
  });
  /** the plan each Claude Code and Codex pane's agent keeps, for the sidebar's progress (server/session-plan.ts) */
  const plans = new SessionPlans({
    claudePath: (paneId) => claudeAgents.sessionOf(paneId)?.path ?? null,
    // only what is certain without reading the screen: the chat's own matching stays the chat's
    codexPath: async (pane) => !panePathsAllowed(pane) ? null : codexOpenRollout(pane.pane_id, pane.cwd, await paneCodexHome(pane.pane_id, options.codexHome)),
    onChange: (paneId, summary) => planChanged(paneId, summary),
  });
  // Native OpenCode uses its own local SQLite store, including in company mode. It contributes
  // badges and list data only; the pane's status and input delivery still come from herdr.
  const opencode = new OpencodeActivityStatus({
    path: () => options.opencodeDb ?? opencodeDatabasePath(),
    onChange: (paneId) => {
      const status = completions.current(paneId);
      if (status !== undefined) broadcastAll(paneStatus(paneId, status, {
        background_tasks: opencode.tracks(paneId) ? opencode.countOf(paneId) : backgroundOf(paneId),
        plan: opencode.tracks(paneId) ? opencode.summaryOf(paneId) : plans.summaryOf(paneId),
      }));
    },
  });
  /** herdr's snapshot with OmO's and GJC's own status in it: what the completion tracker and web push are given */
  const rawSnapshot = async (): Promise<SessionSnapshot> => {
    const snapshot = await omoSnapshot();
    if (!companyMode) await gjc.refresh(snapshot.panes);
    const named = gjc.apply(omo.apply(snapshot));
    opencode.refresh(named.panes);
    // not waited for: finding a transcript costs process calls, and a snapshot must not wait on them.
    // The plans come after: a Claude pane's transcript is the one the subagent tracker found
    void claudeAgents.refresh(named.panes).catch(() => undefined).then(() => plans.refresh(named.panes)).catch(() => undefined);
    // an agent this server started has had no turn yet: its start screen is no work (launched-agents.ts)
    for (const pane of named.panes) pane.agent_status = launchedAgents.settle(pane.pane_id, pane.agent_status);
    return named;
  };
  const backgroundOf = (paneId: string): number => omo.backgroundOf(paneId) || claudeAgents.countOf(paneId);
  /** the snapshot clients get: finishes settled, OmO panes named, background tasks, waits and plan progress */
  const clientSnapshot = async (): Promise<SessionSnapshot> => {
    const snapshot = await completions.readSnapshot(rawSnapshot);
    if (!snapshot.panes.some((pane) => backgroundOf(pane.pane_id) > 0 || opencode.countOf(pane.pane_id) > 0 || waits.waiting(pane.pane_id) || plans.summaryOf(pane.pane_id) !== null || opencode.summaryOf(pane.pane_id) !== null)) return snapshot;
    return {
      ...snapshot,
      panes: snapshot.panes.map((pane) => {
        const native = (pane.agent ?? pane.agent_session?.agent) === "opencode" ? opencode.activityOf(pane) : null;
        const background = native === null ? backgroundOf(pane.pane_id) : native.running;
        const waiting = waits.waiting(pane.pane_id);
        const plan = native === null ? plans.summaryOf(pane.pane_id) : planSummary(native.steps);
        return background > 0 || waiting || plan !== null ? { ...pane, ...(background > 0 ? { background_tasks: background } : {}), ...(waiting ? { background_wait: true as const } : {}), ...(plan !== null ? { plan } : {}) } : pane;
      }),
    };
  };
  /** A pane's status frame: every one says whether the pane waits on its turn's background work. */
  const paneStatus = (paneId: string, status: AgentStatus, about: { background_tasks?: number; plan?: PlanSummary | null } = {}): ServerMessage =>
    ({ type: "pane-status", pane_id: paneId, agent_status: status, ...about, ...(waits.waiting(paneId) ? { background_wait: true as const } : {}) });
  const machines = options.machines === false ? null : new MachineManager(stateDir, push, completions, clientSnapshot, companyMode);
  if (!companyMode && machines && options.herdrProfiles) machines.watchHerdrProfiles(options.herdrProfiles);
  const bridgeToken = randomBytes(32).toString("hex");

  function broadcast(paneId: string, message: ServerMessage): void {
    const attachment = attachments.get(paneId);
    if (!attachment) return;
    for (const client of attachment.clients) send(client, message);
  }

  function broadcastAll(message: ServerMessage): void {
    machines?.localMessage(message);
    for (const client of clients) send(client, message);
  }

  async function terminalInfoFor(paneId: string, timeoutMs?: number): Promise<{ terminalId: string; rect: { width: number; height: number } | null }> {
    const snapshot = await sessionSnapshot(undefined, timeoutMs);
    const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
    if (!pane) throw new HerdrError("pane_not_found", `pane ${paneId} not found`);
    // herdr (0.9.3+) could not restore it after a restart: its terminal has no process
    // and an attach would only die with "not found". The client shows the reason instead.
    if (pane.restore_error) throw new HerdrError("pane_not_restored", pane.restore_error);
    const terminalId = (pane as HerdrPane & { terminal_id?: string }).terminal_id;
    if (!terminalId) throw new HerdrError("no_terminal", `pane ${paneId} has no terminal`);
    // the pane's grid as the operator's layout holds it: an observe connection must
    // create the pty at THIS size, never at the observer's own viewport
    const rect = snapshot.layouts.flatMap((layout) => layout.panes).find((entry) => entry.pane_id === paneId)?.rect ?? null;
    return { terminalId, rect: rect ? { width: rect.width, height: rect.height } : null };
  }

  function closeAttachment(paneId: string): void {
    const attachment = attachments.get(paneId);
    if (!attachment) return;
    for (const member of attachment.clients) holdPending(member, paneId);
    attachments.delete(paneId);
    clearTimeout(attachment.retry);
    clearTimeout(attachment.relookup);
    // its members hold nothing on this pane any more (a pty that exited leaves them on
    // the "terminal ended" screen): a stale entry would read as a live claim in
    // releaseUnclaimed and keep a later, empty pty on this pane running
    for (const member of attachment.clients) member.data.attached.delete(paneId);
    for (const member of attachment.clients) member.data.conversationInterests.delete(paneId);
    for (const member of attachment.clients) member.data.output.delete(paneId);
    releaseConversation(paneId);
    const retired = attachment.pty.exited.finally(() => {
      if (retiringAttachments.get(paneId) === retired) retiringAttachments.delete(paneId);
    });
    retiringAttachments.set(paneId, retired);
    attachment.pty.kill();
  }

  /** Clamp surface for the shared pty, mirroring the sidecar's own limits. */
  function validGeometry(cols: unknown, rows: unknown): { cols: number; rows: number } | null {
    if (typeof cols !== "number" || typeof rows !== "number" || !Number.isInteger(cols) || !Number.isInteger(rows)) {
      return null;
    }
    if (cols < 1 || cols > 1000 || rows < 1 || rows > 1000) return null;
    return { cols, rows };
  }

  /** An interact client's terminal sizes the pty: the grid is remembered as this client's, and it drives. */
  function drivePty(paneId: string, client: Client, cols: number, rows: number): void {
    const attachment = attachments.get(paneId);
    const claim = client.data.attached.get(paneId);
    if (claim) claim.keepSize = false;
    if (attachment && !attachment.mirror) {
      attachment.grids.delete(client);
      attachment.grids.set(client, { cols, rows });
      attachment.driver = client;
    }
    resizePty(paneId, cols, rows);
  }

  function resizePty(paneId: string, cols: number, rows: number): void {
    const attachment = attachments.get(paneId);
    // a mirrored pane's grid is herdr's own: no browser resizes it
    if (!attachment || attachment.mirror || (attachment.cols === cols && attachment.rows === rows)) return;
    attachment.cols = cols;
    attachment.rows = rows;
    attachment.pty.resize(cols, rows);
    broadcast(paneId, { type: "pane-geometry", pane_id: paneId, cols, rows });
  }

  function ensureAttachment(paneId: string, cols: number, rows: number, forObserver: boolean): Promise<PaneAttachment> {
    const existing = attachments.get(paneId);
    if (existing) return Promise.resolve(existing);
    // a second attach arriving while the first is still resolving the terminal joins
    // that creation: two creations would spawn two ptys, and the orphaned one keeps
    // streaming into the surviving attachment and kills it when it exits
    const pending = pendingAttachments.get(paneId);
    if (pending) return pending;

    const created = spawnAttachment(paneId, cols, rows, forObserver).finally(() => pendingAttachments.delete(paneId));
    pendingAttachments.set(paneId, created);
    return created;
  }

  async function spawnAttachment(paneId: string, cols: number, rows: number, forObserver: boolean): Promise<PaneAttachment> {
    await retiringAttachments.get(paneId);
    const mirrored = !(await terminalAttach());
    const { terminalId, rect } = await terminalInfoFor(paneId);
    if (stopped) throw new HerdrError("server_stopped", "the web bridge stopped during attachment creation");
    // an observer-first attachment spawns at the pane's own grid (fallback 80x24 when
    // the layout has no rect for it): the attach must not seed the shared pty with a
    // watching phone's viewport
    const spawnCols = forObserver || mirrored ? (rect?.width ?? 80) : cols;
    const spawnRows = forObserver || mirrored ? (rect?.height ?? 24) : rows;
    const attachment: PaneAttachment = {
      ready: mirrored,
      pty: undefined as unknown as PtySession,
      clients: new Set<Client>(),
      cols: spawnCols,
      rows: spawnRows,
      replay: new ReplayBuffer(MAX_REPLAY_BYTES),
      stalled: new Map(),
      grids: new Map(),
      generation: 0,
    };
    attachments.set(paneId, attachment);

    if (mirrored) {
      const mirror = new MirrorSession({
        cols: spawnCols,
        rows: spawnRows,
        size: async () => {
          const now = (await terminalInfoFor(paneId)).rect;
          return now ? { cols: now.width, rows: now.height } : null;
        },
        // the grid follows herdr's layout: the clients adopt the new size before the screen
        onResize: (cols, rows) => {
          if (attachments.get(paneId) !== attachment) return;
          attachment.cols = cols;
          attachment.rows = rows;
          broadcast(paneId, { type: "pane-geometry", pane_id: paneId, cols, rows, fixed: true });
        },
        read: async () => {
          try {
            return (await paneRead({ paneId, source: "visible", format: "ansi" })).text;
          } catch (error) {
            if (!companyMode || !(error instanceof HerdrError) || error.code !== "pane_not_found") throw error;
            // During restore herdr can know the pane before its terminal has a readable screen.
            const pane = await paneGet(paneId);
            if (pane.restore_error) throw new HerdrError("pane_not_restored", pane.restore_error);
            throw new HerdrError("pane_restoring", "The pane's screen is still restoring");
          }
        },
        write: (data) => paneSendText(paneId, data),
        onData: (frame) => {
          if (attachments.get(paneId) !== attachment) return;
          for (const client of attachment.clients) sendOutput(client, paneId, frame);
          reconcileOutput(paneId);
        },
        ...(companyMode ? { restoreMs: relookupFor, restoreWaitMs: options.mirrorRestoreWaitMs ?? MIRROR_RESTORE_WAIT_MS, onInterrupted: () => {
          if (attachments.get(paneId) === attachment) attachment.generation += 1;
        }, onAvailability: (available: boolean) => {
          if (attachments.get(paneId) !== attachment) return;
          attachment.generation += 1;
          attachment.ready = available;
          if (available) {
            broadcast(paneId, { type: "input-ready", pane_id: paneId });
          } else {
            holdPendingPane(paneId, { code: "input_not_ready", message: "The pane's attachment is restarting; review pending messages before sending them" });
            broadcast(paneId, { type: "pty-exit", pane_id: paneId, code: null });
          }
        } } : {}),
        onExit: (code) => {
          if (attachments.get(paneId) !== attachment) return;
          attachment.generation += 1;
          // every client hears the end, one that joined while the pane was being restored too
          // (a client told twice already shows the end)
          broadcast(paneId, { type: "pty-exit", pane_id: paneId, code });
          closeAttachment(paneId);
        },
      });
      attachment.pty = mirror;
      attachment.mirror = mirror;
      return attachment;
    }

    // No --takeover unless asked: another web bridge may own the exclusive attach slot.
    // Report that conflict without displacing it or the user's own TUI; a client here may
    // still take it on purpose (`take-over`), and the other bridge then waits in turn.
    // herdr also refuses an attach while a read of the same terminal is in progress ("has a
    // read in progress; retry"), and this server reads panes all the time (prompt polls,
    // transcript matches): an attach that races one, typically a phone reconnecting just as
    // Codex finished an answer, is started again for the same clients, for as long as such
    // a read can last, instead of ending their terminal.
    const forward = (data: string): void => {
      if (attachments.get(paneId) !== attachment) return;
      attachment.replay.append(data);
      for (const client of attachment.clients) sendOutput(client, paneId, data);
      reconcileOutput(paneId);
    };
    let retries = 0;
    let refusedSince: number | null = null;
    /** who asked the next start to take the slot; asked for while a try was still running, the one after it */
    let takeover: Client | null = null;
    let takeoverWanted: Client | null = null;
    /** A click counts only while its client is still here and may type: no later start acts for one that left or observes. */
    const mayTakeOver = (client: Client | null): client is Client =>
      client !== null && attachment.clients.has(client) && client.data.mode === "interact" && !client.data.closing;
    /** an attempt, live attach or terminal lookup is running: another start must wait */
    let trying = false;
    /** Starts at most one attempt, cancelling any scheduled retry before it can overlap. */
    const again = (): void => {
      if (attachments.get(paneId) !== attachment || trying) return;
      clearTimeout(attachment.retry);
      attachment.retry = undefined;
      if (attachment.clients.size === 0) {
        closeAttachment(paneId);
        return;
      }
      try {
        attachment.pty = start();
      } catch (error) {
        const message = spawnFailure(paneId, error);
        broadcast(paneId, { type: "error", code: error instanceof HerdrError ? error.code : "command_failed", message, pane_id: paneId });
        broadcast(paneId, { type: "pty-exit", pane_id: paneId, code: null });
        closeAttachment(paneId);
      }
    };
    /** the terminal attached to: a pane keeps its id across a server handoff, its terminal does not */
    let attachedTerminal = terminalId;
    const start = (): PtySession => {
      let takingOver = mayTakeOver(takeover) ? takeover : null;
      takeover = null;
      trying = true;
      let output = ""; // this attach's own last words: herdr's refusal is in them
      // its first bytes wait ATTACH_HOLD_MS: a refusal (herdr's setup, teardown and message)
      // is dropped then, never painted into the clients' terminal
      let held: string | null = "";
      let heldSince = 0;
      let holding = false;
      let holdTimer: ReturnType<typeof setTimeout> | undefined;
      const probes = new AttachStartupProbes();
      const outputTail = new AttachOutputTail();
      let tailTimer: ReturnType<typeof setTimeout> | undefined;
      const flushTail = (taken = false): void => {
        clearTimeout(tailTimer);
        const data = outputTail.flush(taken);
        if (data) forward(data);
      };
      const publish = (data: string): void => {
        clearTimeout(tailTimer);
        const visible = outputTail.push(data);
        if (visible) forward(visible);
        // A pane may print the same bytes without exiting: never keep its text indefinitely.
        if (outputTail.pending) tailTimer = setTimeout(flushTail, holdFor);
      };
      /** ended before its exit came: what it still prints is no attach's */
      let retired = false;
      let exitHandled = false;
      const release = (): void => {
        clearTimeout(holdTimer);
        if (held === null) return;
        // a read that ended inside what could have been a probe is output after all
        const data = held + probes.flush();
        held = null;
        if (data) publish(data);
      };
      const took = (): void => {
        // a closed attachment's kill skips onExit, which would clear this timer: a newer
        // attachment on the pane must not hear this one's resume
        if (exitHandled || attachments.get(paneId) !== attachment) return;
        // a refusal whose exit comes late (a busy PC) is not an attach: resuming would free
        // the input to a pane another bridge may hold. Only output after it is an attach's.
        if (ATTACH_REFUSING_RE.test(output)) {
          if (Date.now() - heldSince < ATTACH_REFUSAL_EXIT_MS) {
            holdTimer = setTimeout(took, holdFor);
            return;
          }
          // its exit is overdue: this try ends here, as that exit would have ended it (a pane
          // whose own output ends the same way waits for more output on a later try)
          retired = true;
          session.kill();
          ended(null);
          return;
        }
        // A click is consumed by success, including an ordinary retry that won the slot.
        takeoverWanted = null;
        takeover = null;
        takingOver = null;
        // the attach took: a pane that waited for another bridge is this bridge's again
        if (attachment.held) {
          attachment.held = false;
          broadcast(paneId, { type: "attach-resumed", pane_id: paneId });
        }
        attachment.ready = true;
        broadcast(paneId, { type: "input-ready", pane_id: paneId });
        release();
      };
      const ended = (code: number | null): void => {
        if (exitHandled || attachments.get(paneId) !== attachment) return;
        if (companyMode) exitHandled = true;
        trying = false;
        clearTimeout(holdTimer);
        clearTimeout(tailTimer);
        if (attachment.ready) {
          broadcast(paneId, { type: "input-ready", pane_id: paneId, ready: false });
          holdPendingPane(paneId, { code: "input_not_ready", message: "The pane's attachment is restarting; review pending messages before sending them" });
        }
        attachment.ready = false;
        const now = Date.now();
        // displaced after attaching (herdr's last words): the read-race words may still be on its screen
        const displaced = code !== 0 && isTakeoverExit(output);
        if (!displaced && code !== 0 && ATTACH_READ_RACE_RE.test(output) && now - (refusedSince ??= now) < retryFor) {
          held = null;
          retries += 1;
          // An explicit request survives a read race only until an attach succeeds.
          takeover = mayTakeOver(takingOver) ? takingOver : takeoverWanted;
          takeoverWanted = null;
          attachment.retry = setTimeout(again, Math.min(ATTACH_RETRY_MS * 2 ** (retries - 1), ATTACH_RETRY_MAX_MS));
          return;
        }
        if (displaced || (code !== 0 && ATTACH_HELD_RE.test(output))) {
          flushTail(displaced);
          held = null; // herdr's refusal is not the pane's output: never painted, and it repeats
          // waiting for the other bridge is not a read race: the next one gets its full budget
          refusedSince = null;
          retries = 0;
          // Another web bridge holds herdr's one attach slot (two bridges on one herdr, e.g. a
          // second install beside the first). Its attach is left alone; this pane waits for it
          // to let go, trying again while anyone here still has it open, instead of ending.
          if (!attachment.held) broadcast(paneId, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: paneId });
          attachment.held = true;
          // Displaced after attaching: a click this attach waited on is spent, only a new one takes it back.
          if (!displaced && mayTakeOver(takeoverWanted)) {
            takeover = takeoverWanted;
            takeoverWanted = null;
            again();
          } else {
            takeoverWanted = null;
            attachment.retry = setTimeout(again, heldRetry);
          }
          return;
        }
        takeoverWanted = null;
        takeover = null;
        takingOver = null;
        trying = true; // a live-handoff lookup owns the next start until it finishes
        release();
        flushTail();
        const finish = (): void => {
          broadcast(paneId, { type: "pty-exit", pane_id: paneId, code });
          closeAttachment(paneId);
        };
        // a refusal whose exit never came ended this try itself, on a terminal that is still there
        if (retired) return finish();
        // herdr ended the attach, maybe not the pane: after a live handoff the pane lives on under
        // a new terminal, and the same clients attach to that one. A pane that is gone, or still
        // on this terminal once the lookups run out, ended.
        const deadline = Date.now() + relookupFor;
        const retryLookup = (): void => {
          if (Date.now() >= deadline) return finish();
          attachment.relookup = setTimeout(relookup, ATTACH_RELOOKUP_MS);
        };
        const relookup = (): void => {
          // a herdr that takes the request and never answers must not hold the terminal past the
          // deadline: the lookup gets what is left of it, not the RPC's own 10 s
          terminalInfoFor(paneId, Math.max(1, deadline - Date.now())).then(({ terminalId: now }) => {
            if (attachments.get(paneId) !== attachment) return;
            if (now === attachedTerminal) return retryLookup();
            if (attachment.clients.size === 0) {
              closeAttachment(paneId);
              return;
            }
            attachedTerminal = now;
            // a new terminal gets the whole read-race budget
            refusedSince = null;
            retries = 0;
            try {
              attachment.pty = start();
            } catch (error) {
              const message = spawnFailure(paneId, error);
              broadcast(paneId, { type: "error", code: error instanceof HerdrError ? error.code : "command_failed", message, pane_id: paneId });
              finish();
            }
          }, (error: unknown) => {
            if (attachments.get(paneId) !== attachment) return;
            if (error instanceof HerdrError && PANE_GONE_CODES.has(error.code)) return finish();
            // herdr is between servers (server_unavailable, connect_failed) or not answering (timeout): ask again
            retryLookup();
          });
        };
        relookup();
      };
      const command = process.env["HERDR_WEB_HERDR_BIN"] || "herdr";
      // node-pty reports a command it cannot exec only as a silent exit 1, which reads as an
      // ended attach (#925): look it up on the PATH and from the home directory the sidecar uses.
      if (!Bun.which(command, { PATH: process.env["PATH"] ?? "", cwd: process.env["HOME"] ?? "/" })) {
        throw new HerdrError("attach_failed", `herdr could not be started: ${command} is not an executable on the server's PATH (set HERDR_WEB_HERDR_BIN to herdr's full path)`);
      }
      const session = new PtySession({
        command,
        // --takeover goes after the id: before it, herdr reads the id as an unknown option
        args: ["terminal", "attach", attachedTerminal, ...(takingOver ? ["--takeover"] : [])],
        // herdr's CLI reads HERDR_SOCKET_PATH, not HERDR_SOCKET: the stream must reach
        // the same session the RPCs talk to, or a named session's terminals are
        // looked up on the default socket and the attach dies.
        env: { HERDR_SOCKET_PATH: herdrSocketPath() },
        cols: attachment.cols,
        rows: attachment.rows,
        onData: (data) => {
          if (retired || exitHandled || attachments.get(paneId) !== attachment) return;
          // herdr's startup queries are the bridge's to answer: never readiness, broadcast or replay
          if (!holding && held !== null) {
            const before = held;
            const taken = probes.take(data, (text) => ATTACH_PREAMBLE_RE.test(before + text));
            if (taken.replies) session.write(taken.replies);
            data = taken.output;
          } else data = probes.flush() + data;
          if (!data) return;
          output = (output + data).slice(-1024);
          if (held === null) return publish(data);
          held += data;
          if (!holding && !ATTACH_PREAMBLE_RE.test(held)) {
            holding = true;
            heldSince = Date.now();
            holdTimer = setTimeout(took, holdFor);
          }
        },
        onExit: ended,
      });
      return session;
    };
    attachment.takeOver = (client) => {
      if (attachments.get(paneId) !== attachment || !attachment.held) return;
      if (trying) {
        takeoverWanted = client;
        return;
      }
      clearTimeout(attachment.retry);
      takeover = client;
      again();
    };
    try {
      attachment.pty = start();
    } catch (error) {
      // Bun.spawn throws synchronously (node missing from PATH, fd or process limits): the
      // placeholder must go with it, or the next attach joins a record with no pty and
      // its close dereferences one (#154). The waiting attaches get the error in-band.
      attachments.delete(paneId);
      spawnFailure(paneId, error);
      throw error;
    }

    return attachment;
  }

  /** The attaching client sees the error in-band; the log is the only record the operator gets. */
  function spawnFailure(paneId: string, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`terminal attach for pane ${paneId} failed to start: ${message}`);
    return message;
  }

  function detach(paneId: string, client: Client): void {
    holdPending(client, paneId);
    client.data.conversationInterests.delete(paneId);
    client.data.output.delete(paneId);
    releaseConversation(paneId);
    const attachment = attachments.get(paneId);
    if (!attachment) return;
    attachment.clients.delete(client);
    attachment.stalled.delete(client);
    attachment.grids.delete(client);
    if (attachment.driver === client) attachment.driver = undefined;
    if (attachment.clients.size === 0) closeAttachment(paneId);
    else reconcileOutput(paneId);
  }

  /**
   * Closes an attachment whose creating client detached or disconnected before it was
   * ready, unless a client still wants it: every attach records its pane in
   * `attached` before awaiting, so a joiner of the same creation that has not resumed
   * yet still counts and is not left holding a dead record.
   */
  function releaseUnclaimed(paneId: string, attachment: PaneAttachment): void {
    if (attachments.get(paneId) !== attachment || attachment.clients.size > 0) return;
    for (const other of clients) if (other.data.attached.has(paneId)) return;
    closeAttachment(paneId);
  }

  /** A broken state file must cost the alert, never the server (an unhandled rejection would). */
  const logPushError = (error: unknown): void => {
    console.error(`web push: ${error instanceof Error ? error.message : String(error)}`);
  };

  /** Status of EVERY pane, attached or not: one collector feeds all connected clients and web push. */
  function omoChanged(paneId: string, derived: AgentStatus, background: number, turn: boolean, rest: OmoRest | undefined): void {
    // OmO's own turn, which herdr's status never shows: back at work, its form has had its answer
    if (turn && derived === "working") promptWaitEnded(paneId);
    // a background task starting or ending is no turn: the status stands, and nothing is alerted.
    // A turn that ended in an error is at rest, not finished; an answer after it is a finish (#687)
    const status = turn ? completions.observe(paneId, derived, "omo", rest) : completions.current(paneId) ?? completions.observe(paneId, derived, "omo");
    if (turn) { pending.status(paneId, status); drainPending(paneId); }
    // a turn that ended while tasks its session started still run waits on them, as a Claude
    // pane's does (background-wait.ts): BG, not DONE, and a finish alerted once the work is over.
    // The count first: a turn that ends in the same read as its tasks were counted is held at once.
    // No time limit: the count drops a task whose host died, and a task's end wakes OmO
    const held = waits.waiting(paneId);
    waits.running(paneId, background, null, false);
    if (turn) waits.status(paneId, status);
    broadcastAll(paneStatus(paneId, status, { background_tasks: background }));
    if (turn || waits.waiting(paneId) !== held) push?.onStatus(paneId, alertStatus(status, waits.waiting(paneId))).catch(logPushError);
  }

  /**
   * A GJC pane's own turn, which herdr's provider-child status never shows: back at work, its
   * form has had its answer. gjc keeps no background records to count, so a change is always a
   * turn, and an idle read after work is the finish — one ended in an error is not (#687).
   */
  function gjcChanged(paneId: string, derived: AgentStatus, turn: boolean, rest: OmoRest | undefined): void {
    if (turn && derived === "working") promptWaitEnded(paneId);
    const status = turn ? completions.observe(paneId, derived, "gjc", rest) : completions.current(paneId) ?? completions.observe(paneId, derived, "gjc");
    if (turn) { pending.status(paneId, status); drainPending(paneId); }
    broadcastAll(paneStatus(paneId, status));
    if (turn) push?.onStatus(paneId, status).catch(logPushError);
  }

  /**
   * A Claude pane's subagents or background commands started or ended: no turn, so the status
   * stands. Nothing is alerted unless the pane began or stopped waiting on its turn's work at rest:
   * the alerts took it for working meanwhile, so a wait that ends with no turn after it is that
   * turn's finish, told then.
   */
  function claudeAgentsChanged(paneId: string, running: number, turnRunning: number, promptAt: number | null, resetHold = false): void {
    const changed = waits.running(paneId, turnRunning, promptAt) || resetHold;
    if (paneId === settling || opencode.tracks(paneId)) return;
    const status = completions.current(paneId);
    // a pane never reported here carries its count in the next snapshot
    if (status === undefined) return;
    broadcastAll(paneStatus(paneId, status, { background_tasks: running }));
    if (changed) push?.onStatus(paneId, alertStatus(status, waits.waiting(paneId))).catch(logPushError);
  }

  /** A wait ran out (its work ended and no turn followed, or it was held as long as one is): the status it stood for. */
  function waitsRanOut(): void {
    for (const paneId of waits.tick()) {
      const status = completions.current(paneId);
      if (status === undefined) continue;
      broadcastAll(paneStatus(paneId, status));
      push?.onStatus(paneId, alertStatus(status, waits.waiting(paneId))).catch(logPushError);
    }
  }

  /** A pane's plan moved on: keep its current status and background wait, and alert nothing. */
  function planChanged(paneId: string, plan: PlanSummary | null): void {
    const status = completions.current(paneId);
    if (status !== undefined && !opencode.tracks(paneId)) broadcastAll(paneStatus(paneId, status, { plan }));
  }

  // a bridge (no roster of its own) tells its connection server instead (#555)
  const bridgeAgents = machines ? null : bridgeAgentNews(() => broadcastAll({ type: "session-changed" }));

  const startCollector = () => startStatusCollector({
    onStatus: (paneId, read, agent, replay) => {
      const raw = launchedAgents.settle(paneId, read);
      if (!companyMode) gjc.poll();
      // read back from a snapshot around a gap between subscriptions. An OmO pane's status there
      // is OmO's own or herdr's by turns (server/omo-status.ts), and a difference is no change;
      // a GJC pane's may be a provider child's while gjc's own transcript is tracked
      if (replay && (omo.runs(paneId) || gjc.tracks(paneId) || !completions.replayed(paneId, raw, replay))) return;
      // Native OmO discovery owns the pane even when herdr names its provider child.
      if (!companyMode && reconcileProviderStatus(omo, gjc, { pane_id: paneId, agent })) completions.forget(paneId);
      // the frame below names no agent: one herdr names anew is read into the roster now. An OmO
      // pane is `omo` in every snapshot, whatever herdr calls it in an event
      const named = [{ pane_id: paneId, agent: omo.runs(paneId) ? "omo" : gjc.runs(paneId) ? "gjc" : agent }];
      if (machines) machines.localAgents(named); else bridgeAgents!.status(named);
      // herdr says `claude/idle` for an OmO pane whatever it does, and a provider child's work for
      // a GJC one while its transcript is tracked: their own status stands, and no Claude turn waits there
      // (an OmO pane's wait on its background tasks is omoChanged's)
      if (omo.tracks(paneId)) return;
      if (gjc.tracks(paneId)) {
        waits.forget(paneId);
        return;
      }
      // back at work, the agent has had its answer, maybe from a terminal: the same prompt on
      // its screen after this is another asking, which an answer to the old card must not take.
      // Only for a status that counts: a replay that changed nothing and herdr's word on an OmO
      // pane (omoChanged has OmO's own) end no asking
      if (raw === "working") promptWaitEnded(paneId);
      // an agent herdr lost on the way still works and finishes as such (server/completion.ts);
      // an OmO pane whose session is not known keeps herdr's status, under its own name
      const status = completions.observe(paneId, raw, omo.runs(paneId) ? "omo" : gjc.runs(paneId) ? "gjc" : agent);
      pending.status(paneId, status); drainPending(paneId);
      // a Claude turn that ended holds on its background work: what it started is read now, while
      // the pane is still taken for the status before (work that ended before the turn did holds
      // nothing), and this frame says all of it, so none says the pane finished first
      const claude = agent === "claude" && !omo.runs(paneId);
      if (claude) {
        settling = paneId;
        try { claudeAgents.poll(paneId); } finally { settling = null; }
        waits.status(paneId, status);
      } else waits.forget(paneId);
      broadcastAll(paneStatus(paneId, status, claude ? { background_tasks: claudeAgents.countOf(paneId) } : {}));
      push?.onStatus(paneId, alertStatus(status, waits.waiting(paneId))).catch(logPushError);
    },
    // a finish reported as done, now in front at herdr's terminal: seen, idle again
    onFocus: (paneId) => {
      // The split canvas follows herdr's focused pane (also the sole visible pane while zoomed).
      broadcastAll({ type: "session-changed" });
      if (!completions.seen(paneId)) return;
      pending.status(paneId, "idle"); drainPending(paneId);
      broadcastAll(paneStatus(paneId, "idle"));
      push?.onStatus(paneId, alertStatus("idle", waits.waiting(paneId))).catch(logPushError);
    },
    onBaseline: (panes) => {
      // A resting baseline never reholds old work after a bridge restart.
      for (const pane of panes) if (pane.agent === "claude") waits.seed(pane.pane_id, pane.agent_status);
      push?.seed(panes.map((pane) => ({ ...pane, agent_status: alertStatus(pane.agent_status, waits.waiting(pane.pane_id)) })));
      for (const pane of panes) {
        // A fast mirrored client may queue before the collector's first baseline. A
        // known ready baseline can schedule a fresh guarded check even when the tracker
        // still remembers working; an unknown baseline never supplies that permission.
        const status = pane.agent_status === "idle" || pane.agent_status === "done" ? pane.agent_status : completions.current(pane.pane_id) ?? pane.agent_status;
        pending.status(pane.pane_id, status); drainPending(pane.pane_id);
      }
    },
    // a pane created a moment ago got its agent after the roster's own read of it. After the
    // snapshot's replays: a roster read before them could show a finish ahead of its status frame
    onReconciled: (panes) => { if (machines) machines.localAgents(panes); else bridgeAgents!.reconciled(panes); },
    // the tracker first: what it makes of each pane (a finish after work is done, not idle) is
    // what the alerts are measured against from here, or the next event would alert of it
    onResync: (panes, newer) => {
      completions.resync(panes, newer);
      const settled = (pane: HerdrPane): AgentStatus => completions.current(pane.pane_id) ?? pane.agent_status;
      for (const pane of panes) { pending.status(pane.pane_id, settled(pane)); drainPending(pane.pane_id); }
      for (const pane of panes) if (!newer.has(pane.pane_id) && pane.agent === "claude") waits.status(pane.pane_id, settled(pane));
      push?.resync(panes.map((pane) => ({ ...pane, agent_status: alertStatus(settled(pane), waits.waiting(pane.pane_id)) })), newer);
    },
    onPaneEnded: (paneId) => {
      holdPendingPane(paneId, { code: "pane_not_found", message: "The pane ended; its pending messages were not sent" });
      pending.forget(paneId);
      waits.forget(paneId);
      opencode.forget(paneId);
      completions.forget(paneId);
      // the terminal is gone, so is whatever its chat parsed (server/conversation.ts)
      forgetPaneTranscriptState(paneId);
      bridgeAgents?.ended(paneId);
      broadcastAll({ type: "pane-exited", pane_id: paneId });
      push?.onEnded(paneId).catch(logPushError);
    },
    onStructureChange: () => broadcastAll({ type: "session-changed" }),
  }, { snapshot: rawSnapshot });

  type PortalStartup = { ok: true } | { ok: false; error: unknown };
  let settlePortalStartup!: (result: PortalStartup) => void;
  let portalStartupResult: PortalStartup | undefined;
  const portalStartup = new Promise<PortalStartup>((resolve) => {
    settlePortalStartup = (result) => {
      if (portalStartupResult !== undefined) return;
      portalStartupResult = result;
      resolve(result);
    };
  });

  const envPort = process.env["PORT"];
  const port = options.port ?? (envPort ? Number(envPort) : DEFAULT_PORT);
  if (companyMode && (!Number.isInteger(port) || port < 0 || port > 65535 || (port === 0 && options.port !== 0))) {
    throw new Error("Company mode requires a valid PORT");
  }
  const server = Bun.serve<SocketData>({
    port,
    ...(companyMode ? { reusePort: false } : {}),
    hostname,
    maxRequestBodySize: BUN_BODY_CEILING,

    async fetch(request, bunServer) {
      const startup = portalStartupResult ?? await portalStartup;
      if (!startup.ok) return compressResponse(request, errorResponse(startup.error));
      // the route's answer, gzipped for a browser that takes it (server/compress.ts)
      const response = await (async (): Promise<Response | undefined> => {
      let url = new URL(request.url);
      let { pathname } = url;
      const bridgeAuthorized = !companyMode && isAuthenticated(request, bridgeToken);
      const bridgePath = pathname === "/api/bridge" || pathname === "/api/session" || pathname === "/api/agents" || pathname === "/api/agent/rename" || pathname === "/api/integrations" || pathname === "/api/plugins/actions" || pathname === "/api/plugin/action" || pathname.startsWith("/api/pane/") || pathname.startsWith("/api/workspace/") || pathname.startsWith("/api/worktree/") || pathname.startsWith("/api/tab/") || pathname === "/api/layout/ratio" || pathname.startsWith("/api/fs/") || pathname === "/ws";
      const ip = bunServer.requestIP(request);
      const loopback = ip !== null && isLoopbackAddress(ip.address);
      const forwarded = cameThroughProxy(request.headers);
      const funnel = request.headers.has("tailscale-funnel-request");
      const tailscaleLogin = request.headers.get("tailscale-user-login");
      const forwardedFor = request.headers.get("x-forwarded-for");
      const requestHost = request.headers.get("host");
      if (companyMode && !companyRequestAllowed(request, `${httpHost(hostname)}:${bunServer.port}`, loopback)) {
        return jsonResponse({ error: { code: "local_only", message: "A direct same-origin local connection is required" } }, 403);
      }
      const resource = companyAuth?.resource(request, url);
      if (resource) { url = resource.target; pathname = url.pathname; }
      const protocols = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim());
      const companySession = resource?.id ?? (pathname === "/ws"
        ? companyAuth?.session(protocols?.length === 2 && protocols[0] === "ovis-company" ? protocols[1] : undefined)
        : companyAuth?.httpSession(request));
      // the guessing budget of the address that asks (auth.ts): a token presented while it waits is not compared
      const client = authClient(ip?.address ?? null, request.headers);
      const presented = companyMode ? (companySession ? "match" : "none") : presentedToken(request, token, client);
      // counted at once, before any await below lets a concurrent guess pass the same check. Every
      // wrong token counts, a paired watch device's too (a right one would upgrade it to drive);
      // the connection server's own bridge token does not
      if (presented === "wrong" && !bridgeAuthorized) recordPresentedTokenFailure(client);
      const tokenMatched = presented === "match";
      let pairedDevice: DeviceMatch | null;
      try {
        pairedDevice = devices?.match(parseCookies(request.headers.get("cookie")).get(DEVICE_COOKIE)) ?? null;
      } catch (error) {
        // First-cookie confirmation is an authorization write, not best-effort telemetry.
        return errorResponse(error);
      }
      const requestShape = { loopback, forwarded, funnel, tailscaleLogin, forwardedFor, serveOnly };
      const identity = await identityOf(token === "" && pairedDevice === null && isServeOwnerRequest(requestShape) && (pathname === "/ws" || pathname.startsWith("/api/")), requestHost);
      const access = decideAccess({
        ...requestShape,
        host: requestHost,
        tokenMatched,
        device: pairedDevice,
        ...identity,
        tokenConfigured: token !== "",
        gated: devices?.gated ?? false,
      });
      const authenticated = companyMode ? tokenMatched : access.level === "full" || (bridgePath && bridgeAuthorized);

      if (companyAuth && pathname === "/api/auth/resource") return unauthorizedJson();
      if (companyAuth && pathname === "/api/auth/ticket") return companyAuth.issueTicket(request, companySession);
      if (requiresAuth(pathname) && !authenticated) {
        // a script's Bearer guess is told to wait; a browser's cookie gets the usual 401 and its sign-in form
        if (presented === "held" && pathname !== "/ws" && request.headers.has("authorization")) return presentedTokenHeld(client);
        // The WS client never parses a body, so the upgrade refusal stays plain text.
        return pathname === "/ws" ? new Response("unauthorized", { status: 401 }) : unauthorizedJson(access.level === "none" ? access.reason : "token_required");
      }

      if (companyMode && (
        /^\/api\/(?:access|bridge|devices|herdr\/update|plugins|plugin\/action|portal|push|telemetry|updates|usage|voice)(?:\/|$)/.test(pathname)
        || /^\/api\/(?:worktree|workspace\/diff)(?:\/|$)/.test(pathname)
        || (pathname.startsWith("/api/machines/") && pathname !== "/api/machines/events")
        || (pathname === "/ws" && ![null, "", "local"].includes(url.searchParams.get("machine_id")))
      )) {
        return jsonResponse({ error: { code: "local_only", message: "Unavailable in local-only mode" } }, 404);
      }

      const readOnly = access.level === "full" && access.role === "watch";
      const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);
      if (!companyMode && pathname.startsWith("/api/") && mutating && !sameOrigin(request)) {
        return jsonResponse({ error: { code: "invalid_origin", message: "Use controls from this app" } }, 403);
      }
      // An empty segment ("//") reads as another route to the checks below, while the PC proxy
      // drops it before forwarding: `/api/machines/<id>//fs/file` would pass as not a file read.
      if (pathname.startsWith("/api/") && pathname.includes("//")) return jsonResponse({ error: { code: "not_found", message: "not found" } }, 404);
      // What a watching device must not reach, spelled out rather than inferred from the
      // method: file contents (those files include credentials) and a directory listing
      // (names and sizes are the shape of a repository the terminals never print), plus
      // every mutation except the two below.
      const fileRead = /^\/api\/(?:machines\/[^/]+\/)?fs\//.test(pathname);
      const directoryListing = /^\/api\/(?:machines\/[^/]+\/)?workspace\/directories$/.test(pathname);
      // Signing a device's own alerts in is a preference of that device, so `watch` keeps
      // it. The endpoint it registers is https-only (server/push.ts), and that is the
      // protection: a watch device's subscription is delivered every status change anyway.
      // /api/push/test stays with a session that can drive only because it is a mutation.
      const ownPreferences = pathname === "/api/auth" || pathname === "/api/push/subscribe";
      // a repository's changes are file contents too: the patch of a credential file is that file
      const repositoryDiff = /^\/api\/(?:machines\/[^/]+\/)?workspace\/diff\//.test(pathname);
      if (readOnly && (fileRead || directoryListing || repositoryDiff || mutating && !ownPreferences)) {
        return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
      }

      if (pathname === "/api/bridge") {
        if (token === "" && !bridgeAuthorized) return unauthorizedJson();
        try { return jsonResponse(await bridgeIdentity(sidecar)); } catch (error) { return errorResponse(error); }
      }
      if (pathname === "/api/machines" || pathname.startsWith("/api/machines/")) {
        if (!machines) return jsonResponse({ error: { code: "bridge_only", message: "Manage PCs on the connection server" } }, 404);
        // /local aliases preserve every existing endpoint without a self-proxy.
        if (pathname.startsWith("/api/machines/local/")) {
          if (!sameOrigin(request) || (request.method !== "GET" && request.headers.get("x-herdr-machine") !== "1")) return jsonResponse({ error: { code: "invalid_origin", message: "Use PC controls from this app" } }, 403);
          pathname = pathname.replace("/api/machines/local/", "/api/");
          if (!/^\/api\/(session|agents|integrations|pane\/|workspace\/|worktree\/|tab\/|layout\/ratio$|agent\/rename$|plugins\/actions$|plugin\/action$)/.test(pathname)) return badRequest("invalid_route", "Unknown PC endpoint");
          url.pathname = pathname;
        } else {
          // a worktree made with an agent waits on git and then agent.start, up to 150 s on the PC
          bunServer.timeout(request, pathname === "/api/machines/events" ? 0 : pathname.endsWith("/worktree/create") ? 180 : 80);
          const deviceId = access.level === "full" ? access.device?.id : undefined;
          const response = await handleMachineRequest(request, machines, companyAuth && companySession ? (close) => companyAuth.watch(companySession, close) : deviceId && devices ? (close) => devices.onRevoke(deviceId, close) : undefined, preferences, readOnly);
          response.headers.set("cache-control", "no-store");
          return response;
        }
      }
      // Chat reads can chain several valid 10 s RPCs. Leave the 15/30 s client deadline
      // in charge rather than Bun's default 10 s idle cutoff. PC proxies have their own budget above.
      if (pathname === "/api/pane/read" || pathname === "/api/pane/conversation") bunServer.timeout(request, 60);
      if (pathname === "/ws") {
        if (!companyMode && !sameOrigin(request)) return new Response("invalid origin", { status: 403 });
        const deviceId = access.level === "full" ? access.device?.id : undefined;
        const machineId = url.searchParams.get("machine_id");
        if (machineId && machineId !== "local") {
          if (access.level === "none") return unauthorizedJson(access.reason);
          if (!machines?.endpoint(machineId)) return jsonResponse({ error: { code: "machine_offline", message: "This PC is disconnected" } }, 503);
          let relay: MachineRelay | undefined;
          try {
            relay = new MachineRelay(machines, machineId, readOnly);
            await relay.ready;
            const upgraded = bunServer.upgrade(request, { data: { attached: new Map<string, { keepSize: boolean }>(), watches: new Map<string, PaneWatch>(), conversationInterests: new Set<string>(), mode: readOnly ? "observe" : "interact", output: new Map(), closing: false, roles: 0, relay, deviceId, readOnly } });
            if (upgraded) return undefined as unknown as Response;
            relay.close();
          } catch { relay?.close(); return new Response("remote websocket unavailable", { status: 502 }); }
          return new Response("websocket upgrade required", { status: 426 });
        }
        const upgraded = bunServer.upgrade(request, {
          ...(companySession ? { headers: { "sec-websocket-protocol": "ovis-company" } } : {}),
          data: { attached: new Map<string, { keepSize: boolean }>(), watches: new Map<string, PaneWatch>(), conversationInterests: new Set<string>(), mode: readOnly ? "observe" : "interact", output: new Map(), closing: false, roles: 0, deviceId, readOnly, companySession },
        });
        if (upgraded) return undefined as unknown as Response;
        return new Response("websocket upgrade required", { status: 426 });
      }

      if (pathname === "/api/auth") return companyAuth
        ? companyAuth.auth(request, ip?.port ?? 0, companySession)
        : handleAuthRequest(request, token, client);
      if (devices && (pathname === "/api/devices" || pathname.startsWith("/api/devices/"))) {
        try {
          const response = await handleDeviceRequest(request, pathname, devices, access);
          if (request.method === "DELETE" && response.status === 204) {
            // The device registry is the delivery authority even if cleaning the push file fails.
            try { push?.revokeDevice(pathname.slice("/api/devices/".length)); } catch (error) { logPushError(error); }
          }
          return response;
        } catch (error) { return errorResponse(error); }
      }

      if (pathname === "/api/updates" || pathname.startsWith("/api/updates/")) {
        return handleUpdateRequest(request, pathname, options.updates);
      }
      if (pathname === "/api/herdr/update") return handleHerdrUpdateRequest(request, options.herdrUpdate);
      if (pathname === "/api/portal" || pathname.startsWith("/api/portal/")) {
        return handlePortalRequest(request, pathname, options.portal, { port: bunServer.port ?? DEFAULT_PORT, tokenSet: token !== "", serveOnly });
      }
      if (pathname === "/api/telemetry") return handleTelemetryRequest(request, options.telemetry);
      // what every browser of this server shares; a watching device reads it and cannot change it (above)
      if (pathname === "/api/preferences") return handlePreferencesRequest(request, preferences);

      if (usage && pathname === "/api/usage") return handleUsageRequest(request, url, usage);
      // a long clip can keep the provider silent past Bun's 10 s idle limit before the first line
      if (voice && (pathname === "/api/voice" || pathname.startsWith("/api/voice/"))) { bunServer.timeout(request, 120); return handleVoiceRequest(request, pathname, voice); }

      if (push && (pathname === "/api/push" || pathname.startsWith("/api/push/"))) {
        try {
          // a paired device owns its alerts; the open LAN (before any pairing) owns them only while
          // it stays open, like a subscription from before owners (undefined); a local/token/
          // Tailscale sign-in is the owner (null)
          const owner = access.level !== "full" ? null : access.device?.id ?? (access.via === "open" ? undefined : null);
          const answered = await handlePushRequest(request, pathname, push, owner);
          if (answered) return answered;
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/health") {
        const auth: HealthAuth = access.level === "full"
          ? { required: false, authenticated: true, via: access.via, role: access.role }
          : { required: true, authenticated, ...(authenticated ? {} : { reason: access.reason }) };
        // this server is open to the network with no token and nothing paired, told to a client
        // that got in and to nobody else: naming it to an anonymous caller would be
        // reconnaissance, not help. Nothing here changes who is let in (server/access.ts).
        const lan_exposure = access.level === "full" && lanExposed({ hostname, tokenConfigured: token !== "", gated: devices?.gated ?? false })
          ? { host: hostname } : undefined;
        const company = companyMode ? { local_only: true } : {};
        if (companyMode && !authenticated) return jsonResponse({ ok: true, auth, ...company });
        if (url.searchParams.get("scope") === "bridge") return jsonResponse({ ok: true, auth, ...company, bridge_protocol: BRIDGE_PROTOCOL });
        try {
          const info = await ping();
          // a forced answer (tests) and a runtime without the PTY sidecar are told the way a Windows herdr's own would be
          const herdr = attachableIdentity(info, sidecar);
          return jsonResponse({ ok: true, herdr, auth, ...company, ...(lan_exposure ? { lan_exposure } : {}),
            web_ui: { boot_id: process.env["HERDR_WEB_BOOT_ID"] ?? null, revision: process.env["HERDR_WEB_REVISION"] ?? null } });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/access") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        return jsonResponse(await remoteAccess(bunServer.port ?? DEFAULT_PORT), 200, { "cache-control": "no-store" });
      }

      if (pathname === "/api/session") {
        try {
          return jsonResponse({ snapshot: await clientSnapshot() });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/agents") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        try {
          const kinds = new Set((await agentManifests()).manifests.map((manifest) => manifest.agent));
          kinds.add("omp");
          kinds.add("claude");
          // not herdr kinds: offered where this server can run them (see shell-agent.ts)
          if (!companyMode) for (const kind of Object.keys(SHELL_AGENTS)) if (shellAgentExecutable(kind)) kinds.add(kind);
          const agents: AgentKind[] = [...kinds]
            // an agent's command is its kind; the pane's shell may carry another PATH, as for omo and gjc above
            .filter((kind) => !companyMode || !isShellAgentKind(kind))
            .map((kind) => ({ kind, label: AGENT_LABELS[kind] ?? kind, installed: companyMode || Bun.which(kind, { PATH: process.env["PATH"] ?? "" }) !== null }))
            .sort((left, right) => left.label.localeCompare(right.label) || left.kind.localeCompare(right.kind));
          return jsonResponse({ agents });
        } catch (error) {
          return errorResponse(error);
        }
      }

      // read only: installing one changes an agent's own hooks, which stays the user's call in a terminal
      if (pathname === "/api/integrations") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        try {
          return jsonResponse({ integrations: await integrationList() } satisfies IntegrationsResponse);
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/site-preview") {
        if (!sameOrigin(request)) return new Response(null, { status: 403 });
        if (companyAuth && request.method === "POST" && companySession) {
          let body: unknown;
          try { body = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
          if (!isJsonObject(body) || typeof body["enabled"] !== "boolean") return badRequest("invalid_body", "enabled is required");
          return companyAuth.setSitePreview(companySession, body["enabled"]) ? new Response(null, { status: 204 }) : unauthorizedJson();
        }
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        // company mode takes a ticket of a session that switched previews on
        const allowed = companyAuth ? resource && companyAuth.sitePreviewEnabled(companySession) : sitePreviewFromApp(request);
        if (!allowed) return new Response(null, { status: 403 });
        return sitePreviewResponse(url.searchParams.get("url") ?? "", new URL(request.url).origin);
      }

      if (pathname === "/api/fs/harness") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        if (!sameOrigin(request)) return jsonResponse({ error: { code: "cross_site", message: "Use controls from this app" } }, 403);
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("invalid_pane", "pane_id is required");
        try {
          const { cwd } = await paneContext(paneId);
          if (!companySessionActive(companySession)) return unauthorizedJson();
          const listing = harnessFiles(cwd, url.searchParams.get("refresh") === "1");
          if (!companySessionActive(companySession)) return unauthorizedJson();
          return listing === null ? badRequest("invalid_cwd", "pane has no readable local directory") : jsonResponse(listing, 200, { "cache-control": "no-store" });
        } catch (error) { return errorResponse(error); }
      }

      if (pathname === "/api/fs/stat" || pathname === "/api/fs/file") {
        if (request.method !== "GET" && request.method !== "HEAD") return badRequest("method_not_allowed", "use GET");
        if (crossSiteFileRead(request)) return jsonResponse({ error: { code: "cross_site", message: "A file is read from this app or opened in a tab, not loaded by another page" } }, 403);
        const paneId = url.searchParams.get("pane_id");
        let cwd: string | null = null;
        if (paneId) {
          try { cwd = (await paneContext(paneId)).cwd; } catch { /* an absolute path still opens */ }
        }
        const path = url.searchParams.get("path") ?? "";
        let found = locateFile(path, cwd);
        // a Claude Code pane names the files it keeps outside the project (`scratchpad/…`) relative to its session's temp folder
        if (found === null && paneId && cwd !== null && !isAbsolute(path.trim()) && !path.trim().startsWith("~")) {
          const folder = await claudeTempFolder(paneId);
          if (folder !== null) found = locateFileInFolder(path, folder);
        }
        if (!companySessionActive(companySession)) return unauthorizedJson();
        if (found === null) return jsonResponse({ error: { code: "not_found", message: "no readable file at that path" } }, 404);
        // several files end in that name: the viewer lists them to choose from
        if ("candidates" in found) return jsonResponse({ error: { code: "ambiguous_path", message: "several files have that name", candidates: found.candidates } }, 409);
        return pathname === "/api/fs/stat" ? jsonResponse(found.info) : fileResponse(found.info, url.searchParams.get("download") === "1", url.searchParams.get("render") === "1");
      }

      if (pathname === "/api/workspace/directories" && request.method === "POST") {
        let payload: unknown;
        try { payload = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
        if (!isJsonObject(payload) || typeof payload["path"] !== "string" || typeof payload["name"] !== "string") return badRequest("invalid_body", "path and name must be strings");
        let made;
        try { made = createDirectory(payload["path"], payload["name"]); } catch (error) { return errorResponse(error); }
        if ("path" in made) return jsonResponse({ path: made.path } satisfies DirectoryCreated, 201);
        if (made.error === "folder_exists") return conflictResponse("folder_exists", "a file or folder with that name is already there");
        if (made.error === "permission_denied") return jsonResponse({ error: { code: "permission_denied", message: "this user cannot make a folder there" } }, 403);
        return made.error === "invalid_cwd"
          ? badRequest("invalid_cwd", "path must be a directory this user can read")
          : badRequest("invalid_name", "name must be one folder name: not empty, `.` or `..`, without a slash, at most 255 bytes");
      }

      if (pathname === "/api/workspace/directories") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET or POST");
        // a folder a pane's chat names is read from that pane's folder, as a file it names is
        const paneId = url.searchParams.get("pane_id");
        let base: string | undefined;
        if (paneId) {
          try { base = (await paneContext(paneId)).cwd; } catch { /* an absolute path still lists */ }
          // a relative path whose pane is gone has no folder to be read from: not the server's own
          const path = (url.searchParams.get("path") ?? "").trim();
          if (base === undefined && path !== "" && path !== "~" && !path.startsWith("~/") && !isAbsolute(path)) return badRequest("invalid_cwd", "the pane a relative path belongs to is gone");
        }
        const listing = listDirectories(url.searchParams.get("path") ?? "", url.searchParams.get("hidden") === "1", url.searchParams.get("files") === "1", base);
        return listing === null ? badRequest("invalid_cwd", "path must be a directory this user can read") : jsonResponse(listing);
      }

      if (pathname === "/api/workspace/diff/files" || pathname === "/api/workspace/diff/file") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        // file contents, like /api/fs/file: this app reads them, another site's page does not
        if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse({ error: { code: "cross_site", message: "A repository's changes are read from this app" } }, 403);
        const paneId = url.searchParams.get("pane_id");
        const directory = (url.searchParams.get("directory") ?? "").trim();
        if (!paneId && directory === "") return badRequest("missing_directory", "pane_id or directory query parameter is required");
        let base: string | undefined;
        if (paneId) {
          try { base = (await paneContext(paneId)).cwd; } catch (error) {
            // a named folder is still read; the pane's own folder is gone with the pane
            if (directory === "") return errorResponse(error);
          }
        }
        let cwd = base;
        if (directory !== "") {
          const relative = directory !== "~" && !directory.startsWith("~/") && !isAbsolute(directory);
          if (relative && base === undefined) return badRequest("invalid_cwd", "a relative directory needs the pane it belongs to");
          cwd = expandedDirectory(relative ? resolve(base!, directory) : directory) ?? undefined;
        }
        if (cwd === undefined) return badRequest("invalid_cwd", "directory must be a directory this user can read");
        return repoDiffResponse(pathname.endsWith("/files") ? "files" : "file", cwd, url.searchParams);
      }

      // A tab is made the way a workspace is: herdr opens it with a shell in its root pane, and
      // the agent (if any) starts there through the one launch path, so names, retries and a
      // partial failure read the same for both.
      if (pathname === "/api/workspace/create" || pathname === "/api/tab/create") {
        const inWorkspace = pathname === "/api/tab/create";
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { workspace_id?: unknown; cwd?: unknown; label?: unknown; agent?: { kind?: unknown; name?: unknown; args?: unknown } | null };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (inWorkspace && (typeof payload.workspace_id !== "string" || payload.workspace_id.trim() === "")) {
          return badRequest("missing_workspace_id", "workspace_id is required");
        }
        // the client sends null for "not given": treat it exactly like an absent field
        if (payload.cwd === null) delete payload.cwd;
        if (payload.label === null) delete payload.label;
        if (payload.agent === null) delete payload.agent;
        if (payload.cwd !== undefined && typeof payload.cwd !== "string") return badRequest("invalid_cwd", "cwd must be an existing directory");
        const cwd = payload.cwd === undefined ? undefined : expandedDirectory(payload.cwd);
        if (payload.cwd !== undefined && cwd === null) return badRequest("invalid_cwd", "cwd must be an existing directory");
        if (payload.label !== undefined && typeof payload.label !== "string") return badRequest("missing_label", "label must be a string");
        if (typeof payload.label === "string") {
          // a blank name is no name: herdr names the workspace after its folder, the tab by its number
          const label = payload.label.trim();
          if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
          if (label === "") delete payload.label;
          else payload.label = label;
        }
        const fault = agentFault(payload.agent);
        if (fault !== null) return badRequest("invalid_agent", fault);
        // agent.start can legitimately take a minute; Bun's default idle timeout is shorter.
        if (payload.agent) bunServer.timeout(request, 75);
        try {
          const options = {
            ...(cwd === undefined || cwd === null ? {} : { cwd }),
            ...(typeof payload.label === "string" ? { label: payload.label } : {}),
          };
          const created = inWorkspace
            ? await tabCreate({ ...options, workspaceId: payload.workspace_id as string })
            : await workspaceCreate(options);
          const workspaceId = created.tab.workspace_id;
          if (!payload.agent) {
            return jsonResponse({ workspace_id: workspaceId, pane_id: created.root_pane.pane_id, agent_started: false });
          }
          return jsonResponse({ workspace_id: workspaceId, pane_id: created.root_pane.pane_id, ...(await agentLaunch(created.root_pane.pane_id, payload.agent)) });
        } catch (error) {
          return errorResponse(error);
        }
      }

      // A worktree is a git checkout herdr opens as a workspace grouped with its repository's.
      // The workspace names the repository; herdr finds the checkout root from its folder.
      if (pathname === "/api/worktree/list") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        const workspaceId = url.searchParams.get("workspace_id") ?? "";
        if (workspaceId === "") return badRequest("missing_workspace_id", "workspace_id is required");
        try {
          const listing = await worktreeList(workspaceId);
          return jsonResponse({ source: listing.source, worktrees: listing.worktrees });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/worktree/remove") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { workspace_id?: unknown; force?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
          return badRequest("missing_workspace_id", "workspace_id is required");
        }
        if (payload.force !== undefined && typeof payload.force !== "boolean") return badRequest("invalid_force", "force must be a boolean");
        // git can take a while to delete a large checkout; Bun's default idle timeout is shorter.
        bunServer.timeout(request, 75);
        try {
          const removed = await worktreeRemove(payload.workspace_id, payload.force === true);
          // herdr closed the worktree's workspace: tell clients now, as the workspace close route does
          broadcastAll({ type: "session-changed" });
          return jsonResponse({ ok: true, path: removed.path, forced: removed.forced });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/worktree/create" || pathname === "/api/worktree/open") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { workspace_id?: unknown; branch?: unknown; base?: unknown; label?: unknown; path?: unknown; agent?: AgentPayload | null };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
          return badRequest("missing_workspace_id", "workspace_id is required");
        }
        // the client sends null for "not given": an empty string is not given either
        const text = (value: unknown, name: string): string | undefined => {
          if (value === undefined || value === null) return undefined;
          if (typeof value !== "string") throw badRequest(`invalid_${name}`, `${name} must be a string`);
          const trimmed = value.trim();
          return trimmed === "" ? undefined : trimmed;
        };
        let branch: string | undefined, base: string | undefined, label: string | undefined;
        try {
          branch = text(payload.branch, "branch"); base = text(payload.base, "base"); label = text(payload.label, "label");
        } catch (response) {
          return response as Response;
        }
        if (label !== undefined && label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
        // a checkout path is taken as git names it, spaces and all
        let path: string | undefined;
        if (payload.path !== undefined && payload.path !== null) {
          if (typeof payload.path !== "string") return badRequest("invalid_path", "path must be a string");
          const value = companyMode ? payload.path.trim() : payload.path;
          if (value !== "") path = value;
        }
        if (path !== undefined && (!isAbsolute(path) || !allowsFilesystemPath(path, pathname === "/api/worktree/create"))) return badRequest("invalid_path", "path must be an allowed absolute path");
        const creating = pathname === "/api/worktree/create";
        // a new checkout can start an agent in its pane, as a new workspace can; null is "not given"
        const agent = creating ? payload.agent ?? undefined : undefined;
        const fault = agentFault(agent);
        if (fault !== null) return badRequest("invalid_agent", fault);
        if (creating && branch === undefined) return badRequest("missing_branch", "branch is required");
        if (!creating && branch === undefined && path === undefined) return badRequest("missing_target", "path or branch is required");
        // a checkout of a large repository can take a while; Bun's default idle timeout is shorter.
        // and agent.start after it can take a minute more.
        if (creating) bunServer.timeout(request, agent ? 150 : 75);
        try {
          const asked = payload.workspace_id;
          const from = (workspaceId: string) => creating
            ? worktreeCreate({ workspaceId, branch: branch as string, base, label, path })
            : worktreeOpen({ workspaceId, path, branch, label });
          // herdr starts a worktree only from the workspace on the repository's main checkout. Asked
          // from a workspace on another checkout (herdr does not mark one it did not open as a
          // worktree, so the row offers the action), the call goes to that workspace when it is open.
          const opened = await from(asked).catch(async (error: unknown) => {
            if (!(error instanceof HerdrError) || error.code !== "linked_worktree_source") throw error;
            const parent = await worktreeList(asked).then((listing) => listing.source.source_workspace_id, () => null);
            if (!parent || parent === asked) throw error;
            return from(parent);
          });
          return jsonResponse({
            workspace_id: opened.workspace.workspace_id,
            pane_id: opened.root_pane.pane_id,
            already_open: opened.already_open === true,
            path: opened.worktree.path,
            branch: opened.worktree.branch,
            ...(agent ? await agentLaunch(opened.root_pane.pane_id, agent) : {}),
          });
        } catch (error) {
          // git's own words for a branch that has no commit yet (a folder just `git init`ed): with no
          // base named there is nothing to check out from, which the dialog says in its own words
          if (creating && base === undefined && error instanceof HerdrError && error.code === "worktree_create_failed" && /invalid reference: HEAD\b/u.test(error.message)) {
            return conflictResponse("repository_without_commits", "the repository has no commits yet");
          }
          return errorResponse(error);
        }
      }

      if (pathname === "/api/workspace/rename" || pathname === "/api/workspace/move" || pathname === "/api/workspace/close") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { workspace_id?: unknown; label?: unknown; insert_index?: unknown; close_group?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.workspace_id !== "string" || payload.workspace_id.length === 0) {
          return badRequest("missing_workspace_id", "workspace_id is required");
        }
        if (pathname === "/api/workspace/close" && payload.close_group !== undefined && typeof payload.close_group !== "boolean") {
          return badRequest("invalid_close_group", "close_group must be a boolean");
        }
        if (pathname === "/api/workspace/rename") {
          // herdr would keep an empty label, and the sidebar row would show no name
          const label = typeof payload.label === "string" ? payload.label.trim() : "";
          if (label === "") return badRequest("missing_label", "label is required");
          if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
          payload.label = label;
        }
        if (pathname === "/api/workspace/move" && (typeof payload.insert_index !== "number" || !Number.isInteger(payload.insert_index) || payload.insert_index < 0)) {
          return badRequest("invalid_index", "insert_index must be a non-negative integer");
        }
        try {
          if (pathname === "/api/workspace/rename") await workspaceRename(payload.workspace_id, payload.label as string);
          else if (pathname === "/api/workspace/move") await workspaceMove(payload.workspace_id, payload.insert_index as number);
          else await workspaceClose(payload.workspace_id, undefined, payload.close_group === true);
          // a closed workspace's panes send no exit: without this, clients learn of it only after
          // the collector's structure debounce, and the closed workspace stays on screen meanwhile
          if (pathname === "/api/workspace/close") broadcastAll({ type: "session-changed" });
          return jsonResponse({ ok: true });
        } catch (error) {
          return errorResponse(error);
        }
      }

      // herdr's prefix+shift+t and prefix+shift+x: a tab's name, and a tab closed with every pane in it
      if (pathname === "/api/tab/rename" || pathname === "/api/tab/close" || pathname === "/api/tab/move") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { tab_id?: unknown; label?: unknown; insert_index?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.tab_id !== "string" || payload.tab_id.length === 0) return badRequest("missing_tab_id", "tab_id is required");
        if (pathname === "/api/tab/move" && (typeof payload.insert_index !== "number" || !Number.isSafeInteger(payload.insert_index) || payload.insert_index < 0)) {
          return badRequest("invalid_index", "insert_index must be a non-negative safe integer");
        }
        try {
          if (pathname === "/api/tab/move") {
            const moved = await tabMove(payload.tab_id, payload.insert_index as number);
            broadcastAll({ type: "session-changed" });
            return jsonResponse({ ok: true, tabs: moved.tabs } satisfies TabMoved);
          }
          if (pathname === "/api/tab/rename") {
            // herdr would keep an empty label as the tab's name, and its own tab row would show nothing
            const label = typeof payload.label === "string" ? payload.label.trim() : "";
            if (label === "") return badRequest("missing_label", "label is required");
            if (label.length > MAX_LABEL_CHARS) return badRequest("label_too_long", `label must be at most ${MAX_LABEL_CHARS} characters`);
            await tabRename(payload.tab_id, label);
            // no pane event follows a rename, so the clients are told here
            broadcastAll({ type: "session-changed" });
          } else {
            // herdr emits pane.closed for the tab's panes, and the collector tells the clients
            await tabClose(payload.tab_id);
          }
          return jsonResponse({ ok: true });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/plugins/actions") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        try {
          const [plugins, actions] = await Promise.all([pluginList(), pluginActionList()]);
          const body: PluginActionsResponse = {
            plugins: plugins.map((plugin) => ({
              plugin_id: plugin.plugin_id,
              name: plugin.name,
              version: plugin.version,
              description: plugin.description ?? null,
              enabled: plugin.enabled,
              // herdr lists another platform's actions too and refuses them: platform_unsupported
              actions: actions
                .filter((action) => action.plugin_id === plugin.plugin_id && (!action.platforms || action.platforms.includes(PLUGIN_PLATFORM)))
                .map((action) => ({ action_id: action.action_id, title: action.title, description: action.description ?? null, contexts: action.contexts ?? [] })),
            })),
          };
          return jsonResponse(body);
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/plugin/action" && request.method === "GET") {
        const pluginId = url.searchParams.get("plugin_id");
        const logId = url.searchParams.get("log_id");
        if (!pluginId) return badRequest("missing_plugin_id", "plugin_id is required");
        if (!logId) return badRequest("missing_log_id", "log_id is required");
        try {
          const log = await pluginLogEntry(logId, (limit) => pluginLogList(pluginId, limit));
          return jsonResponse(await pluginActionResult(log, () => livePaneIds()));
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/plugin/action") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use GET or POST");
        let payload: { plugin_id?: unknown; action_id?: unknown; pane_id?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.plugin_id !== "string" || payload.plugin_id.length === 0) return badRequest("missing_plugin_id", "plugin_id is required");
        if (typeof payload.action_id !== "string" || payload.action_id.length === 0) return badRequest("missing_action_id", "action_id is required");
        if (payload.pane_id !== undefined && (typeof payload.pane_id !== "string" || payload.pane_id.length === 0)) return badRequest("invalid_pane_id", "pane_id must be a pane's ID");
        try {
          let context: PluginInvocationContext | undefined;
          if (payload.pane_id !== undefined) {
            const snapshot = await sessionSnapshot();
            const pane = snapshot.panes.find((entry) => entry.pane_id === payload.pane_id);
            // herdr would run the action with whatever ID it was handed
            if (!pane) throw new HerdrError("pane_not_found", `pane ${payload.pane_id} not found`);
            context = pluginPaneContext(snapshot, pane);
          }
          const pluginId = payload.plugin_id;
          const invoked = await pluginActionInvoke(pluginId, payload.action_id, context);
          return jsonResponse(await waitForPluginAction(
            invoked.log,
            options.pluginActionWaitMs ?? PLUGIN_ACTION_WAIT_MS,
            (timeoutMs) => pluginLogList(pluginId, PLUGIN_LOG_LIMIT, undefined, timeoutMs),
            livePaneIds,
          ));
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/rename") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { pane_id?: unknown; label?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
        if (typeof payload.label !== "string") return badRequest("missing_label", "label is required");
        try {
          await paneRename(payload.pane_id, payload.label.length === 0 ? null : payload.label);
          return jsonResponse({ ok: true });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/agent/rename") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: Partial<Record<keyof AgentRenameRequest, unknown>>;
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
        if (payload.name !== null && typeof payload.name !== "string") return badRequest("invalid_name", "name must be a string, or null to clear it");
        // the rule and the uniqueness are herdr's: its refusal comes back as it is
        try {
          await agentRename(payload.pane_id, payload.name);
          return jsonResponse({ ok: true });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/commands" || pathname === "/api/pane/files") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        try {
          const context = await paneContext(paneId);
          if (pathname === "/api/pane/commands") {
            // herdr names an omo pane `pi` while omo waits: pi's commands and templates are not omo's
            const agent = context.agent === "pi" && await paneRunsOmo(paneId) ? "omo" : context.agent;
            return jsonResponse({ commands: paneCommands(agent, context.cwd) });
          }
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw === null ? 20 : Number(limitRaw);
          if (!Number.isInteger(limit) || limit < 1) return badRequest("invalid_limit", "limit must be a positive integer");
          return jsonResponse({ files: await paneFiles(context.cwd, url.searchParams.get("q") ?? "", Math.min(limit, 100)) });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/omo-tasks") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        const session = omo.sessionOf(paneId);
        // server_time: the browser's clock can differ from this PC's, and the list says how long tasks ran
        const server_time = new Date().toISOString();
        if (session === null) {
          // Check the current pane before returning OpenCode's cached child sessions. Claude's
          // transcript is found here if it has not been looked up yet, for a second at most.
          const seen: { pane?: HerdrPane } = {};
          if (opencode.tracks(paneId) || claudeAgents.sessionOf(paneId) === null) {
            await within(1000, (async () => {
              const pane = seen.pane = await paneGet(paneId);
              if (!panePathsAllowed(pane) || (pane.agent ?? pane.agent_session?.agent) === "opencode") return;
              if (claudeAgents.sessionOf(paneId) === null) await claudeAgents.ensure(pane);
            })());
          }
          if (seen.pane && (seen.pane.agent ?? seen.pane.agent_session?.agent) === "opencode") {
            return jsonResponse({ tasks: opencode.activityOf(seen.pane).tasks, runs: [], server_time });
          }
          const claude = claudeAgents.sessionOf(paneId);
          return jsonResponse({ tasks: claude === null ? [] : claudeSubagents(claude.path, claude.live, Date.now(), claude.startedAt), runs: [], server_time });
        }
        return jsonResponse({ tasks: omoTasks(session.cwd, session.sessionId, processAlive), runs: omoRuns(session.cwd, session.sessionId), server_time });
      }

      if (pathname === "/api/pane/plan") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        // the pane as herdr has it now, for a second at most: one the background lookup has not got to yet is looked
        // up here, and so is one that runs another session than the one its transcript was found for.
        // An OmO pane reads as `claude` in herdr's own snapshot: its plan is no Claude task list
        const seen: { pane?: HerdrPane } = {};
        if (omo.sessionOf(paneId) === null) {
          await within(1000, (async () => {
            const pane = seen.pane = (await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === paneId);
            if (pane === undefined || !panePathsAllowed(pane) || plans.known(pane)) return;
            if ((pane.agent ?? pane.agent_session?.agent) === "opencode") return;
            if (pane.agent === "claude") await claudeAgents.ensure(pane);
            await plans.ensure(pane, true);
          })());
        }
        // only the pane as herdr has it now is told its plan: one herdr did not answer for in time, no longer has, or has
        // in a session not looked up yet is told none, never the plan read before (session-plan.ts planOf)
        const steps = (seen.pane?.agent ?? seen.pane?.agent_session?.agent) === "opencode" ? opencode.activityOf(seen.pane).steps : plans.planOf(seen.pane);
        const answer: PanePlan = { plan: steps === null ? null : { steps }, server_time: new Date().toISOString() };
        return jsonResponse(answer);
      }

      if (pathname === "/api/pane/read") {
        if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        const linesRaw = url.searchParams.get("lines");
        const lines = linesRaw === null ? undefined : Number(linesRaw);
        if (lines !== undefined && !Number.isFinite(lines)) {
          return badRequest("invalid_lines", "lines must be a number");
        }
        // herdr knows these enums and has its own answer for a wrong one, but a read this
        // route never meant to make is refused here rather than sent on as a guess
        const source = url.searchParams.get("source") ?? "visible";
        if (!READ_SOURCES.has(source)) return badRequest("invalid_source", `source must be one of ${[...READ_SOURCES].join(", ")}`);
        const format = url.searchParams.get("format") ?? "text";
        if (!READ_FORMATS.has(format)) return badRequest("invalid_format", `format must be one of ${[...READ_FORMATS].join(", ")}`);
        try {
          const read = await paneRead({ paneId, source: source as ReadSource, format: format as ReadFormat, ...(lines === undefined ? {} : { lines }) });
          return jsonResponse({ read });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/find") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: unknown;
        try { payload = await request.json(); }
        catch { return badRequest("invalid_json", "request body must be JSON"); }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
        if (typeof payload.query !== "string" || payload.query.length === 0 || payload.query.length > 1024) return badRequest("invalid_query", "query must contain 1 to 1024 characters");
        if (payload.direction !== "forward" && payload.direction !== "backward") return badRequest("invalid_direction", "direction must be forward or backward");
        if (payload.jump !== undefined && typeof payload.jump !== "boolean") return badRequest("invalid_jump", "jump must be a boolean");
        const point = (value: unknown): value is { row: number; col: number } =>
          isJsonObject(value) && isCount(value.row) && value.row <= 0xffffffff && isCount(value.col) && value.col <= 0xffff;
        const previous = payload.previous;
        if (previous !== undefined && (!isJsonObject(previous) || !point(previous.start) || !point(previous.end) || !isCount(payload.content_revision))) {
          return badRequest("invalid_previous", "previous requires two history cells and content_revision");
        }
        if (payload.content_revision !== undefined && !isCount(payload.content_revision)) return badRequest("invalid_revision", "content_revision must be a non-negative integer");
        try {
          return jsonResponse(await paneFind({
            pane_id: payload.pane_id, query: payload.query, direction: payload.direction,
            ...(payload.jump !== undefined ? { jump: payload.jump } : {}),
            ...(isJsonObject(previous) && point(previous.start) && point(previous.end) ? { previous: { start: previous.start, end: previous.end } } : {}),
            ...(payload.content_revision !== undefined ? { content_revision: payload.content_revision } : {}),
          }));
        } catch (error) {
          if (error instanceof HerdrError && error.code === "stale_content") return conflictResponse(error.code, error.message);
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/scroll") {
        if (request.method === "GET") {
          const paneId = url.searchParams.get("pane_id");
          if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
          try {
            return jsonResponse({ scroll: await paneScrollInfo(paneId) });
          } catch (error) {
            return errorResponse(error);
          }
        }
        if (request.method !== "POST") return badRequest("method_not_allowed", "use GET or POST");
        let payload: { pane_id?: unknown; offset_from_bottom?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
        if (!isCount(payload.offset_from_bottom)) return badRequest("invalid_offset", "offset_from_bottom must be a non-negative integer");
        try {
          return jsonResponse({ scroll: await paneScroll(payload.pane_id, payload.offset_from_bottom) });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/selection") {
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        const [anchorRow, anchorCol, cursorRow, cursorCol] = ["anchor_row", "anchor_col", "cursor_row", "cursor_col"]
          .map((name) => { const raw = url.searchParams.get(name); return raw === null || raw === "" ? NaN : Number(raw); });
        if (![anchorRow, anchorCol, cursorRow, cursorCol].every(isCount)) {
          return badRequest("invalid_range", "anchor_row, anchor_col, cursor_row and cursor_col must be non-negative integers");
        }
        try {
          const text = await paneSelectionRead(paneId, { row: anchorRow!, col: anchorCol! }, { row: cursorRow!, col: cursorCol! });
          return jsonResponse({ text });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/conversation/tool-output") {
        const paneId = url.searchParams.get("pane_id");
        const ref = url.searchParams.get("ref");
        if (!paneId || !ref) return badRequest("missing_parameter", "pane_id and ref query parameters are required");
        try {
          const output = await toolOutput(paneId, ref, options.codexHome, options.opencodeDb, options.hermesHome, options.grokHome);
          if (output === null) return jsonResponse({ error: { code: "output_not_found", message: "no such tool call in this pane's conversation" } }, 404);
          // a tool call's id names its output for good; OpenCode's ref names a place in a row it rewrites in place
          const cacheControl = (OPENCODE_TOOL_REF.test(ref) || /^grok:/.test(ref)) ? "private, no-store" : "private, max-age=86400, immutable";
          return new Response(output, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cacheControl, "x-content-type-options": "nosniff" } });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/conversation/image") {
        const paneId = url.searchParams.get("pane_id");
        const ref = url.searchParams.get("ref");
        if (!paneId || !ref) return badRequest("missing_parameter", "pane_id and ref query parameters are required");
        try {
          const image = await conversationImage(paneId, ref, options.codexHome, options.opencodeDb);
          if (image === null) return jsonResponse({ error: { code: "image_not_found", message: "no such image in this pane's conversation" } }, 404);
          // Claude embeds immutable bytes; Codex files and OpenCode tool-image ordinals can change.
          const cacheControl = ref.startsWith("codex-") || ref.startsWith("opencode:") ? "private, no-store" : "private, max-age=86400, immutable";
          return new Response(image.bytes, { headers: { "content-type": image.mediaType, "cache-control": cacheControl, "x-content-type-options": "nosniff" } });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/conversation") {
        const paneId = url.searchParams.get("pane_id");
        if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
        const page = {
          before: url.searchParams.get("before") ?? undefined,
          since: url.searchParams.get("since") ?? undefined,
          from: url.searchParams.get("from") ?? undefined,
        };
        try {
          const { version, ...conversation } = await paneConversation(paneId, options.codexHome, page, options.devinDbPath, options.opencodeDb, options.hermesHome, options.grokHome);
          // no-store keeps the browser's own cache out of it, so the chat sees the 304.
          // weak: the same answer goes out gzipped or plain (compress.ts), which are not the same bytes
          const etag = `W/"${version}"`;
          const headers = { etag, "cache-control": "no-store" };
          if (request.headers.get("if-none-match")?.replace(/^W\//, "") === etag.slice(2)) return new Response(null, { status: 304, headers });
          return jsonResponse(conversation, 200, headers);
        } catch (error) {
          if (error instanceof HistoryChanged || error instanceof DevinHistoryChanged) return jsonResponse({ error: { code: "history_changed", message: error.message } }, 409);
          // an unrecognized pane is not an error: the client falls back to the
          // scrollback transcript, exactly like chatmux's terminal fallback
          if (error instanceof ConversationUnavailable) return jsonResponse({ source: "scrollback", turns: [] });
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/input" || pathname === "/api/pane/keys") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { pane_id?: string; text?: string; keys?: string[] };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
        try {
          if (!companySessionActive(companySession)) return unauthorizedJson();
          if (pathname === "/api/pane/input") {
            if (typeof payload.text !== "string") return badRequest("missing_text", "text is required");
            await paneSendText(payload.pane_id, payload.text, undefined, companySendGuard(companySession));
          } else {
            if (!Array.isArray(payload.keys) || !payload.keys.every((key) => typeof key === "string")) return badRequest("missing_keys", "keys must be an array");
            await paneSendKeys(payload.pane_id, payload.keys, undefined, companySendGuard(companySession));
          }
          return jsonResponse({ ok: true });
        } catch (error) {
          if (!companySessionActive(companySession)) return unauthorizedJson();
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/close") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { pane_id?: string };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
        try {
          // herdr emits pane.closed -> the collector broadcasts session-changed, so
          // every client refetches and the pane leaves sidebars on its own
          await paneClose(payload.pane_id);
          // the pane is gone: whatever its chat parsed is released with it (server/conversation.ts)
          forgetPaneTranscriptState(payload.pane_id);
          return jsonResponse({ ok: true });
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/layout/ratio") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { tab_id?: unknown; path?: unknown; ratio?: unknown };
        try { payload = (await request.json()) as typeof payload; }
        catch { return badRequest("invalid_json", "request body must be JSON"); }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.tab_id !== "string" || !payload.tab_id.trim()) return badRequest("missing_tab_id", "tab_id is required");
        if (!Array.isArray(payload.path) || !payload.path.every((step) => typeof step === "boolean")) return badRequest("invalid_path", "path must be an array of booleans");
        if (typeof payload.ratio !== "number" || !Number.isFinite(payload.ratio) || payload.ratio < 0.1 || payload.ratio > 0.9) return badRequest("invalid_ratio", "ratio must be a number from 0.1 to 0.9");
        try {
          await layoutSetSplitRatio(payload.tab_id, payload.path, payload.ratio);
          return jsonResponse({ ok: true });
        } catch (error) { return errorResponse(error); }
      }

      // herdr's own layout operations, as its TUI has them: prefix+v and prefix+- (split), prefix+z
      // (zoom), prefix+shift+hjkl (swap), its resize mode, and pane clear. Each is one herdr RPC. No
      // answer carries the layout: a new pane reaches every client through the collector's
      // pane.created subscription and a moved border, zoom or swap through its layout.updated one,
      // both as session-changed, the same way the TUI's own changes do.
      if (pathname === "/api/pane/split" || pathname === "/api/pane/zoom" || pathname === "/api/pane/swap" || pathname === "/api/pane/resize" || pathname === "/api/pane/clear" || pathname === "/api/pane/focus") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { pane_id?: unknown; direction?: unknown; target_pane_id?: unknown; focus?: unknown; mode?: unknown; amount?: unknown };
        try {
          payload = (await request.json()) as typeof payload;
        } catch {
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
        const paneId = payload.pane_id;
        try {
          if (pathname === "/api/pane/focus") {
            await paneFocus(paneId);
            return jsonResponse({ ok: true });
          }
          if (pathname === "/api/pane/split") {
            if (payload.direction !== "right" && payload.direction !== "down") return badRequest("invalid_direction", "direction must be right or down");
            if (payload.focus !== undefined && typeof payload.focus !== "boolean") return badRequest("invalid_focus", "focus must be a boolean");
            const pane = await paneSplit(paneId, payload.direction, payload.focus === true);
            return jsonResponse({ ok: true, pane } satisfies PaneSplit);
          }
          if (pathname === "/api/pane/zoom") {
            if (payload.mode !== undefined && payload.mode !== "toggle" && payload.mode !== "on" && payload.mode !== "off") return badRequest("invalid_mode", "mode must be toggle, on or off");
            const zoom = await paneZoom(paneId, payload.mode ?? "toggle");
            return jsonResponse({ ok: true, zoomed: zoom.zoomed, changed: zoom.changed, reason: zoom.reason } satisfies PaneZoomed);
          }
          if (pathname === "/api/pane/clear") {
            await paneClear(paneId);
            return jsonResponse({ ok: true });
          }
          if (pathname === "/api/pane/swap") {
            if (payload.target_pane_id !== undefined && payload.direction !== undefined) return badRequest("invalid_pane_swap", "provide exactly one of direction or target_pane_id");
            if (payload.target_pane_id !== undefined) {
              if (typeof payload.target_pane_id !== "string" || !payload.target_pane_id.trim()) return badRequest("invalid_target_pane_id", "target_pane_id must be a non-empty string");
            } else if (!isPaneDirection(payload.direction)) return badRequest("invalid_direction", "direction must be left, right, up or down");
            const swap = typeof payload.target_pane_id === "string"
              ? await paneSwapWith(paneId, payload.target_pane_id)
              : await paneSwap(paneId, payload.direction as PaneDirection);
            return jsonResponse({ ok: true, changed: swap.changed, reason: swap.reason, target_pane_id: swap.target_pane_id } satisfies PaneSwapped);
          }
          if (!isPaneDirection(payload.direction)) return badRequest("invalid_direction", "direction must be left, right, up or down");
          // a share of the split the border belongs to, as herdr counts it, and no more than the
          // half herdr would quietly cap it to (shared/protocol.ts); its own default when absent
          if (payload.amount !== undefined && !(typeof payload.amount === "number" && Number.isFinite(payload.amount) && payload.amount > 0 && payload.amount <= 0.5)) {
            return badRequest("invalid_amount", "amount must be a number above 0 and at most 0.5");
          }
          const resize = await paneResize(paneId, payload.direction, payload.amount);
          return jsonResponse({ ok: true, changed: resize.changed, reason: resize.reason } satisfies PaneResized);
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname === "/api/pane/image") {
        if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
        let payload: { pane_id?: string; content_type?: string; data_base64?: string; name?: string };
        try {
          payload = JSON.parse(await readImageBody(request)) as typeof payload;
        } catch (error) {
          if (error instanceof PasteImageError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
          return badRequest("invalid_json", "request body must be JSON");
        }
        if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
        if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
        if ((payload.content_type !== undefined && typeof payload.content_type !== "string")
          || (payload.data_base64 !== undefined && typeof payload.data_base64 !== "string")
          || (payload.name !== undefined && typeof payload.name !== "string")) {
          return badRequest("invalid_image", "content_type, data_base64 and name must be strings");
        }
        try {
          const path = await savePaneImage({
            paneId: payload.pane_id,
            contentType: payload.content_type ?? "",
            dataBase64: payload.data_base64 ?? "",
            name: payload.name,
          });
          return jsonResponse({ ok: true, path });
        } catch (error) {
          if (error instanceof PasteImageError) {
            return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
          }
          return errorResponse(error);
        }
      }

      if (pathname.startsWith("/api/pane/prompt")) {
        try {
          const response = await handlePromptRequest(request, url, {
            serialize, codexHome: options.codexHome, claudeTranscript: (paneId) => claudeAgents.sessionOf(paneId)?.path ?? null,
            readOnly, maySend: companySendGuard(companySession),
          });
          if (response) return response;
        } catch (error) {
          return errorResponse(error);
        }
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${pathname}` } }, 404);
      }

      // static client - public even when the API is gated, so the login UI can load
      return serveStatic(pathname, request.headers.get("accept-encoding"), companyMode);
      })();
      if (companyMode && response !== undefined && new URL(request.url).pathname.startsWith("/api/")) {
        response.headers.set("cross-origin-resource-policy", "same-origin");
        response.headers.set("x-content-type-options", "nosniff");
        response.headers.set("referrer-policy", "no-referrer");
        response.headers.set("cache-control", "private, no-store");
      }
      return compressResponse(request, response);
    },

    websocket: {
      // This transport cap also covers clients that predate application ACKs.
      backpressureLimit: OUTPUT_HARD_BYTES,
      closeOnBackpressureLimit: true,
      drain(client) {
        for (const paneId of client.data.attached.keys()) reconcileOutput(paneId);
      },
      async open(client) {
        if (companyAuth && client.data.companySession) {
          client.data.unwatchCompany = companyAuth.watch(client.data.companySession, () => {
            client.data.closing = true;
            holdPending(client);
            client.close(1008, "Company session ended");
          });
          if (client.data.closing) return;
        }
        if (devices && client.data.deviceId) {
          client.data.unwatchDevice = devices.onRevoke(client.data.deviceId, () => {
            client.data.revoked = true;
            client.data.closing = true;
            killWatches(client);
            clients.delete(client);
            present.delete(client);
            for (const paneId of client.data.attached.keys()) detach(paneId, client);
            client.data.attached.clear();
            client.data.conversationInterests.clear();
            client.data.output.clear();
            client.data.relay?.close(1008, "Device access revoked");
            client.close(1008, "Device access revoked");
          });
          if (client.data.revoked) return;
        }
        if (client.data.relay) { client.data.relay.bind(client as ServerWebSocket<unknown>); return; }
        clients.add(client);
        try {
          send(client, { type: "snapshot", snapshot: await clientSnapshot(), features: SERVER_FEATURES });
        } catch (error) {
          const code = error instanceof HerdrError ? error.code : "snapshot_failed";
          send(client, { type: "error", code, message: error instanceof Error ? error.message : String(error) });
        }
      },

      async message(client, raw) {
        if (stopped || client.data.closing || !companySessionActive(client.data.companySession)) return;
        // read here for a relayed connection too: alerts for every PC go out from this server
        const presence = presenceOf(raw);
        if (presence === true) present.add(client);
        else if (presence === false) present.delete(client);
        if (client.data.relay) { client.data.relay.message(raw); return; }
        if (presence !== null) return;
        let message: ClientMessage;
        try {
          message = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          send(client, { type: "error", code: "invalid_json", message: "message must be JSON" });
          return;
        }
        try {
          switch (message.type) {
            // liveness only: any role, no herdr call, nothing to wait behind
            case "ping": {
              if (!Number.isSafeInteger(message.id)) {
                send(client, { type: "error", code: "invalid_ping", message: "id must be an integer" });
                break;
              }
              send(client, { type: "pong", id: message.id });
              break;
            }
            case "watch": {
              const geometry = validGeometry(message.cols, message.rows);
              if (!geometry) {
                send(client, { type: "error", code: "invalid_geometry", message: "cols and rows must be integers in 1..1000" });
                break;
              }
              const paneId = message.pane_id;
              client.data.watches.get(paneId)?.kill();
              client.data.watches.delete(paneId);
              try {
                const watch = new PaneWatch({
                  paneId,
                  ...geometry,
                  socketPath: herdrSocketPath(),
                  onFrame: (data) => send(client, { type: "watch-data", pane_id: paneId, data }),
                  onEnd: () => {
                    if (client.data.watches.get(paneId) !== watch) return;
                    client.data.watches.delete(paneId);
                    send(client, { type: "watch-end", pane_id: paneId });
                  },
                });
                client.data.watches.set(paneId, watch);
              } catch (error) {
                console.warn(`[watch] ${paneId} could not start: ${error instanceof Error ? error.message : String(error)}`);
                send(client, { type: "watch-end", pane_id: paneId });
              }
              break;
            }
            case "unwatch": {
              client.data.watches.get(message.pane_id)?.kill();
              client.data.watches.delete(message.pane_id);
              break;
            }
            case "attach": {
              if (message.flow_control !== undefined && message.flow_control !== "ack") {
                send(client, { type: "error", code: "invalid_flow_control", message: "flow_control must be ack" });
                break;
              }
              const geometry = validGeometry(message.cols, message.rows);
              if (!geometry) {
                send(client, { type: "error", code: "invalid_geometry", message: "cols and rows must be integers in 1..1000" });
                break;
              }
              // record the pane before the await: a detach (switching panes) or a close
              // that lands while the terminal is looked up must cancel this attach, and
              // neither can see a client that only joins the attachment afterwards
              const claim = client.data.attached.get(message.pane_id) ?? { keepSize: false };
              claim.keepSize = message.keep_size === true;
              if (!client.data.attached.has(message.pane_id)) client.data.attached.set(message.pane_id, claim);
              let attachment: PaneAttachment;
              try {
                // a covered grid (keep_size) creates the pty at the pane's own size, as an observer does
                attachment = await ensureAttachment(message.pane_id, geometry.cols, geometry.rows, client.data.mode === "observe" || message.keep_size === true);
              } catch (error) {
                if (client.data.attached.get(message.pane_id) === claim) {
                  client.data.attached.delete(message.pane_id);
                  client.data.conversationInterests.delete(message.pane_id);
                  releaseConversation(message.pane_id);
                }
                throw error;
              }
              if (stopped || client.data.closing || client.data.attached.get(message.pane_id) !== claim) {
                releaseUnclaimed(message.pane_id, attachment);
                break;
              }
              // A pane that ended during creation must not gain clients or revive interest.
              if (attachments.get(message.pane_id) !== attachment) {
                client.data.attached.delete(message.pane_id);
                client.data.conversationInterests.delete(message.pane_id);
                releaseConversation(message.pane_id);
                send(client, { type: "pty-exit", pane_id: message.pane_id, code: null });
                break;
              }
              // An idempotent attach must not replay terminal bytes a second time.
              const alreadyAttached = attachment.clients.has(client);
              attachment.clients.add(client);
              if (!alreadyAttached && message.flow_control === "ack") client.data.output.set(message.pane_id, new OutputWindow());
              // a mirrored screen is drawn for the pane's own grid: the client takes that size
              // before the screen, or the rows would wrap in a grid of another width
              if (attachment.mirror) send(client, { type: "pane-geometry", pane_id: message.pane_id, cols: attachment.cols, rows: attachment.rows, fixed: true });
              // hand the newcomer the current screen it would otherwise have missed
              // (a mirror keeps its latest screen whole; a pty keeps a bounded tail of its stream)
              const replay = attachment.mirror ? attachment.mirror.current ?? "" : attachment.replay.text();
              if (!alreadyAttached && replay) {
                client.data.output.get(message.pane_id)?.join(replay, client.getBufferedAmount());
                sendOutput(client, message.pane_id, replay);
              }
              // a pane waiting for another web bridge to let go says so to each newcomer, too
              if (!alreadyAttached && attachment.held) send(client, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: message.pane_id });
              reconcileOutput(message.pane_id);
              if (client.data.closing) break;
              if (attachment.ready && !attachment.held) send(client, { type: "input-ready", pane_id: message.pane_id });
              // a company mirror waiting for herdr to restore its pane: the newcomer is told what the others were
              else if (companyMode && attachment.mirror && !alreadyAttached) send(client, { type: "pty-exit", pane_id: message.pane_id, code: null });
              if (attachment.mirror) break;
              if (client.data.mode === "interact" && !claim.keepSize) {
                // an operator's viewport owns the shared grid
                drivePty(message.pane_id, client, geometry.cols, geometry.rows);
              } else {
                // a covered grid is not a terminal showing: a release never hands the pty to it
                attachment.grids.delete(client);
                // an observer, or a grid the chat lens covers, adopts the grid the operators left behind
                send(client, {
                  type: "pane-geometry",
                  pane_id: message.pane_id,
                  cols: attachment.cols,
                  rows: attachment.rows,
                });
              }
              break;
            }
            case "take-over": {
              if (client.data.mode === "observe") {
                send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
                break;
              }
              const attachment = attachments.get(message.pane_id);
              if (attachment?.clients.has(client)) attachment.takeOver?.(client);
              break;
            }
            case "detach": {
              client.data.attached.delete(message.pane_id);
              detach(message.pane_id, client);
              break;
            }
            case "conversation-watch": {
              if (typeof message.pane_id !== "string" || message.pane_id.trim() === "" || typeof message.enabled !== "boolean") {
                send(client, { type: "error", code: "invalid_conversation_watch", message: "pane_id must be a nonempty string and enabled must be a boolean" });
                break;
              }
              if (message.enabled) {
                if (!client.data.attached.has(message.pane_id)) {
                  send(client, { type: "error", code: "not_attached", message: "conversation interest requires an attached pane", pane_id: message.pane_id });
                  break;
                }
                client.data.conversationInterests.add(message.pane_id);
                conversations.watch(message.pane_id);
              } else {
                client.data.conversationInterests.delete(message.pane_id);
                releaseConversation(message.pane_id);
              }
              break;
            }
            case "pty-ack": {
              // Observers may acknowledge output, but never input or resize it.
              const window = client.data.output.get(message.pane_id);
              if (window && window.id === message.stream_id && !window.acknowledge(message.stream_id, message.offset)) {
                send(client, { type: "error", code: "invalid_ack", message: "offset must acknowledge bytes already sent" });
                break;
              }
              reconcileOutput(message.pane_id);
              break;
            }
            case "input": {
              if (client.data.mode === "observe") {
                send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
                break;
              }
              // typing goes straight through the pty, unless a composer message is still in
              // flight: then it waits its turn and goes the message's own way (send_text), since
              // the pty holds a lone ESC ~150ms and a Stop would overtake nothing
              // typing reaches an attached pane only, queued or not
              const attachment = attachments.get(message.pane_id);
              const stop = message.stop === true && message.text === "\u001b";
              const inputFailed = (error?: unknown) => {
                if (!clients.has(client)) return;
                if (companyMode && stop && error instanceof HerdrError && ["agent_not_ready", "agent_blocked"].includes(error.code)) {
                  send(client, { type: "error", code: error.code, message: error.message, pane_id: message.pane_id });
                } else {
                  send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
                }
              };
              // without a pty (Windows: no terminal, or a mirrored one) typing, the key bar's Enter,
              // Stop and arrows go through herdr itself, each in its turn behind a message in flight.
              // The turn is taken before herdr is asked what it can do: a message sent while
              // that answer is on its way must not overtake the typing.
              if (terminalAttachKnown === false || (!attachment && terminalAttachKnown === null)) {
                // an attach this client is not a member of owns this pane's screen, and typing
                // here would reach past it — the same refusal the pty branch below makes. A
                // pane with no attachment at all is left as it was: that is the key bar, and
                // an older bridge's composer send, neither of which attaches first.
                if (attachment && !attachment.clients.has(client)) {
                  send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
                  break;
                }
                const text = message.text;
                // typed into this attach, or into none: one left meanwhile (even attached again) takes none of it
                const origin = attachment?.clients.has(client) ? attachment : undefined;
                const claim = client.data.attached.get(message.pane_id);
                const roles = client.data.roles;
                const generation = origin?.generation;
                // checked again right before herdr is written to: its connect is awaited (#545)
                // and into the same attach, or still none: one made while this waited is someone else's (#732)
                const allowed = () => mayType(client) && client.data.roles === roles && client.data.attached.get(message.pane_id) === claim
                  && (!companyMode || !origin || (origin.ready && origin.generation === generation))
                  && sameAttachment(origin, attachments.get(message.pane_id), client);
                void serialize(message.pane_id, async () => {
                  // a herdr that attaches: typing reaches an attached pane only
                  if (await terminalAttach()) { inputFailed(); return; }
                  // a pasted block asks herdr what the pane runs, so it is shaped before the checks below
                  const shaped = await mirrorInput(text, async () => (await paneContext(message.pane_id)).agent);
                  if (client.data.attached.get(message.pane_id) !== claim
                    || !sameAttachment(origin, attachments.get(message.pane_id), client)) { inputFailed(); return; }
                  // nothing typed outlives its connection
                  if (!clients.has(client)) return;
                  authorizeSocket(client);
                  if (companyMode && stop) await requireCompanyChatInput(await paneGet(message.pane_id), undefined, { stop: true });
                  await paneSendText(message.pane_id, shaped, undefined, allowed);
                  // the echo is read at once, not at the mirror's next idle read
                  attachments.get(message.pane_id)?.mirror?.poke();
                }).catch(inputFailed);
                break;
              }
              // another web bridge has this pane's terminal: nothing typed here reaches it
              if (!attachment?.clients.has(client) || !attachment.ready || attachment.held) {
                send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
                break;
              }
              const typedIntoPty = (text: string) => {
                lastTyped.set(message.pane_id, Date.now());
                if (text.endsWith("\x1b")) typedEscape.add(message.pane_id); else typedEscape.delete(message.pane_id);
                if (lastTyped.size > 64) {
                  for (const [pane, at] of lastTyped) if (Date.now() - at > TYPED_SETTLE_MS) { lastTyped.delete(pane); typedEscape.delete(pane); }
                }
              };
              // the composer's Stop: a message sent right after it must not reach the agent first, and a
              // pty write only queues the ESC in the sidecar, so it goes the message's own way (send_text)
              // in the pane's turn. Plain typing, a terminal ESC included, keeps the pty's FIFO order.
              if (paneQueues.has(message.pane_id) || stop) {
                const text = message.text;
                // a click or a wheel (a click replayed behind a held arrow) is the attach's own mouse:
                // herdr encodes it for the program's mouse mode, send_text would type its bytes (#667)
                const mouse = isMouseReport(text);
                // typed into this attach: one that ended meanwhile (and was attached again) takes none of it
                const pty = attachment.pty;
                const claim = client.data.attached.get(message.pane_id);
                const roles = client.data.roles;
                const generation = attachment.generation;
                const allowed = () => mayType(client) && client.data.roles === roles && attachments.get(message.pane_id) === attachment && attachment.pty === pty
                  && attachment.generation === generation
                  && client.data.attached.get(message.pane_id) === claim && attachment.clients.has(client) && attachment.ready && !attachment.held;
                void serialize(message.pane_id, async () => {
                  // behind typing still in the sidecar, as a terminal key waits for it
                  if (stop) await settleAfterTyping(message.pane_id);
                  // held while this waited its turn: it goes nowhere, as unqueued typing would
                  if (attachments.get(message.pane_id) !== attachment || attachment.pty !== pty || attachment.generation !== generation
                    || client.data.attached.get(message.pane_id) !== claim
                    || !attachment.clients.has(client) || !attachment.ready || attachment.held) { inputFailed(); return; }
                  // nothing typed outlives its connection
                  if (!clients.has(client)) return;
                  authorizeSocket(client);
                  if (mouse) {
                    if (!allowed() || !pty.write(text)) { inputFailed(); return; }
                    typedIntoPty(text);
                    return;
                  }
                  if (companyMode && stop) await requireCompanyChatInput(await paneGet(message.pane_id), undefined, { stop: true });
                  await paneSendText(message.pane_id, text, undefined, allowed);
                  // herdr still holds a lone ESC a moment: a message after the Stop waits out the same
                  // settling gap as after a typed one, and checks again for a question before pasting
                  if (stop) typedIntoPty(text);
                }).catch(inputFailed);
              } else {
                authorizeSocket(client);
                if (!attachment.pty.write(message.text)) { inputFailed(); break; }
                typedIntoPty(message.text);
              }
              break;
            }
            case "resize": {
              if (client.data.mode === "observe") {
                send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
                break;
              }
              const geometry = validGeometry(message.cols, message.rows);
              if (!geometry) {
                send(client, { type: "error", code: "invalid_geometry", message: "cols and rows must be integers in 1..1000" });
                break;
              }
              // the pty is still being created (an attach from the chat lens, then the switch to the
              // terminal lens before the terminal was looked up): the resize waits for it. Dropped,
              // it would leave the pty at the pane's own grid under a terminal fitted to another.
              const claim = client.data.attached.get(message.pane_id);
              if (claim) claim.keepSize = false;
              const creating = attachments.has(message.pane_id) ? undefined : pendingAttachments.get(message.pane_id);
              if (creating && client.data.attached.has(message.pane_id)) {
                try { await creating; } catch { break; }
                if (client.data.closing || client.data.mode !== "interact" || client.data.attached.get(message.pane_id) !== claim || claim?.keepSize) break;
              }
              drivePty(message.pane_id, client, geometry.cols, geometry.rows);
              break;
            }
            case "release-size": {
              // this client's terminal is hidden, out of use or covered by Chat: if its grid is the pty's, the pty
              // goes back to the latest grid of another interact client still showing the terminal (#472).
              // Nothing to hand it to, or another client drove since: the size stays. Never an error, as
              // an older server ignores the frame.
              if (client.data.mode !== "interact") break;
              const claim = client.data.attached.get(message.pane_id);
              if (!claim) break;
              // Remember the release before looking up the attachment: its initial creation can
              // still be awaiting herdr, and must not revive this hidden grid when it completes.
              claim.keepSize = true;
              const attachment = typeof message.pane_id === "string" ? attachments.get(message.pane_id) : undefined;
              if (!attachment || attachment.mirror) break;
              attachment.grids.delete(client);
              if (attachment.driver !== client) break;
              attachment.driver = undefined;
              const next = [...attachment.grids].reverse().find(([other]) => other.data.mode === "interact"
                && attachment.clients.has(other) && other.data.attached.get(message.pane_id)?.keepSize === false);
              if (next) drivePty(message.pane_id, next[0], next[1].cols, next[1].rows);
              break;
            }
            case "keys": {
              if (client.data.mode === "observe") {
                send(client, { type: "error", code: "read_only", message: "this connection is in observe mode" });
                break;
              }
              const attachment = attachments.get(message.pane_id);
              // Terminal chords belong to the attachment that accepted them, just like input.
              // Unattached RPC keys retain their existing path (including native Windows).
              const origin = attachment?.clients.has(client) ? attachment : undefined;
              const pty = origin?.pty;
              const claim = client.data.attached.get(message.pane_id);
              const roles = client.data.roles;
              const generation = origin?.generation;
              if (attachment?.held) {
                send(client, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: message.pane_id });
                break;
              }
              // an attach still being looked up: its chord has no attachment to belong to yet, and must
              // not take the unattached RPC path around the claim it will be checked against
              if (origin === undefined && claim !== undefined) {
                send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
                break;
              }
              // A key behind keys of the same sender that have not gone out yet joins them, as long as
              // nothing else was queued since: one RPC carries them all, so keys held faster than herdr
              // answers (a slow herdr, a busy PC) never queue up an RPC each, and keep their order.
              const waiting = waitingKeys.get(message.pane_id);
              if (waiting && !waiting.sent && waiting.client === client && waiting.origin === origin && waiting.pty === pty && waiting.claim === claim
                && waiting.generation === generation
                // a key pressed after the sender watched and came back is checked on its own: joined, the
                // batch's older role would refuse it with the rest
                && waiting.roles === roles
                && waiting.run !== null && paneQueues.get(message.pane_id) === waiting.run) {
                // a herdr that stopped answering does not collect keys without end: past this, they are refused
                if (waiting.keys.length + message.keys.length > MAX_WAITING_KEYS) {
                  send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
                  break;
                }
                waiting.keys.push(...message.keys);
                break;
              }
              const batch = { keys: [...message.keys], client: client as unknown, origin: origin as unknown, pty: pty as unknown, claim: claim as unknown, roles, generation, run: null as Promise<unknown> | null, sent: false };
              const run = serialize(message.pane_id, async () => { try {
                // A key goes through herdr's RPC, around the attach pty that typing just went into: it
                // waits for that typing as a composer message does, or it overtakes it (a lone ESC is
                // held there ~150ms). The checks below run after the wait.
                if (origin && !origin.mirror) await settleAfterTyping(message.pane_id);
                // the attach this chord was pressed in is gone (left, replaced, or left and joined again).
                // `input_failed`, as queued typing answers: `input_not_ready` makes the client drop the
                // pane's readiness, and the attach it holds by now has already been told it is ready
                if (origin && (attachments.get(message.pane_id) !== origin || origin.pty !== pty || origin.generation !== generation
                  || client.data.attached.get(message.pane_id) !== claim || !origin.clients.has(client))) {
                  if (clients.has(client)) send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
                  return;
                }
                if (origin && !origin.ready) {
                  if (clients.has(client)) send(client, { type: "error", code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent.", pane_id: message.pane_id });
                  return;
                }
                // held while this waited its turn (the attach was refused after the check above)
                if (attachments.get(message.pane_id)?.held) {
                  send(client, { type: "error", code: "attach_held", message: ATTACH_HELD_MESSAGE, pane_id: message.pane_id });
                  return;
                }
                // a key pressed by a connection that has gone since is not pressed
                if (!clients.has(client)) return;
                authorizeSocket(client);
                // the same checks once more right before herdr is written to: its connect is awaited (#545)
                const allowed = () => mayType(client) && client.data.roles === roles && !attachments.get(message.pane_id)?.held
                  && (!origin || (attachments.get(message.pane_id) === origin && origin.pty === pty && origin.ready && origin.generation === generation
                    && client.data.attached.get(message.pane_id) === claim && origin.clients.has(client)));
                batch.sent = true;
                try {
                  await paneSendKeys(message.pane_id, batch.keys, undefined, allowed);
                } catch (error) {
                  if (!(error instanceof HerdrError && error.code === "cancelled")) throw error;
                  if (clients.has(client)) send(client, { type: "error", code: "input_failed", message: "Terminal input could not be confirmed. Check the terminal before typing again.", pane_id: message.pane_id });
                  return;
                }
                attachments.get(message.pane_id)?.mirror?.poke();
              } finally {
                batch.sent = true;
                if (waitingKeys.get(message.pane_id) === batch) waitingKeys.delete(message.pane_id);
              } });
              batch.run = run;
              waitingKeys.set(message.pane_id, batch);
              await run;
              break;
            }
            case "secret": {
              // Refuse busy panes instead of retaining the secret behind another send.
              const result = (ok: boolean, code?: string) => send(client, {
                type: "secret-result", id: message.id, pane_id: message.pane_id, ok, ...(code ? { code } : {}),
              });
              try {
                if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string"
                  || typeof message.prompt !== "string" || secretPrompt(message.prompt) !== message.prompt || !validSecret(message.secret)) {
                  result(false, "invalid_secret"); break;
                }
                if (client.data.mode === "observe") { result(false, "read_only"); break; }
                const attachment = attachments.get(message.pane_id);
                if (!attachment?.clients.has(client)) { result(false, "not_attached"); break; }
                // Mirrored cleanup uses Backspace on Windows too: only printable ASCII erases reliably.
                if (attachment.mirror && /[^\x20-\x7e]/.test(message.secret)) { result(false, "invalid_secret"); break; }
                if (!attachment.ready || attachment.held) { result(false, "input_not_ready"); break; }
                if (paneQueues.has(message.pane_id)) { result(false, "pane_busy"); break; }
                // the attach this secret was sent from: leaving it (even joining again) takes the secret back
                const claim = client.data.attached.get(message.pane_id);
                // and the pty it saw, and the role it had: a live handoff or a switch away and back
                // during the screen read takes the secret back too (#589)
                const pty = attachment.pty;
                const roles = client.data.roles;
                const generation = attachment.generation;
                await serialize(message.pane_id, async () => {
                  const beforePaste = companyMode && attachment.mirror ? await paneGet(message.pane_id) : undefined;
                  if (companyMode && attachment.mirror && !beforePaste?.terminal_id) { result(false, "prompt_changed"); return; }
                  // A viewport scrolled into history can still show an old password prompt.
                  // Validate the live screen before typing a secret into the current program.
                  const screen = await paneRead({ paneId: message.pane_id, source: "detection", format: "text" });
                  if (client.data.closing || client.data.mode === "observe" || client.data.roles !== roles) { result(false, "read_only"); return; }
                  authorizeSocket(client);
                  if (!attachment.clients.has(client) || attachments.get(message.pane_id) !== attachment
                    || client.data.attached.get(message.pane_id) !== claim) { result(false, "not_attached"); return; }
                  if (!attachment.ready || attachment.held || attachment.pty !== pty || attachment.generation !== generation) { result(false, "input_not_ready"); return; }
                  if (secretPrompt(screen.text, attachment.cols) !== message.prompt) { result(false, "prompt_changed"); return; }
                  if (attachment.mirror) {
                    // A mirrored pane has no pty to type into: the secret is herdr's text, then the
                    // Enter key (a `\r` inside the text is not Enter to every shell). Both are awaited,
                    // so a send herdr refused is answered as failed, not as entered.
                    const allowed = () => mayType(client) && client.data.roles === roles && attachments.get(message.pane_id) === attachment
                      && attachment.pty === pty && attachment.generation === generation && client.data.attached.get(message.pane_id) === claim && attachment.clients.has(client);
                    try {
                      await paneSendText(message.pane_id, message.secret, undefined, allowed);
                    } catch (error) {
                      if (error instanceof HerdrError && error.code === "cancelled") { result(false, "not_attached"); return; }
                      throw error;
                    }
                    try {
                      if (beforePaste) {
                        const currentScreen = await paneRead({ paneId: message.pane_id, source: "detection", format: "text" });
                        if (secretPrompt(currentScreen.text, attachment.cols) !== message.prompt) { result(false, "prompt_changed"); return; }
                        assertCompanyInputTarget(beforePaste, await paneGet(message.pane_id));
                      }
                      // Typing finished; recheck authority after the Enter RPC connects (#900).
                      await paneSendKeys(message.pane_id, ["Enter"], undefined, allowed);
                    } catch (error) {
                      if (companyMode) { result(false, companySessionActive(client.data.companySession) ? "secret_failed" : "session_ended"); return; }
                      if (!(error instanceof HerdrError && error.code === "cancelled")) throw error;
                      // Clear the secret when only its attachment or role changed.
                      // Raw-mode readers may receive these bytes without erasing their own buffer.
                      await paneSendKeys(message.pane_id, Array(message.secret.length).fill("Backspace"));
                      result(false, client.data.closing || client.data.roles !== roles
                        ? "read_only" : "not_attached");
                      return;
                    }
                  } else {
                    // Direct attach keystrokes: no agent transcript, RPC payload or delayed Enter.
                    if (!attachment.pty.write(`${message.secret}\r`)) { result(false, "input_not_ready"); return; }
                  }
                  result(true);
                });
              } catch {
                // Never forward an exception that might include submitted bytes.
                result(false, "secret_failed");
              } finally { message.secret = ""; }
              break;
            }
            case "submit": {
              // every submit is answered: the composer keeps its text until it hears back
              const result = (ok: boolean, code?: string, text?: string, accepted?: PendingMessage, draft?: string | null, box?: string | null) => send(client, {
                type: "submit-result", id: message.id, pane_id: message.pane_id, ok, ...(accepted ? { pending: accepted } : {}), ...(code ? { code, message: text } : {}),
                ...(draft ? { draft } : {}), ...(!draft && typeof box === "string" ? { box } : {}),
              });
              if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id
                || typeof message.text !== "string" || typeof message.payload !== "string") {
                send(client, { type: "error", code: "invalid_submit", message: "id must be an integer, pane_id, text and payload strings" });
                break;
              }
              const waits = message.delivery === "queue" || message.delivery === "hold";
              if ((message.delivery !== undefined && message.delivery !== "immediate" && !waits)
                || (waits && message.typed !== undefined && message.typed !== false)) {
                result(false, "invalid_delivery", "Use immediate delivery, or queue or hold a chat message");
                break;
              }
              if (message.clear_draft !== undefined && (typeof message.clear_draft !== "string" || !message.clear_draft
                || waits || (message.typed !== undefined && message.typed !== false))) {
                result(false, "invalid_delivery", "Clear a terminal draft only for a chat message sent at once");
                break;
              }
              if (message.send_anyway !== undefined && (message.send_anyway !== true || waits || message.clear_draft !== undefined
                || (message.typed !== undefined && message.typed !== false))) {
                result(false, "invalid_delivery", "Send anyway only a chat message sent at once, without clearing a draft");
                break;
              }
              if (message.resend_id !== undefined && (typeof message.resend_id !== "string" || !message.resend_id || message.resend_id.length > 128
                || waits || message.typed === true || message.clear_draft !== undefined || message.send_anyway !== undefined)) {
                result(false, "invalid_delivery", "Use a held-copy resend id only for an immediate chat message");
                break;
              }
              if (message.resend_generation !== undefined && (!Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0 || message.resend_id === undefined)) {
                result(false, "invalid_delivery", "A resend generation must be a nonnegative integer with a held-copy id");
                break;
              }
              if (client.data.mode === "observe") {
                result(false, "read_only", "this connection is in observe mode");
                break;
              }
              // another web bridge has this pane's terminal: its user types there, not this one
              if (attachments.get(message.pane_id)?.held) {
                result(false, "attach_held", ATTACH_HELD_MESSAGE);
                break;
              }
              const arrivedAt = Date.now();
              try {
                if (waits) {
                  let book = pendingRequests.get(client);
                  if (!book) { book = new PendingRequestBook((reply: SubmitReply) => reply.pending !== undefined && pending.retains(client, reply.pending.id)); pendingRequests.set(client, book); }
                  // a digest, so a receipt kept for replay never holds a large request's bytes
                  const fingerprint = new Bun.CryptoHasher("sha256").update(JSON.stringify([message.pane_id, message.text, message.payload, message.delivery])).digest("hex");
                  const previous = book.get(message.id, fingerprint);
                  const lease = previous ? null : pendingLease(client, message.pane_id);
                  const reply = previous ?? book.run(message.id, fingerprint, () => serialize(message.pane_id, async (): Promise<SubmitReply> => {
                    const text = pendingText(message.text);
                    const mark = pending.mark(message.pane_id);
                    const context = await pendingContext(client, message.pane_id, lease!);
                    if (Date.now() - arrivedAt > (options.submitDeadlineMs ?? SUBMIT_DEADLINE_MS)) throw new HerdrError("submit_timeout", "This pending message waited too long; nothing was typed");
                    if (!context.working) {
                      // the agent left while the message was on its way: a chat follow-up is not typed into what is there now
                      if (context.identity.agent === null) throw new HerdrError("agent_not_ready", "No agent is in front of this pane now; nothing was typed");
                      // A request that raced the turn's finish still needs cancellable
                      // paste + Enter; agent.prompt commits its key inside herdr. With a message
                      // already waiting its turn here, this one takes its place behind it instead.
                      // A held message is never typed by arriving after the turn: it waits for Send now.
                      if (message.delivery === "queue" && !pending.waiting(message.pane_id)) return dispatchPendingText(client, message.pane_id, text, lease!, context.identity, false, arrivedAt);
                    }
                    pending.observe(message.pane_id, context.pane.agent_status, mark);
                    // hold: kept for the owner's Send now, never sent by the turn's end
                    const item = pending.enqueue(client, message.pane_id, message.id, text, lease!, context.identity, message.delivery === "hold");
                    return { ok: true, pending: item.message };
                  }).catch((error): SubmitReply => ({ ok: false, ...pendingFault(error) })));
                  const answer = await reply;
                  const accepted = answer.pending ? pending.get(client, message.pane_id, answer.pending.id)?.message : undefined;
                  if (answer.pending && !accepted) replayPendingOutcome(client, message.pane_id, answer.pending.id);
                  result(answer.ok, answer.code, answer.message, accepted);
                  drainPending(message.pane_id);
                  break;
                }
                const dispatch = () => {
                  // held while this waited its turn (the attach was refused after the check above)
                  if (attachments.get(message.pane_id)?.held) throw new HerdrError("attach_held", ATTACH_HELD_MESSAGE);
                  return submitText(message.pane_id, message.text, message.payload, arrivedAt, message.typed === true, () => authorizeSocket(client), message.clear_draft,
                    draftConfirmations.get(client)?.get(message.pane_id), message.send_anyway === true);
                };
                if (message.resend_id !== undefined) {
                  authorizeSocket(client);
                  const answer = await serialize(message.pane_id, () => pending.resend(message.pane_id, message.resend_id!,
                    new Bun.CryptoHasher("sha256").update(message.text).digest("hex"), async () => {
                      try { await dispatch(); return { ok: true }; }
                      catch (error) { return { ok: false, ...pendingFault(error) }; }
                    }, message.resend_generation));
                  result(answer.ok, answer.code, answer.message);
                  break;
                }
                await serialize(message.pane_id, dispatch);
                if (message.clear_draft !== undefined || message.send_anyway) draftConfirmations.get(client)?.delete(message.pane_id);
                result(true);
              } catch (error) {
                if (message.clear_draft !== undefined || message.send_anyway) draftConfirmations.get(client)?.delete(message.pane_id);
                // a refusal naming a draft confirms it for Clear it and send; one naming none, for Send anyway
                if (error instanceof InputDraftError && error.identity && (error.draft || error.box !== null)) {
                  let confirmations = draftConfirmations.get(client);
                  if (!confirmations) { confirmations = new Map(); draftConfirmations.set(client, confirmations); }
                  confirmations.set(message.pane_id, { draft: error.draft, identity: error.identity, box: error.box });
                }
                const fault = pendingFault(error);
                result(false, fault.code, fault.message, undefined, error instanceof InputDraftError ? error.draft : null,
                  error instanceof InputDraftError && error.identity && error.box !== null ? shownInputBox(error.box) : null);
              }
              break;
            }
            case "pending-action": {
              const result = (reply: SubmitReply) => send(client, { type: "pending-result", id: message.id, pane_id: message.pane_id, pending_id: message.pending_id, ...reply });
              if (!Number.isSafeInteger(message.id) || typeof message.pane_id !== "string" || !message.pane_id
                || typeof message.pending_id !== "string" || !message.pending_id || !["steer", "discard"].includes(message.action)) {
                result({ ok: false, code: "invalid_pending_action", message: "Use steer or discard with a pending-message id" }); break;
              }
              if (message.resend_generation !== undefined && (!Number.isSafeInteger(message.resend_generation) || message.resend_generation < 0)) {
                result({ ok: false, code: "invalid_pending_action", message: "A resend generation must be a nonnegative integer" }); break;
              }
              const arrivedAt = Date.now();
              try {
                authorizeSocket(client);
                const lease = message.action === "steer" ? pendingLease(client, message.pane_id) : null;
                const answer = await serialize(message.pane_id, async (): Promise<SubmitReply> => {
                  authorizeSocket(client);
                  if (!clients.has(client) || client.data.closing) throw new HerdrError("disconnected", "This connection closed");
                  const item = pending.get(client, message.pane_id, message.pending_id);
                  if (!item) return replayPendingOutcome(client, message.pane_id, message.pending_id)
                    ? { ok: true } : { ok: false, code: "pending_not_found", message: "This pending message does not belong to this connection" };
                  if (message.action === "discard") return pending.discard(item) ? { ok: true } : { ok: false, code: "pending_busy", message: "This message is already being sent" };
                  if (item.message.state === "uncertain") return { ok: false, code: "pending_uncertain", message: "Check the terminal before sending this message again" };
                  let dispatched = false;
                  const reply = await pending.resend(item.paneId, item.message.id,
                    new Bun.CryptoHasher("sha256").update(item.message.text).digest("hex"), async (): Promise<SubmitReply> => {
                      try {
                        await pendingContext(client, item.paneId, lease!, item.identity);
                        if (!pending.claim(item, false)) return { ok: false, code: "pending_busy", message: "This message is already being sent" };
                        item.lease = lease!;
                        dispatched = true;
                        return await dispatchPending(item, false, arrivedAt, true);
                      } catch (error) { return { ok: false, ...pendingFault(error) }; }
                    }, message.resend_generation);
                  // A saved copy may already have completed this ID on another connection.
                  if (!dispatched && pending.get(client, item.paneId, item.message.id) === item && pending.claim(item, false))
                    pending.settle(item, reply.ok ? undefined : { code: reply.code!, message: reply.message! }, reply.code === "submit_changed");
                  return reply;
                });
                result(answer);
                drainPending(message.pane_id);
              } catch (error) { result({ ok: false, ...pendingFault(error) }); }
              break;
            }
            case "role": {
              if (message.mode !== "interact" && message.mode !== "observe") {
                send(client, { type: "error", code: "invalid_role", message: "mode must be interact or observe" });
                break;
              }
              if (client.data.readOnly) message.mode = "observe";
              if (message.mode === "observe") holdPending(client);
              if (client.data.mode !== message.mode) client.data.roles++;
              client.data.mode = message.mode;
              send(client, { type: "role-ack", mode: message.mode });
              if (message.mode === "observe") {
                // the fresh observer needs the grid it must adopt
                for (const paneId of client.data.attached.keys()) {
                  const attachment = attachments.get(paneId);
                  if (attachment) {
                    send(client, { type: "pane-geometry", pane_id: paneId, cols: attachment.cols, rows: attachment.rows });
                  }
                }
              }
              break;
            }
          }
        } catch (error) {
          const code = error instanceof HerdrError ? error.code : "command_failed";
          // an attach that could not start names its pane: the panes of a PC share this connection, and one
          // without a pane would end every terminal on it
          const failed = code === "attach_failed" && message.type === "attach" ? { pane_id: message.pane_id } : {};
          send(client, { type: "error", code, message: error instanceof Error ? error.message : String(error), ...failed });
        }
      },

      close(client) {
        client.data.unwatchCompany?.();
        client.data.unwatchDevice?.();
        client.data.closing = true;
        present.delete(client);
        if (client.data.relay) { client.data.relay.close(); return; }
        killWatches(client);
        pending.close(client);
        clients.delete(client);
        for (const paneId of client.data.attached.keys()) detach(paneId, client);
        client.data.attached.clear();
        client.data.conversationInterests.clear();
        client.data.output.clear();
      },
    },
  });

  const collector = startCollector();
  if (!companyMode) { omo.start(); gjc.start(); }
  claudeAgents.start();
  const waitTimer = setInterval(waitsRanOut, 1000);
  waitTimer.unref?.();
  plans.start();
  opencode.start();

  if (portal) {
    let resume: Promise<void>;
    try {
      resume = portal.resume({ port: server.port ?? DEFAULT_PORT, tokenSet: token !== "", serveOnly });
    } catch (error) {
      resume = Promise.reject(error);
    }
    void resume.then(
      () => settlePortalStartup({ ok: true }),
      (error: unknown) => settlePortalStartup({ ok: false, error }),
    );
  } else {
    settlePortalStartup({ ok: true });
  }

  const registration = !companyMode && options.registerBridge ? registerBridge(server.port ?? 0, bridgeToken) : null;

  // ACKs can stop arriving entirely (a suspended tab). Bound the pause even then.
  const outputTimer = setInterval(() => {
    pending.expire();
    for (const paneId of attachments.keys()) reconcileOutput(paneId);
  }, 100);
  outputTimer.unref();

  return {
    port: server.port ?? 0,
    hostname,
    statusReady: collector.ready,
    alertsSettled: () => push?.settled() ?? Promise.resolve(),
    stop: () => {
      stopped = true;
      companyAuth?.stop();
      settlePortalStartup({ ok: false, error: new Error("Server stopped before Portal startup cleanup completed") });
      conversations.stop();
      clearInterval(outputTimer);
      collector.stop();
      omo.stop();
      gjc.stop();
      claudeAgents.stop();
      clearInterval(waitTimer);
      plans.stop();
      opencode.stop();
      machines?.stop();
      void portal?.shutdown();
      registration?.close();
      for (const client of clients) killWatches(client);
      for (const paneId of [...attachments.keys()]) closeAttachment(paneId);
      server.stop(true);
    },
  };
}

export function runBridge(): void {
  const companyMode = localOnly();
  if (companyMode) requireLocalBind(process.env["HOST"] ?? "127.0.0.1");
  const updates = companyMode ? undefined : connectUpdater();
  const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
  const telemetry = updates && new Telemetry({ stateDir: defaultStateDir(), version, env: process.env, fetch, previousVersion: () => updates.installed().previous_version });
  const portal = companyMode ? undefined : new PortalService({ stateDir: defaultStateDir() });
  const openBrowser = companyMode && process.platform === "win32" && process.argv.includes("--open-company-browser");
  const companyLaunchToken = openBrowser ? randomBytes(32).toString("hex") : undefined;
  let instance: ServerInstance;
  try {
    instance = createServer({ updates, herdrUpdate: companyMode ? undefined : new HerdrUpdater(), portal, telemetry, registerBridge: true, herdrProfiles: readHerdrProfiles, companyLaunchToken });
  } catch (error) {
    if (companyMode && (error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new Error("Company mode refused to start: PORT is already in use");
    }
    throw error;
  }
  telemetry?.start();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    telemetry?.stop();
    instance.stop();
    // Attach sidecars need ~1.2s to release herdr's exclusive client slot; Portal unregisters from
    // its relay, and the pipes it logs to must outlive it
    void Promise.all([Bun.sleep(2000), portal?.shutdown()]).then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (process.env["HERDR_WEB_MANAGED"] === "1") process.on("disconnect", shutdown);
  const origin = `http://${httpHost(instance.hostname)}:${instance.port}`;
  console.log(companyMode ? `Ovis company mode listening on ${origin}` : `herdr-web-ui listening on ${origin}`);
  if (companyLaunchToken !== undefined) {
    const profile = join(companyStateDir(), "browser");
    const script = join(import.meta.dir, "..", "scripts", "company-browser.ps1");
    const shell = windowsPowerShell();
    if (!allowsFilesystemPath(profile, true) || !allowsFilesystemPath(script) || !allowsFilesystemPath(shell)) {
      instance.stop();
      throw new Error("Company browser requires approved local paths");
    }
    const browser = Bun.spawn([shell, "-NoProfile", "-NonInteractive", "-File", script, "-ProfileDirectory", profile], {
      stdin: Buffer.from(`${origin}/#auth=${companyLaunchToken}\n`), env: companyChildEnvironment(), stdout: "ignore", stderr: "ignore",
    });
    void browser.exited.then((code) => {
      if (code !== 0) {
        console.error(`Company browser failed (exit ${code}). Check PowerShell policy, browser availability and profile permissions.`);
        instance.stop();
        process.exitCode = 1;
      }
    });
  }
  if (!isLoopbackBind(instance.hostname)) {
    if (lanExposed({ hostname: instance.hostname, tokenConfigured: (process.env["HERDR_WEB_TOKEN"] ?? "") !== "", gated: false })) {
      console.error(
        `WARNING: listening on ${instance.hostname} without HERDR_WEB_TOKEN - until a device is paired (Settings → Devices, on this PC) anyone who can reach this address can type into your terminals; pair your devices, set HERDR_WEB_TOKEN=<token>, or keep HOST=127.0.0.1 and reach it through Tailscale or an SSH tunnel.`,
      );
    }
    // The bind address says nothing about the transport: a token cookie and every keystroke
    // travel in the clear on plain http, so a listener on the same network gets them.
    if ((process.env["HERDR_WEB_TOKEN"] ?? "") !== "") {
      console.error(
        `WARNING: listening on http://${instance.hostname}:${instance.port} - HERDR_WEB_TOKEN is not confidential over cleartext http; on an untrusted network anyone who can read the traffic has the token and everything you type. Reach this PC over Tailscale, put it behind a TLS-terminating proxy, or keep HOST=127.0.0.1.`,
      );
    }
  }
}

if (import.meta.main) runBridge();
