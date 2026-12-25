import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { helpers, helperWords } from "../../../src/acp/client/helpers.js";
import { helperFailures } from "../../../src/llm/aiFailures.js";

const root = "/api/v1/program-chats";
const digest = (): string => randomBytes(32).toString("hex");
type Body = Record<string, unknown>;
interface Entry {
  cursor: number;
  turn: number;
  kind: "question" | "answer" | "failure" | "refusal";
  text: string;
  recordId: string;
}
interface Chat {
  taskId: string;
  helperId: "codex";
  revision: number;
  state: "running" | "ready" | "closed" | "stopped";
  updatedAt: number;
}
const keys = (body: Body, ...fields: string[]): boolean => Object.keys(body).sort().join() === fields.sort().join();

/** One personal conversation. Only test data crosses the local HTTP connection. */
export class ProgramStandIn {
  enabled = false;
  signedIn = true;
  hold = false;
  changed = false;
  signedOut = false;
  readonly file = digest();
  readonly calls: string[] = [];
  readonly prompts: string[] = [];
  readonly readers = new Set<ServerResponse>();
  readonly reviews = new Map<string, string>();
  readonly events: Entry[] = [];
  readonly chat: Chat = { taskId: digest(), helperId: "codex", revision: 0, state: "ready", updatedAt: Date.now() };

  private offers(): object {
    return { words: helperWords, helpers: helpers.map(({ name, id, company, reason }) => {
      const enabled = this.enabled && id === "codex";
      return { name, id, company, enabled, signIn: "unknown", payment: "unknown", reason: enabled ? null : reason ?? "Not on Windows yet.",
        version: null, path: enabled ? "/Applications/ChatGPT.app/Contents/Resources/codex" : null, digest: enabled ? this.file : null };
    }) };
  }

  private record(kind: Entry["kind"], text: string): void {
    this.events.push({ cursor: this.events.length + 1, turn: this.chat.revision, kind, text, recordId: randomUUID() });
    this.chat.updatedAt = Date.now();
  }

  private finish(stop: boolean): void {
    if (this.chat.state !== "running") return;
    this.chat.state = stop ? "stopped" : "ready";
    this.record(stop ? "failure" : "answer", stop ? helperFailures.STOPPED : "Answer " + this.chat.revision);
    const data = JSON.stringify({ turn: this.chat.revision, matches: !stop });
    for (const reader of this.readers) reader.write("event: end\ndata: " + data + "\n\n");
  }

  interrupt(): void {
    this.chat.revision++;
    this.record("question", "Before restart");
    this.chat.state = "stopped";
    this.record("failure", "AMC lost contact with Codex. Check your usage before continuing.");
  }

  private listen(response: ServerResponse): void {
    response.writeHead(200, { "content-type": "text/event-stream" });
    this.readers.add(response);
    response.once("close", () => this.readers.delete(response));
    const data = { turn: this.chat.revision, from: 0, text: "" };
    response.write(this.chat.state === "running" ? "event: words\ndata: " + JSON.stringify(data) + "\n\n" : "event: idle\ndata: {}\n\n");
  }

  async answer(request: IncomingMessage, response: ServerResponse, path: string, url: URL): Promise<void> {
    response.setHeader("cache-control", "no-store");
    const give = (status: number, data: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    };
    const done = (data: unknown, status = 200): void => give(status, { ok: true, data });
    const fail = (status: number, code: string): void => give(status, { ok: false, error: "Check this chat.", code, requestId: randomUUID() });
    const invalid = (): void => fail(400, "INPUT_INVALID");
    const { taskId, revision, state } = this.chat;
    const suffix = path.slice(root.length);
    if (this.signedOut) return fail(401, "SESSION_REQUIRED");
    if (request.method === "GET") {
      if (!suffix && !url.search) return done({ tasks: revision ? [this.chat] : [] });
      if (suffix === "/helpers" && !url.search) return done(this.offers());
      if (!revision || !suffix.startsWith("/" + taskId)) return fail(404, "CHAT_NOT_FOUND");
      if (suffix === "/" + taskId + "/live" && !url.search) return this.listen(response);
      if (suffix !== "/" + taskId || !/^\?cursor=\d+$/.test(url.search)) return invalid();
      return done({ task: { ...this.chat, version: "1.2.3" }, events: this.events.slice(Number(url.searchParams.get("cursor"))),
        nextCursor: this.events.length });
    }
    if (request.method !== "POST" || url.search) return invalid();
    if (request.headers["x-amc-native-intent"] !== "task-workspace-v1" || request.headers["x-amc-native-csrf"] !== "stand-in" ||
        request.headers.origin !== "http://" + request.headers.host) return fail(403, "PERSON_ONLY");
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const body = JSON.parse(text) as Body;
    const action = suffix.split("/").at(-1) || "start";
    this.calls.push(action);
    if (!this.enabled) return fail(403, "HELPER_DISABLED");
    if (suffix && !suffix.startsWith("/helpers/codex/") && !suffix.startsWith("/" + taskId + "/")) return fail(404, "CHAT_NOT_FOUND");
    if (action === "review") {
      if (!keys(body, "digest") || body.digest !== this.file) return fail(409, "PROGRAM_CHANGED");
      const reviewId = randomUUID(), pin = digest();
      this.reviews.set(reviewId, pin);
      return done({ reviewId, digest: pin, expiresTs: Date.now() + 300000 });
    }
    const decision = ["digest", "reviewId"];
    if (["start", "resume", "status", "login"].includes(action)) {
      if (typeof body.reviewId !== "string" || this.reviews.get(body.reviewId) !== body.digest ||
          !this.reviews.delete(body.reviewId) || (action === "start" && this.changed)) return fail(409, "PROGRAM_CHANGED");
    }
    if (action === "status" || action === "login") {
      if (!keys(body, ...decision)) return invalid();
      if (action === "login") this.signedIn = true;
      return done(this.signedIn ? { signIn: "in", payment: "plan", next: "ready" } :
        { signIn: "out", payment: "unknown", next: "open-program" });
    }
    if (action !== "start" && (body.expectedRevision !== revision || state === "closed")) return fail(409, "CHAT_CHANGED");
    if (action === "stop" || action === "close" || action === "resume") {
      if (!keys(body, "expectedRevision", ...(action === "resume" ? decision : []))) return invalid();
      if (action === "resume" && !this.signedIn) return fail(409, "SIGN_IN_REQUIRED");
      if (action !== "resume") this.finish(true);
      this.chat.state = action === "stop" ? "stopped" : action === "close" ? "closed" : "ready";
      return done({ taskId, revision, state: this.chat.state });
    }
    if (state === "running") return fail(409, "CHAT_BUSY");
    if (state !== "ready" || (action === "start") !== (revision === 0)) return fail(409, "CHAT_CHANGED");
    const extra = action === "start" ? ["helperId", ...decision] : ["expectedRevision"];
    if (!keys(body, "clientRequestId", "prompt", ...extra) || typeof body.prompt !== "string" ||
        !/^[a-f0-9-]{36}$/.test(String(body.clientRequestId)) || (action === "start" && body.helperId !== "codex")) return invalid();
    if (!this.signedIn) return fail(409, "SIGN_IN_REQUIRED");
    this.prompts.push(body.prompt);
    this.chat.revision++;
    this.chat.state = "running";
    this.record("question", body.prompt);
    done({ taskId, revision: this.chat.revision, state: "running" }, 202);
    if (!this.hold) this.finish(false);
  }
}
