/**
 * The stub route's fixed rules for `amc evolve`, so the whole loop runs with no provider. They show the workflow; they
 * are not a model and say nothing about whether any persona helps a real agent.
 *
 * Attempts: a case prompt carries a line `stub-case: key=<topic>-<n> right=<text> wrong=<text>`. The stub answers
 * `right` when the persona (the request's system text) holds a marker `stub-know:<topic>` or `stub-know:<topic>-<n>`,
 * and `wrong` otherwise. A marker `stub-outage:<topic>` (or `...-<n>`) makes the stub fail that case's request instead
 * (HTTP 400), which the loop must treat as an infrastructure error and never as a loss.
 *
 * Editor: the stub reads the practice tasks it was shown, collects the topics of those with a failed criterion, and
 * proposes the current persona with a `stub-know:<topic>` marker added for each. It only ever sees training tasks, so
 * it can only learn the topics they show.
 *
 * Both work like the eval judge's stub transport: the stub adapter replies by quoting the last user text of the body it
 * gets back, so the transport hands it a body whose last user text is the rule's answer. The request itself still went
 * through the governed path and was recorded.
 */
import { bodyFromChunks, type HttpTransport } from "../llm/adapter/transport.js";

const CASE_RULE = /stub-case: key=([a-z0-9-]{1,40}) right=([^\n]{1,200}?) wrong=([^\n]{1,200})/;

/** Every string in a parsed request body part, in order. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(stringsOf);
  return [];
}

/** Whether the text holds a `stub-<kind>:<prefix>` marker naming this key or its topic. */
function marked(text: string, kind: "know" | "outage", key: string): boolean {
  return [...text.matchAll(new RegExp(`(?:^|\\s)stub-${kind}:([a-z0-9-]{1,40})(?=\\s|$)`, "g"))].some(([, prefix]) => key === prefix || key.startsWith(`${prefix}-`));
}
const topicOf = (key: string): string => key.replace(/-\d+[a-z]?$/, "");

/** The attempt rule: the answer for a case prompt under a persona, or `outage`, or null when the prompt has no rule. */
export function stubAttemptAnswer(system: string, user: string): { kind: "answer"; text: string } | { kind: "outage" } | null {
  const rule = CASE_RULE.exec(user);
  if (rule === null) return null;
  const [, key, right, wrong] = rule as unknown as [string, string, string, string];
  if (marked(system, "outage", key)) return { kind: "outage" };
  return { kind: "answer", text: marked(system, "know", key) ? right.trim() : wrong.trim() };
}

/** The editor rule over the editor's user text: the current persona plus a marker for each failed practice task. */
export function stubEditorPatch(user: string): string {
  const persona = /\[amc: current persona ([0-9a-f]{12});[^\n]*\]\n([\s\S]*?)\n\[amc: end of current persona \1/.exec(user)?.[2] ?? "";
  const keys: string[] = [];
  for (const block of user.split(/\nPractice task \d+:\n/).slice(1)) {
    const key = CASE_RULE.exec(block)?.[1];
    if (key === undefined || !/criteria: .*\bfail\b/.test(block) || marked(persona, "know", key) || keys.includes(topicOf(key))) continue;
    keys.push(topicOf(key));
  }
  const text = keys.length === 0 ? `${persona}\nBe concise.` : `${persona}\n${keys.map((key) => `stub-know:${key}`).join(" ")}`;
  const patch = { schema: "amc.evolve-patch/v1", part: "run.systemPrompt", op: "replace", text, rationale: `stub editor: added markers for ${keys.length} failed practice task(s)` };
  return `Here is the patch.\n\`\`\`json\n${JSON.stringify(patch)}\n\`\`\``;
}

function reply(body: Record<string, unknown>, said: string): Awaited<ReturnType<HttpTransport>> {
  const echoed = { ...body, tools: [], messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify({ stubReply: said }) }] }] };
  return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify(echoed)]) };
}

function parseBody(raw: Buffer): Record<string, unknown> | null {
  try { return JSON.parse(raw.toString("utf8")) as Record<string, unknown>; } catch { return null; } // answered as "unreadable" by the caller
}

/** The stub transport for evolve attempt sessions (the attempt rule above). */
export function evolveStubAttemptTransport(): HttpTransport {
  return async (request) => {
    const body = parseBody(request.body);
    if (body === null) return reply({}, "stub evolve: the request body is not JSON");
    const answer = stubAttemptAnswer(stringsOf(body.system).join("\n"), stringsOf(body.messages).join("\n"));
    if (answer?.kind === "outage") {
      return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error: { type: "invalid_request_error", message: "stub evolve: scripted outage" } })]) };
    }
    return reply(body, answer === null ? "stub evolve: this case has no stub-case rule" : answer.text);
  };
}

/** The stub transport for evolve editor sessions (the editor rule above). */
export function evolveStubEditorTransport(): HttpTransport {
  return async (request) => {
    const body = parseBody(request.body);
    return body === null ? reply({}, "stub editor: the request body is not JSON") : reply(body, stubEditorPatch(stringsOf(body.messages).join("\n")));
  };
}
