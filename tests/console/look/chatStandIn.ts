import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MOST_STEPS, USUAL_STEPS } from "../../../src/agent/answerSteps.js";
import type { FleetInventoryRow } from "../../../src/fleet/inventory.js";
import type { AiCode } from "../../../src/llm/aiFailures.js";
import type { LiveEvent } from "../../../src/studio/nativeTaskLive.js";
import { deleteQuestion } from "../../../src/studio/nativeTaskDelete.js";
import type { NativeTaskEvent, NativeTaskView } from "../../../src/studio/nativeTaskTypes.js";
import type { ChatAi, Choices } from "../../../src/settings/chatSettings.js";
import { SURFACES, type SurfaceCard } from "../../../src/surfaces/card.js";
import { SettingsError } from "../../../src/settings/settingsStore.js";
import { answerKeys, answerPlan, keyStore } from "./keyStandIn.js";
import { ProgramStandIn } from "./programStandIn.js";
import { FIRST_MODEL, MODELS } from "./models.js";
import { SettingsStandIn } from "./settingsStandIn.js";

/**
 * The part of Studio that a chat talks to, with made-up answers. The forms are the ones of the real routes, seen with
 * real runs on 23 December 2026; the types of the server hold them in place. It refuses what the real one refuses: a
 * request without its two headers, a field it does not know, an old revision, a fifth chat, a question to a chat that
 * was let go.
 *
 * `later` switches on what the server gets soon: names, moving the words to another AI, deleting, and who, when and what
 * it cost for each answer.
 */
type Json = Record<string, unknown>;
type Body = Json & { clientRequestId?: string; expectedRevision?: number };
/** One answer of an AI. The words come in pieces; `end` is how it ends. */
export interface Say {
  readonly text: string;
  readonly end?: "complete" | "max_tokens" | "error" | "interrupted";
  /** Why it failed, when `end` is "error", and when the company says that it goes on. */
  readonly code?: AiCode;
  readonly returnsAt?: number;
  /** Milliseconds between two pieces, and the number of characters in one. */
  readonly pace?: number;
  readonly piece?: number;
  /** After so many characters the words wait, because they may hold a password. */
  readonly heldAt?: number;
  /** The answer stops after so many characters, until the test calls goOn(). */
  readonly waitAt?: number;
  /** What the provider's list says that it cost, as AMC puts it into the record. */
  readonly costUsd?: number;
}
type Words = Exclude<LiveEvent, { event: "idle" }>;
type ChatEvent = NativeTaskEvent & { at?: number; provider?: string; model?: string };
export type ChatView = NativeTaskView & { title?: string; continuedBy?: string };

export interface Chat {
  view: ChatView;
  events: ChatEvent[];
  /** thinking: what the AI was thinking before this answer. hash: the row that ends it. */
  ends: { turn: number; at: number; from?: number; costUsd?: number | null; thinking?: string; hash?: string }[];
  /** The words of the answer that is being written. */
  words: string;
  held: boolean;
  gone?: boolean;
  readers: Set<ServerResponse>;
  /** How the chat stands when AMC stopped in the middle of its answer. */
  cutOff?: Partial<ChatView>;
  stop?: () => void;
  goOn?: () => void;
}

const LOCAL = ["stub", "ollama", "lmstudio", "vllm", "llamacpp"];
/** They need no key: the small AI of the Mac app and a ChatGPT plan. */
const PERSONAL = ["ondevice", "chatgpt"];
const COMPANIES = ["openai", "openai-responses", "anthropic", "deepseek", "gemini", "gemini-audio", "groq", "mistral", "xai", "openrouter", "together", "fireworks"];
const PICTURES = ["openai", "openai-responses", "anthropic", "gemini", "ollama"];
const keyCompany = (provider: string) => provider.replace(/-(?:responses|audio)$/, "");
const BUSY = ["starting", "running", "cancel-requested"];
const FIELDS: Record<string, readonly string[]> = {
  start: ["validation", "clientRequestId", "agentId", "provider", "model", "tools", "toolsDigest", "toolNames", "mcp", "prompt", "input", "maxSteps", "maxTokens", "settings"],
  turn: ["clientRequestId", "expectedRevision", "prompt", "input", "byItself"], cancel: ["expectedRevision"], release: ["expectedRevision", "intent"],
  resume: ["expectedRevision", "byItself"], verify: ["expectedRevision"], archive: ["expectedRevision"], title: ["title"],
  fork: ["clientRequestId", "expectedRevision", "words", "whole", "newTools", "upTo", "provider", "model", "maxTokens", "replaces", "settings", "tools", "takeOver", "byItself", "again"]
};
const id = () => randomBytes(32).toString("hex");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** The first words of a text, at most 60 characters, cut at a word: the name that a chat gets by itself. */
const firstWords = (text: string) => (text.length <= 60 ? text : text.slice(0, 61).replace(/\s+\S*$/, "")).replace(/\s+/g, " ").trim();

function cardsFor(agentId: string): SurfaceCard[] {
  const agent = encodeURIComponent(agentId);
  const pages = { score: `./agent?agent=${agent}`, shield: `./tune?agent=${agent}`, enforce: `./agent-rules?agent=${agent}`,
    vault: "./trust", watch: `./agent-runs?agent=${agent}`, comply: "./compliance", fleet: "./fleet", passport: "./passport", a4: "./a4" };
  return SURFACES.map(surface => ({ surface, agentId, page: pages[surface], state: "empty", brief: "Not set up yet",
    says: "AMC is not set up in this folder yet. Open a chat here, and AMC sets it up.", facts: [], steps: [{ label: "Open a chat", command: "chat" }], at: null }));
}

