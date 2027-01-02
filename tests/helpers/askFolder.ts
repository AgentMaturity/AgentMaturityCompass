/**
 * A folder of a person and an AI that answers what the test says, for `amc ask`. The AI speaks Ollama's language on
 * 127.0.0.1. Each answer is a text, a step (`{ tool, input }`) or an error of the AI company (`{ status }`).
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { runAsk, type AskHost, type AskOptions } from "../../src/cli/ask/askRun.js";
import { ensureInstantVaultMode } from "../../src/cli/instantVaultMode.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

type Said = string | { readonly tool: string; readonly twice?: boolean; readonly input: Record<string, unknown> } | { readonly status: number } | { readonly cut: string };
/** A function writes the answer from the question, for example to give back a code that stands in it. */
export type Reply = Said | ((asked: Sent) => Said);
export interface Sent { readonly model: string; readonly options?: { readonly num_predict?: number }; readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly messages: readonly { readonly role: string; readonly content: string }[] }

interface StandIn { readonly url: string; readonly sent: Sent[]; replies: Reply[]; close(): Promise<void> }

/** AMC gives a tool with a dot in its name another one for the AI: fs.write goes out as amc_fs_write_ and a fingerprint. */
const nameSent = (asked: Sent, tool: string): string => asked.tools?.map(one => one.function.name).find(name => name === tool || name.startsWith(`amc_${tool.replace(".", "_")}_`)) ?? tool;

async function standInAi(): Promise<StandIn> {
  const sent: Sent[] = [], ai: { replies: Reply[] } = { replies: [] };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => { body += part.toString("utf8"); });
    request.on("end", () => {
      const asked = JSON.parse(body) as Sent, next = ai.replies.shift() ?? "OK", reply = typeof next === "function" ? next(asked) : next;
      sent.push(asked);
      if (typeof reply === "object" && "status" in reply) { response.writeHead(reply.status, { "content-type": "application/json" }); response.end("{\"error\":\"words of another program\"}"); return; }
      const row = { model: asked.model, created_at: "2026-12-24T10:00:00Z" };
      const message = typeof reply === "string" ? { role: "assistant", content: reply } : "cut" in reply ? { role: "assistant", content: reply.cut }
        : { role: "assistant", content: "I look first. ", tool_calls: Array.from({ length: reply.twice ? 2 : 1 }, () => ({ function: { name: nameSent(asked, reply.tool), arguments: reply.input } })) };
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(`${JSON.stringify({ ...row, message, done: false })}\n`);
      response.end(`${JSON.stringify({ ...row, message: { role: "assistant", content: "" }, done: true, done_reason: typeof reply === "object" && "cut" in reply ? "length" : "stop",
        total_duration: 1, load_duration: 1, prompt_eval_count: 5, prompt_eval_duration: 1, eval_count: 3, eval_duration: 1 })}\n`);
    });
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  return Object.assign(ai, { sent, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => { server.closeAllConnections(); return new Promise<void>(resolve => { server.close(() => { resolve(); }); }); } });
}

/** What `amc`, `amc chat` and `amc ask` do for a person in a new folder (ensureInstantWorkspace in src/cli.ts). */
export function setUpFolder(folder: string): void {
  ensureInstantVaultMode(folder);
  initWorkspace({ workspacePath: folder, agentName: "Agent", trustBoundaryMode: "isolated", startingRules: true });
}

/** From here on nothing of the set-up is left in this process: the key is locked and the environment names no passphrase. */
export function asNewProcess(folder: string): void { lockVault(folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", ""); }

/** AMC says the first eight signs of a record. The tests ask for all of it. */
function wholeNumber(folder: string, short: string | undefined): string {
  if (short === undefined) return "";
  const ledger = openLedger(folder);
  try { return ledger.getAllEvents().find(row => row.session_id.startsWith(short))?.session_id ?? ""; } finally { ledger.close(); }
}

export interface Asked { readonly out: string; readonly errors: string; readonly code: number | undefined; readonly record: string }

export interface AskFolder {
  readonly folder: string;
  readonly ai: StandIn;
  /** Is a person at the terminal? */
  person(there: boolean): void;
  ask(question: string, options?: AskOptions & { readonly pipe?: string }): Promise<Asked>;
}

/** Every test gets a folder that AMC set up by itself, and nobody at the terminal. */
export function askFolder(options: { readonly setUp?: boolean } = {}): AskFolder {
  const start = process.cwd(), terminal = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  let folder = "", ai: StandIn;
  const person = (there: boolean): void => { Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: there }); };
  beforeEach(async () => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-ask-")));
    ai = await standInAi();
    // The stand-in has no model catalogue. Keep discovery away from the person's own server.
    const companies = await import("../../src/llm/companyRequest.js");
    vi.spyOn(companies, "learnLocalModel").mockResolvedValue(undefined);
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", ""); vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    person(false);
    if (options.setUp !== false) { setUpFolder(folder); asNewProcess(folder); }
    process.chdir(folder);
  });
  afterEach(async () => {
    process.chdir(start);
    if (terminal) Object.defineProperty(process.stdin, "isTTY", terminal); else Reflect.deleteProperty(process.stdin, "isTTY");
    vi.unstubAllEnvs(); vi.restoreAllMocks();
    await ai.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    get folder() { return folder; }, get ai() { return ai; }, person,
    ask: async (question, { pipe, ...more } = {}) => {
      const out: string[] = [], errors: string[] = [];
      let code: number | undefined;
      const host: AskHost = { write: text => { out.push(text); }, error: line => { errors.push(line); }, exit: one => { code ??= one; },
        readStdin: async () => pipe ?? null, setUp: setUpFolder };
      await runAsk(question === "" ? [] : [question], { ...(more.ai === undefined && more.provider === undefined && !more.continue && more.from === undefined ? { ai: "ollama/small" } : {}),
        ...(more.ai === "" || more.provider !== undefined ? {} : { baseUrl: ai.url }), ...more, ...(more.ai === "" ? { ai: undefined } : {}) }, host);
      const said = errors.join("\n");
      return { out: out.join(""), errors: said, code, record: wholeNumber(folder, /session check ([0-9a-f]{8})/.exec(said)?.[1]) };
    }
  };
}

/** A store made in another folder. The only model that can answer is the test's loopback server. */
export async function lockedAskStore(folder: string): Promise<string> {
  const { LocalCredentialsService } = await import("../../src/credentials/localCredentialsService.js");
  const { credentialRef } = await import("../../src/credentials/credentialRef.js");
  const name = "TEST_LOCAL_MODEL_KEY", home = join(folder, "keys");
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, ".credentials.yaml"));
  vi.stubEnv("AMC_CREDENTIALS_STORE_KEY", undefined);
  vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", undefined);
  vi.stubEnv(name, undefined);
  const service = new LocalCredentialsService({ homeDir: home, projectDir: null, workspace: null,
    env: { AMC_VAULT_PASSPHRASE: "separate-test-folder-passphrase" }, includeDotenv: false, watch: false });
  try { await service.set(credentialRef(name), "first-folder-sentinel"); }
  finally { await service.close(); }
  return name;
}