function chatPanel(path: string, url: URL, agentId: string): object | undefined {
  switch (path) {
    case "/api/v1/surfaces": return { cards: cardsFor(url.searchParams.get("agentId") ?? "default") };
    case "/api/v1/approvals/standing": return { smallChanges: null, steps: [], others: [] };
    case "/api/v1/instructions": return {
      organisation: null, trusted: true, why: null, switchesBroken: false, above: [], files: [], findings: [],
      searched: [".cursorrules", "GEMINI.md", "CLAUDE.md", ".claude/CLAUDE.md", ".claude/rules/*.md", ".amc/rules/*.md", "AMC.md",
        ".claude/AGENTS.md", "AGENTS.md", "CLAUDE.local.md", "AMC.local.md", "AGENTS.override.md", "AGENTS.local.md"],
      limits: { fileBytes: 65536, allBytes: 131072 }, first: ["AGENTS.md", "AGENTS.local.md"] };
    case "/api/v1/setups": return { seen: "", damaged: null, setups: [], terminal: [] };
    case "/api/v1/fleet/agents": return { agents: [{ id: agentId, hasConfig: true, configSigned: true }], total: 1 };
    case "/api/v1/fleet/inventory": {
      if (url.search !== "?light=1") return undefined;
      const agent: Omit<FleetInventoryRow, "cost"> = {
        agentId, registered: true, making: false, agentName: null, owner: null, role: null, domain: null, primaryTask: null,
        environment: null, riskTier: null, runtimes: [], hooks: [], lastModel: null, watchedRuns: 0, limit: null, quiet: null,
        quietKnown: true, lastSeenTs: null, budget: null, freeze: { active: false, incidentIds: [] }, missing: ["an owner", "a budget", "verified control"] };
      return { generatedTs: Date.now(), summary: { registered: 1, withoutOwner: 1, unregistered: 0, frozen: 0, belowMinimum: 1 },
        agents: [agent], unregistered: [], lastSeenKnown: true,
        freezeScope: "A freeze stops only calls that are routed through AMC. An agent that calls a model or a tool directly, without AMC in the path, is not stopped. Read-only actions stay allowed." };
    }
    case "/api/v1/fence/reached": return {
      checked: true, sentence: `Commands and web tools reached no web site ${url.searchParams.has("session") ? "in this chat" : "in the last 7 days"}.`,
      gaps: [], sites: [], more: 0, allowed: [], wanted: [] };
    default: return undefined;
  }
}

export class ChatStandIn {
  readonly programs = new ProgramStandIn();
  /** What the person set in AMC, and what the organisation set. */
  settings = new SettingsStandIn();
  readonly chats = new Map<string, Chat>();
  /** Every request that changes something, in order: what the page really asked for. */
  readonly sent: { path: string; body: Body }[] = [];
  keys = keyStore();
  later = true;
  /** Why AMC keeps the words of a chat, by its way in: before the question, and after it. */
  keeps: { ask?: string; yes?: string } = {};
  /** The names of chats that can hold the same words. */
  copies: string[] = [];
  /** The small AI of the Mac app is there. */
  small = false;
  /** Tools for a folder are ready. */
  folder = false;
  promptRefusal?: string;
  /** The files of the folder, as `@` finds them. */
  files: string[] = [];
  moreFiles = false;
  /** What an AI that sees pictures may get. Left out: the numbers of a small message. */
  input?: Json;
  /** This computer can take words out of a PDF for an AI that cannot take the file. */
  pdfWords = false;
  web: Record<string, { available: boolean; message: string; cost?: string }> = {};
  providerModels: Record<string, { id: string }[]> = {};
  /** Milliseconds until a chat has started. The real server needs 3 to 15 seconds. */
  startTakes = 20;
  /** "FIRST": the person at this computer before there is an account. */
  role: "OWNER" | "OPERATOR" | "VIEWER" | "FIRST" = "OWNER";
  /** What the AI says. The test puts its own function here. */
  say: (question: string, view: ChatView) => Say = () => ({ text: "This is a made-up answer." });
  about: { used: { chat: string; turn: number; lines: { id: string; kind: string; text: string }[] }[]; ask: Json | null } | null = null;
  /** The AIs that the person put in order, or null: nobody with an account. */
  order: { provider: string; model: string; called?: string }[] | null = null;
  /** The AI for each kind of work. */
  work: Json | null = null;
  skills: Json[] | null = null;
  /** The saved tool programs, as GET /api/v1/mcp/servers lists them, and the ones that do not start. */
  servers: Json[] = [];
  broken: string[] = [];
  /** The AI that AMC suggests after an answer that failed. */
  next: Json | null = null;
  /** What the account keeps about the list of chats, or null: this AMC does not keep it, so the browser does. */
  marks: Record<string, { away?: number; pinned?: true; seen?: number; back?: number; project?: string }> | null = {};
  /** What stands in the terminal: rows of the list and their words. */
  terminal: { row: Json & { number: string }; events: ChatEvent[] }[] = [];
  terminalNotes: string[] = [];
  /** After so many chats the time of one search is over. */
  searchedAtOnce = 256;
  /** Answers one request in place of the stand-in. "gone": the line is cut before AMC took it. "lost": after it took it. */
  instead: (action: string, body: Body, chat?: Chat) => { status: number; body: unknown } | "gone" | "lost" | undefined = () => undefined;

  /** Practice: one made-up AI and nobody who could connect another one. */
  demo = false;
  /** The agent that the page asks for. */
  agent = "default";

  constructor(patch: Partial<ChatStandIn> = {}) {
    Object.assign(this, patch);
  }

  /* ---- chats that are there before the page opens ---- */

  /** Puts a finished chat into the list. `talk` holds a question and its answer in turn. */
  add(talk: string[], more: Partial<ChatView> & { at?: number } = {}): Chat {
    const { at = Date.now(), ...patch } = more;
    const chat: Chat = { view: this.#view({ provider: "anthropic", createdAt: at, updatedAt: at, state: "released", ...patch }), events: [], ends: [], words: "", held: false, readers: new Set() };
    for (const [index, text] of talk.entries()) {
      this.#event(chat, index % 2 === 0 ? "user" : "assistant", text, at + index * 1000);
      if (index % 2 === 1) chat.ends.push({ turn: (index + 1) / 2, at: at + index * 1000, from: at + (index - 1) * 1000 });
    }
    const turns = Math.ceil(talk.length / 2);
    this.#set(chat, { updatedAt: at, revision: Math.max(turns, 1), turnEndReason: patch.turnEndReason ?? "complete", title: patch.title ?? firstWords(talk[0] ?? "") });
    this.chats.set(chat.view.taskId, chat);
    return chat;
  }

  #view(patch: Partial<ChatView>): ChatView {
    const provider = patch.provider ?? "stub";
    return {
      taskId: id(), sessionId: id(), agentId: this.agent, title: "New chat", provider, model: FIRST_MODEL[provider] ?? null, tools: "none", toolsDigest: null,
      maxSteps: (patch.settings?.["chat.steps"] as number | undefined) ?? USUAL_STEPS, maxTokens: 8192, revision: 1, clientRequestId: "", lastClientRequestId: "", state: "idle", createdAt: Date.now(), updatedAt: Date.now(),
      archived: false, turnEndReason: null, error: null, completion: { status: "not-checkable", reason: "no-checks", turn: 1 } as ChatView["completion"],
      validationSelection: null, validation: { status: "not-requested", turn: null, configSha256: null, checks: [] } as unknown as ChatView["validation"],
      validationOutputs: [], plans: [], verification: "not-verified", verificationScope: null, approvals: [], approvalError: null,
      nextCursor: 0, firstCursor: 1, droppedEvents: 0, canResume: patch.state === "released",
      history: { status: "authenticated", backend: "sqlite", message: "Recorded", headEventHash: id(), eventCount: 1 }, resumeBlockedReason: null, runtimeStopsAt: null, recovery: null,
      execution: null, delegation: null, ...patch
    };
  }

  #set(chat: Chat, patch: Partial<ChatView>): void {
    const state = patch.state ?? chat.view.state;
    chat.view = { ...chat.view, canResume: state === "released" && chat.events.length > 0, updatedAt: Date.now(), ...patch, nextCursor: chat.events.length };
  }

  #event(chat: Chat, kind: "user" | "assistant", text: string, at = Date.now()): void {
    const { provider, model } = chat.view;
    const more = kind === "user" ? {} : { recordId: id(), ...(this.later && { at, provider, model: model ?? undefined }) };
    chat.events.push({ cursor: chat.events.length + 1, kind, text, evidence: "committed", ...more } as ChatEvent);
  }

  /** The view as the page gets it. Without `later` the new fields are not there. */
  #shown(chat: Chat): Json {
    const { title, continuedBy, ...view } = chat.view;
    return this.later ? { ...view, title, ...(continuedBy && { continuedBy }) } : { ...view };
  }

  /* ---- an answer is written ---- */

  async #write(chat: Chat, question: string): Promise<void> {
    const turn = chat.view.revision;
    if (this.promptRefusal) {
      const error = this.promptRefusal;
      await wait(this.startTakes);
      this.#set(chat, { state: "failed", error, turnEndReason: "error" });
      this.#tell(chat, { event: "end", data: { turn, matches: false } });
      return;
    }
    const { text, end = "complete", code, returnsAt, pace = 15, piece = 12, heldAt, waitAt, costUsd = null } = this.say(question, chat.view), from = Date.now();
    let stopped = false, waited = false;
    chat.goOn = undefined;
    chat.stop = () => { stopped = true; chat.goOn?.(); };
    chat.words = "";
    this.#tell(chat, { event: "words", data: { turn, from: 0, text: "" } });
    for (let at = 0; at < text.length && !stopped; at += piece) {
      if (pace > 0) await wait(pace); // 0: the answer is complete before AMC says that it begins
      if (waitAt !== undefined && at >= waitAt && !waited && !stopped) {
        await new Promise<void>((go) => { chat.goOn = go; });
        waited = true;
      }
      if (stopped) break;
      if (heldAt !== undefined && at >= heldAt) {
        if (!chat.held) this.#tell(chat, { event: "held", data: { turn } });
        chat.held = true;
        continue;
      }
      const next = text.slice(at, at + piece);
      this.#tell(chat, { event: "words", data: { turn, from: at, text: next } });
      chat.words += next;
    }
    if (stopped) await wait(30);
    chat.held = false;
    const said = stopped ? chat.words : text;
    if (said) this.#event(chat, "assistant", said, Date.now());
    chat.ends.push({ turn, at: Date.now(), from, costUsd });
    const failed = !stopped && (end === "error" || end === "interrupted");
    this.#set(chat, {
      state: failed ? "failed" : "idle", turnEndReason: stopped ? "cancelled" : end,
      ...(failed && code && { failure: { code, ...(returnsAt !== undefined && { returnsAt }) } }),
      error: failed ? "The native turn did not complete cleanly. Inspect committed evidence; no automatic retry was sent. No approval request was left pending." : null,
      ...(chat.ends.length === 1 && costUsd !== null && { usage: { apiCost: { basis: "catalog-estimate", usd: costUsd } } as unknown as ChatView["usage"] }),
      ...chat.cutOff
    });
    chat.cutOff = undefined;
    chat.words = "";
    this.#tell(chat, { event: "end", data: { turn, matches: !failed } });
  }

  #tell(chat: Chat, { event, data }: Words): void {
    for (const reader of chat.readers) reader.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  #listen(chat: Chat, request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write("retry: 3000\n\n");
    const busy = BUSY.includes(chat.view.state);
    const now = busy ? `event: words\ndata: ${JSON.stringify({ turn: chat.view.revision, from: 0, text: chat.words })}` : "event: idle\ndata: {}";
    response.write(`${now}\n\n`);
    if (chat.held) response.write(`event: held\ndata: ${JSON.stringify({ turn: chat.view.revision })}\n\n`);
    chat.readers.add(response);
    request.on("close", () => chat.readers.delete(response));
  }

  /** The line to every page is cut. */
  hangUp(): void {
    for (const { readers } of this.chats.values()) {
      for (const reader of readers) reader.destroy();
      readers.clear();
    }
  }

  /**
   * AMC stops in the middle of the answers and starts again. The real server says then that they were cancelled, keeps the
   * words that came, and does not say who did it. After a crash such a chat is closed, too.
   */
  restart(how: "orderly" | "crash" = "orderly"): void {
    this.hangUp();
    for (const chat of this.chats.values()) {
      if (!BUSY.includes(chat.view.state)) continue;
      chat.cutOff = how === "orderly" ? { state: "released" }
        : { state: "closed", error: "The prior submission may have started. No request was replayed; inspect evidence and explicitly resume before a new turn." };
      chat.stop?.();
    }
  }

  /* ---- the requests ---- */

  async answers(request: IncomingMessage, response: ServerResponse, path: string, url: URL): Promise<boolean> {
    const panel = request.method === "GET" ? chatPanel(path, url, this.agent) : undefined;
    if (panel !== undefined) {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, data: panel }));
      return true;
    }
    if (path.startsWith("/api/v1/program-chats")) {
      await this.programs.answer(request, response, path, url);
      return true;
    }
    if (path === "/api/v1/mcp/servers") {
      response.writeHead(this.role === "OWNER" ? 200 : 403, { "content-type": "application/json" }).end(JSON.stringify({ ok: this.role === "OWNER", data: { servers: this.servers, problems: [] } }));
      return true;
    }
    if (!/^\/api\/v1\/(?:native-tasks|chats|about-you|skills|a4\/connections\/(?:keys|chatgpt))/.test(path)) return false;
    const method = request.method ?? "GET";
    let text = "";
    if (method !== "GET") for await (const part of request) text += String(part);
    const body = (text ? JSON.parse(text) : {}) as Body;
    // A key stays out of this list, so that no test can print one.
    // Nor stands there what the page keeps by itself, that an answer waits to be read.
    const byItself = path.endsWith("/chats/marks") && Object.values((body.chats ?? {}) as Record<string, object>).every((mark) => Object.keys(mark).join() === "seen");
    if (method !== "GET" && !byItself) this.sent.push({ path, body: "key" in body ? { ...body, key: "…" } : body });
    const give = (status: number, value: unknown) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value)); };
    const [, task, action = ""] = /^\/api\/v1\/native-tasks\/([0-9a-f]{64})(?:\/([a-z]+))?$/.exec(path) ?? [];
    const chat = task ? this.chats.get(task) : undefined;
    const name = path.includes("/connections/") ? `${path.endsWith("/keys") ? "key" : "plan"}-${String(body.action)}` : task ? action || "read" : method === "POST" && path.endsWith("/native-tasks") ? "start" : path.slice(8);
    const instead = this.instead(name, body, chat);
    if (instead === "gone") { request.socket.destroy(); return true; }
    if (typeof instead === "object") { give(instead.status, instead.body); return true; }
    const done = (status: number, data: unknown) => { if (instead === "lost") request.socket.destroy(); else give(status, { ok: true, data }); };
    const refuse = (status: number, code: string, error = `${code} in the words of the server.`) => give(status, { ok: false, error, code });
    if (path === "/api/v1/chats/marks") {
      if (this.marks === null) { refuse(403, "CHAT_PRIVATE", "Sign in on this computer to use this chat."); return true; }
      for (const [chatId, change] of Object.entries((body.chats ?? {}) as Record<string, { away?: number | null; pinned?: true | null; seen?: number | null; back?: number | null }>)) {
        const mark = Object.fromEntries(Object.entries({ ...this.marks[chatId], ...change }).filter(([, value]) => value !== null));
        if (Object.keys(mark).length === 0) delete this.marks[chatId]; else this.marks[chatId] = mark;
      }
      done(200, { marks: this.marks, ...(method === "GET" && { problem: null, closed: [...this.chats.values()].filter(({ view, gone }) => !gone && view.archived).length }) });
      return true;
    }
    const [ofTerminal, session, further] = /^\/api\/v1\/chats\/terminal(?:\/([^/]+)(\/go-on)?)?$/.exec(path) ?? [];
    if (ofTerminal !== undefined) {
      const one = this.terminal.find(({ row }) => row.number === session);
      if (this.marks === null) refuse(403, "CHAT_PRIVATE");
      else if (session === undefined) done(200, { chats: this.terminal.map(({ row }) => row), notes: this.terminalNotes });
      else if (!one) refuse(404, "NATIVE_CHAT_NOT_FOUND");
      else if (further === undefined) done(200, { chat: one.row, events: one.events, droppedEvents: 0 });
      else if (one.row.state === "busy") refuse(409, "NATIVE_CHAT_IN_TERMINAL", "This chat is open in a terminal. End it there, then go on here.");
      else {
        const ai = one.row.ai as Pick<ChatView, "provider" | "model">, next = this.add([], { ...ai, title: String(one.row.name), state: "idle" });
        next.events.push(...one.events);
        next.view = { ...next.view, nextCursor: next.events.length };
        this.terminal = this.terminal.filter((other) => other !== one);
        done(202, this.#shown(next));
      }
      return true;
    }
    if (path === "/api/v1/chats/search") {
      if (this.marks === null) { refuse(403, "CHAT_PRIVATE"); return true; }
      const { words, after } = body as { words: string; after?: string }, all = this.#list(true, url, true), seen = all.findIndex(({ taskId }) => taskId === after) + 1;
      const looked = all.slice(seen, seen + this.searchedAtOnce), hits = looked.flatMap(({ taskId, title, updatedAt, agentId }) => {
        const line = JSON.stringify(this.chats.get(String(taskId))).includes(words) && `…and here stands ${words} in the middle of a line…`;
        return line ? [{ number: taskId, name: title, at: updatedAt, agentId, line }] : [];
      });
      done(200, { hits, after: seen + looked.length < all.length ? looked.at(-1)!.taskId : null, unread: 0 });
      return true;
    }
    const number = /^\/api\/v1\/chats\/([^/]+)\/delete-words$/.exec(path)?.[1];
    if (number !== undefined) {
      const chat = this.chats.get(number), why = method === "GET" ? this.keeps.ask : this.keeps.yes;
      if (this.marks === null) refuse(403, "CHAT_PRIVATE");
      else if (!chat || chat.gone) refuse(404, "NATIVE_TASK_NOT_FOUND");
      else if (why !== undefined) refuse(409, "NATIVE_DELETE_HELD", why);
      else if (method === "GET") done(200, { question: deleteQuestion(this.copies) });
      else if (!chat.view.archived) refuse(409, "NATIVE_DELETE_NOT_CLOSED");
      else { chat.gone = true; done(200, { messages: chat.view.revision }); }
      return true;
    }
    if (path.includes("/native-tasks") || path.includes("/connections/")) {
      if (method === "POST" && request.headers["x-amc-native-intent"] !== "task-workspace-v1") refuse(403, "NATIVE_INTENT_REQUIRED");
      else if (method === "POST" && request.headers["x-amc-native-csrf"] !== "stand-in") refuse(403, "NATIVE_CSRF_REQUIRED");
      else if (path.includes("/connections/")) { const [status, value] = (path.endsWith("/keys") ? answerKeys : answerPlan)(this.keys, body as Json & { action: string }, this.role); give(status, value); }
      else if (path.endsWith("/options")) done(200, this.#options());
      else if (path.endsWith("/native-tasks/files")) done(200, { files: this.files, more: this.moreFiles });
      else if (!task && method === "GET") done(200, { tasks: this.#list(url.searchParams.get("includeArchived") === "true", url) });
      else if (method === "POST" && this.role === "VIEWER") give(403, { error: "requires role: OPERATOR|OWNER" });
      else if (!task) await this.#start(body, done, refuse);
      else if (!chat || chat.gone) refuse(404, "NATIVE_TASK_NOT_FOUND");
      else if (method === "GET") this.#read(chat, action, url, request, response, done);
      else await this.#change(chat, action, body, done, refuse, () => give(404, { ok: false, error: "Native task route not found." }));
      return true;
    }
    this.#person(path, method, body, url, give);
    return true;
  }

  #list(archived: boolean, url: URL, search = false): Json[] {
    const agent = url.searchParams.get("agentId") ?? this.agent, every = url.searchParams.get("everyAgent") === "true";
    const all = [...this.chats.values()].filter(({ view, gone }) => !gone && (view.agentId === agent || every && (!search || !view.trial)) && (archived || !view.archived) && !view.continuedBy);
    return all.sort((a, b) => b.view.createdAt - a.view.createdAt).map((chat) => this.#shown(chat));
  }

  #options(): Json {
    const input = this.input ?? { formats: ["text", "amc-image-input@2"], imageMimeTypes: ["image/png", "image/jpeg"], audioMimeTypes: [], maxParts: 256, maxImages: 8, maxAudios: 0,
      maxTextBytes: 262_144, maxFileBytes: 655_360, maxSerializedPartsBytes: 10_485_248, maxPromptFrameBytes: 12_582_912, modelSupport: "not-probed" };
    const inputFor = (name: string) => this.pdfWords && ["anthropic", "gemini", "openai-responses"].includes(name)
      ? { ...input, imageMimeTypes: ["image/png", "image/jpeg", "application/pdf"] } : input;
    const provider = (name: string) => ({
      id: name, address: (this.settings.shared["ai.addresses"] as Record<string, string> | undefined)?.[name], web: this.web[name], local: LOCAL.includes(name), model: name === "stub" ? "fixed" : "required", ...(PICTURES.includes(name) && { input: inputFor(name) }),
      ...(this.providerModels[name] && { models: this.providerModels[name] }),
      credential: LOCAL.includes(name) ? null : { ref: `${name.toUpperCase()}_API_KEY`, configured: this.keys.locked ? null : this.keys.saved.includes(keyCompany(name)), source: null }
    });
    const tools = [{ name: "fs.read", actionClass: "READ_ONLY", paths: ["./workspace/**"], deniedPaths: [], hosts: [], binaries: [], nativeSandbox: null }];
    return {
      ...(this.pdfWords && { pdfWords: true }),
      schemaVersion: "2026-09-08", agentId: this.agent, demo: this.demo, providers: this.demo ? [provider("stub")] : [...[...LOCAL, ...COMPANIES].map(provider), ...this.#personal()], nativeCsrfToken: "stand-in", ...(this.order && { start: { ais: this.order, ...(this.work && { work: this.work }) } }),
      scope: { ready: this.folder, digest: "f".repeat(64), approvalRequired: true, tools, message: this.folder ? "" : "Workspace tools are unavailable: no signed runtime firewall policy — run: amc firewall enable" },
      limits: { maxActive: 4, maxSteps: MOST_STEPS, steps: USUAL_STEPS, maxTokens: 16_384, turnTimeoutMs: 3_600_000, idleTimeoutMs: 900_000, lifetimeMs: 10_800_000, maxEvents: 512, maxEventBytes: 2_097_152, maxPromptBytes: 262_144 },
      validation: { ready: this.folder, configSha256: "c".repeat(64), message: "Check a file",
        checks: [{ id: "report", title: "Check report", requiredTool: "fs.read" }] }, boundary: "", executionBlocked: false, shell: { unconfined: false }
    };
  }

  /** The two AIs that answer only a person at this computer, as nativeTaskConnections.ts lists them. */
  #personal(): Json[] {
    const { plan } = this.keys, input = { formats: ["text", "amc-image-input@2"], imageMimeTypes: ["image/png", "image/jpeg"], maxImages: 8, maxPromptFrameBytes: 12_582_912 };
    return [...(this.small ? [{ id: "ondevice", local: true, tools: false, credential: null, model: "fixed", models: [{ id: "made-up-small", name: "Small AI on this Mac" }], input: { formats: ["text"], imageMimeTypes: [] } }] : []),
      ...(plan?.state === "connected" ? [{ id: "chatgpt", local: false, plan: true, tools: false, credential: null, model: "required", input, models: MODELS.chatgpt }] : [])];
  }

  /** Keeps a question: its words, and each picture as an event of its own. Returns the words. */
  #asked(chat: Chat, body: Body): string {
    const { parts = [] } = (body.input ?? {}) as { parts?: { type: string; text?: string; mimeType?: string; data?: string }[] };
    const text = typeof body.prompt === "string" ? body.prompt : parts.flatMap((part) => part.text ?? []).join("");
    if (this.promptRefusal) return text;
    this.#event(chat, "user", text);
    for (const { mimeType, data = "" } of parts.filter(({ type }) => type === "image")) {
      chat.events.push({ cursor: chat.events.length + 1, kind: "user", text: "", evidence: "committed",
        attachment: { type: "image", mimeType, byteLength: Buffer.from(data, "base64").length, sha256: createHash("sha256").update(Buffer.from(data, "base64")).digest("hex") } } as unknown as ChatEvent);
    }
    return text;
  }

  /** The choices that the record of a new chat holds, or null after a refusal. `before`: those of the chat it goes on from. */
  #chosen(ai: ChatAi, body: Body, refuse: (status: number, code: string, error: string) => void, before?: Choices): { settings?: Choices } | null {
    try {
      const settings = this.settings.recorded(ai, body.settings as Choices | undefined, before);
      return Object.keys(settings).length > 0 ? { settings } : {};
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error;
      refuse(error.statusCode, error.code, error.message);
      return null;
    }
  }

  async #start(body: Body, done: (status: number, data: unknown) => void, refuse: (status: number, code: string, error?: string) => void): Promise<void> {
    const again = [...this.chats.values()].find(({ view }) => view.clientRequestId === body.clientRequestId);
    if (again) return done(202, this.#shown(again));
    if (Object.keys(body).some((field) => !FIELDS.start!.includes(field)) || !/^[0-9a-f-]{36}$/.test(body.clientRequestId ?? "")) return refuse(400, "NATIVE_INVALID_REQUEST");
    if (body.provider !== "stub" && !body.model) return refuse(400, "NATIVE_MODEL_REQUIRED");
    if (this.#active().length >= 4) return refuse(429, "NATIVE_CAPACITY");
    if (body.tools === "workspace" && !this.folder) return refuse(409, "NATIVE_TOOLS_NOT_READY");
    const ai = { provider: body.provider as ChatView["provider"], model: (body.model as string | undefined) ?? null, tools: body.tools as ChatView["tools"] };
    const chosen = this.#chosen(ai, body, refuse);
    if (!chosen) return;
    const mcp = (body.mcp as string[] | undefined)?.map((name) => {
      const { id, tools, kinds } = this.servers.find((one) => `${String(one.scope)}:${String(one.id)}` === name) as { id: string; tools: string[]; kinds: string[] };
      return { id: name, sha256: "d".repeat(64), must: false, tools: tools.map((tool, at) => ({ name: tool, as: `mcp_${id}_${at}`, kind: kinds[at] })), ...(this.broken.includes(name) && { out: true }) };
    }) as ChatView["mcp"];
    const view = this.#view({ ...ai, ...chosen, toolsDigest: body.toolsDigest as string ?? null, state: "starting",
      ...(body.toolNames ? { toolNames: body.toolNames as string[] } : {}), ...(mcp && { mcp }),
      clientRequestId: body.clientRequestId!, lastClientRequestId: body.clientRequestId! });
    const chat: Chat = { view, events: [], ends: [], words: "", held: false, readers: new Set() };
    this.chats.set(view.taskId, chat);
    await wait(this.startTakes);
    const company = ![...LOCAL, ...PERSONAL].includes(view.provider) && !this.keys.saved.includes(keyCompany(view.provider));
    if (company) {
      this.#set(chat, { state: "failed", sessionId: null, history: { status: "not-started" } as unknown as ChatView["history"], error: "The selected provider's operator credential reference is not configured." });
    } else {
      const question = this.#asked(chat, body);
      this.#set(chat, { state: "running", title: firstWords(question) });
      void this.#write(chat, question);
    }
    done(202, this.#shown(chat));
  }

  #active(): Chat[] {
    return [...this.chats.values()].filter(({ view }) => ["idle", "releasing", "failed", ...BUSY].includes(view.state));
  }

  #read(chat: Chat, action: string, url: URL, request: IncomingMessage, response: ServerResponse, done: (status: number, data: unknown) => void): void {
    if (action === "live") return this.#listen(chat, request, response);
    if (action === "timeline") {
      const paid = chat.ends.flatMap(({ costUsd }) => (typeof costUsd === "number" ? [costUsd] : []));
      const cost = { usd: paid.length > 0 ? paid.reduce((sum, usd) => sum + usd, 0) : null, estimate: paid.length > 0, unpriced: chat.ends.length - paid.length };
      const asked = url.searchParams.get("answer"), end = asked ? chat.ends.find(({ hash }) => hash === asked) : undefined;
      const events = chat.ends.flatMap(({ turn, at, from = at, costUsd, thinking, hash = id() }) => [{ index: turn * 6 - 1, type: "turn/start", ts: from, eventHash: id() },
        { index: turn * 6, type: "turn/end", ts: at, eventHash: hash, ...(typeof costUsd === "number" && { cost: { usd: costUsd, estimate: true } }), ...(thinking && { thinking: true }) }, { index: turn * 6 + 1, type: "turn/seal", ts: at, eventHash: id() }]);
      return done(200, { taskId: chat.view.taskId, eventCount: events.length, headEventHash: id(), events, truncated: false, review: "none-flagged", cost, ...(end && { thoughts: { text: end.thinking, cut: false, gone: false } }) });
    }
    if (action === "next") return done(200, this.next);
    const cursor = Number(url.searchParams.get("cursor") ?? 0);
    return done(200, { task: this.#shown(chat), events: chat.events.slice(cursor), truncated: false });
  }

  async #change(chat: Chat, action: string, body: Body, done: (status: number, data: unknown) => void, refuse: (status: number, code: string, error?: string) => void, unknown: () => void): Promise<void> {
    const soon = action === "title" || (action === "fork" && Object.keys(body).some((key) => !["clientRequestId", "expectedRevision", "byItself"].includes(key)));
    if (!FIELDS[action] || (soon && !this.later)) return unknown();
    if (Object.keys(body).some((field) => !FIELDS[action]!.includes(field)) ||
      ("again" in body && (body.again !== true || body.words !== true || body.whole || body.newTools)) ||
      ("byItself" in body && body.byItself !== true) || ("intent" in body && body.intent !== "rest" && body.intent !== "end-permission")) return refuse(400, "NATIVE_INVALID_REQUEST");
    if (action === "turn" && body.clientRequestId === chat.view.lastClientRequestId) return done(202, this.#shown(chat));
    if (action !== "title" && body.expectedRevision !== chat.view.revision) return refuse(409, "NATIVE_STALE_REVISION");
    const { state } = chat.view;
    if (body.byItself !== undefined && body.byItself !== true) return refuse(400, "NATIVE_INVALID_REQUEST");
    if (chat.view.pausedByPerson && (body.byItself || body.takeOver)) return refuse(409, "NATIVE_CHAT_PAUSED", "You paused this chat, so AMC sends nothing into it by itself until you send a message.");
    if (action === "turn") {
      if (state !== "idle") return refuse(409, "NATIVE_TURN_BUSY");
      const question = this.#asked(chat, body);
      this.#set(chat, { state: "running", pausedByPerson: undefined, revision: chat.view.revision + 1, lastClientRequestId: body.clientRequestId!, error: null, failure: undefined }); // turnEndReason still tells of the answer before
      void this.#write(chat, question);
    } else if (action === "resume") {
      // Also a chat whose answer failed is still open. It has to be let go first: seen with the real server.
      if (["idle", "failed", ...BUSY].includes(state)) return refuse(409, "NATIVE_ALREADY_ACTIVE");
      if (!chat.view.canResume) return refuse(409, "NATIVE_NOT_RESUMABLE");
      if (this.#active().length >= 4) return refuse(429, "NATIVE_CAPACITY");
      await wait(this.startTakes);
      this.#set(chat, { state: "idle", pausedByPerson: undefined });
      return done(200, this.#shown(chat));
    } else if (action === "release") {
      if (BUSY.includes(state)) return refuse(409, "NATIVE_TURN_BUSY");
      if (body.intent !== undefined && body.intent !== "rest" && body.intent !== "end-permission") return refuse(400, "NATIVE_INVALID_REQUEST");
      if (body.intent === "end-permission") return refuse(409, "NATIVE_TASK_CHANGED");
      if (state !== "closed") this.#set(chat, { state: "released", ...(body.intent === undefined && !chat.view.trial && { pausedByPerson: true as const }) });
      return done(200, this.#shown(chat));
    } else if (action === "cancel") {
      this.#set(chat, { state: "cancel-requested" });
      chat.stop?.();
    } else if (action === "verify") {
      // AMC closes a chat only while it stands open. One that was let go stays as it is: seen with the real server.
      if (!chat.view.sessionId) return refuse(409, "NATIVE_NO_SESSION");
      if (state !== "released") this.#set(chat, { state: "closed", verification: "workspace-key-consistency" });
    } else if (action === "archive") {
      if (state !== "closed") return refuse(409, "NATIVE_ARCHIVE_NOT_CLOSED");
      if (chat.view.error?.startsWith("The prior submission")) return refuse(409, "NATIVE_ARCHIVE_UNCERTAIN");
      this.#set(chat, { archived: true });
    } else if (action === "title") {
      this.#set(chat, { title: (body.title as string) || firstWords(chat.events[0]?.text ?? "") });
      return done(200, this.#shown(chat));
    } else return this.#fork(chat, body, done, refuse);
    done(202, this.#shown(chat));
  }

  /** The copy takes words only, or all of the chat with `whole`. `upTo` counts the messages of the person: 1 is the first question with its answer, 0 is none. */
  #fork(chat: Chat, body: Body, done: (status: number, data: unknown) => void, refuse: (status: number, code: string, error: string) => void): void {
    const { provider = chat.view.provider, model = chat.view.model, replaces } = body as { provider?: ChatView["provider"]; model?: string; replaces?: boolean };
    // As the real server: the same request gets the same copy, and a chat goes on in one copy only.
    const made = [...this.chats.values()].find(({ view }) => view.clientRequestId === body.clientRequestId);
    if (made) return done(202, this.#shown(made));
    if (replaces && chat.view.continuedBy) return refuse(409, "NATIVE_TASK_CONTINUED", "This chat goes on in a new chat, so it takes no more messages. Open the new chat.");
    const asked = chat.events.flatMap(({ kind }, index) => (kind === "user" ? [index] : []));
    const events = chat.events.slice(0, asked[(body.upTo as number | undefined) ?? asked.length]);
    const tools = "f".repeat(64); // the list of today, as the options give it
    if (chat.view.tools === "workspace" && !body.newTools && chat.view.toolsDigest !== tools) return refuse(409, "NATIVE_SCOPE_CHANGED", "The tools have changed. Check them and start a new chat.");
    if (!body.whole && events.some(({ kind, attachment }) => attachment || !["user", "assistant"].includes(kind))) {
      return refuse(409, "NATIVE_FORK_UNSUPPORTED_FORMAT", "This chat holds more than words. AMC copies only words.");
    }
    if (body.tools && chat.view.tools === "workspace") return refuse(409, "NATIVE_FORK_FOLDER", "This chat works in a folder. Start a new chat for the web, or for a chat without a folder.");
    const ai = { provider, model, tools: body.tools as ChatView["tools"] ?? chat.view.tools }, chosen = this.#chosen(ai, body, refuse, chat.view.settings ?? {});
    if (!chosen) return;
    const tookOver = body.takeOver ? { provider: chat.view.provider, message: Number(body.upTo) + 1 } : chat.view.tookOver;
    const view = this.#view({ ...ai, ...chosen, ...(tookOver && { tookOver }), ...(chat.view.tools === "workspace" && { toolsDigest: tools }), state: "idle", clientRequestId: body.clientRequestId!, lastClientRequestId: body.clientRequestId!, title: replaces ? chat.view.title : firstWords(events[0]?.text ?? "New chat") });
    const next: Chat = { view, events: events.map((event) => ({ ...event })), ends: [], words: "", held: false, readers: new Set() };
    this.#set(next, {});
    this.chats.set(view.taskId, next);
    if (body.whole) next.view = { ...next.view, turnEndReason: "complete" };
    if (replaces) this.#set(chat, { state: "closed", continuedBy: view.taskId });
    done(202, this.#shown(next));
  }

  /* ---- what AMC knows about the person, and the skills: other builders make these routes ---- */

  /** Which of two answers the person took, as the page told AMC. */
  readonly taken: Body[] = [];
  #person(path: string, method: string, body: Body, url: URL, give: (status: number, value: unknown) => void): void {
    const missing = () => give(404, { ok: false, error: `API route not found: ${method} ${path}` });
    const ok = (data: unknown) => give(200, { ok: true, data });
    if (path === "/api/v1/about-you/ais" && method === "POST") { this.taken.push(body); return ok({ counted: true }); }
    if (path === "/api/v1/skills") return this.skills ? ok({ skills: this.skills }) : missing();
    const about = this.about;
    if (!about) return missing();
    if (path === "/api/v1/about-you" && method === "PATCH" && this.order) {
      const { was, is } = (body as { order: { was: unknown; is: { provider: string; model: string }[] } }).order;
      if (JSON.stringify(was) !== JSON.stringify(this.order)) return give(409, { ok: false, error: "It changed while you were reading. Open it again.", code: "LIST_CHANGED" });
      this.order = is;
      return ok({ order: is });
    }
    if (path === "/api/v1/about-you/used") {
      return ok({ turns: about.used.filter(({ chat }) => chat === url.searchParams.get("chat")).map(({ turn, lines }) => ({ turn, lines })) });
    }
    if (path === "/api/v1/about-you/signals") return ok({ ask: about.ask });
    if (path.startsWith("/api/v1/about-you/asked/")) about.ask = null;
    return ok({ on: true, lines: [], added: body.answer === "yes" ? ["line-1"] : [] });
  }
}
