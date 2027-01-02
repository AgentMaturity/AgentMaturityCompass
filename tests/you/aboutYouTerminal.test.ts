/** The terminal: the lines go along with a message of `amc agent-loop chat`, and with nothing else that runs there. */
import { mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { verifyAgentRun, type AgentRunSummary } from "../../src/agent/runReport.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { LIVE_FRAME_ENV } from "../../src/llm/adapter/liveTextPreview.js";
import { holdsAboutYou } from "../../src/prompt/context/aboutYouContext.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { initToolsConfig, loadToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { terminalAboutYou } from "../../src/you/aboutYouChat.js";
import { nativeRouteDefaults } from "../../src/llm/nativeRouteDefaults.js";
import { savePresets } from "../../src/presets/agentPresets.js";
import { changeAboutYou, removeAboutYou, type AboutYou } from "../../src/you/aboutYouStore.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { chatProject, givenMessages, PERSON, rowText, tellAmc } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const cwd = process.cwd();
let project = "", home = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-terminal-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = chatProject();
  process.chdir(project);
});
afterEach(() => {
  process.chdir(cwd); vi.unstubAllEnvs();
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
});

interface Options { chat?: boolean; session?: string; more?: string[] }
/** One message as the chat sends it: `amc agent-loop run` with the mark that the chat sets on this process. */
async function run(text: string, options: Options = {}): Promise<{ out: string[]; errors: string[]; failed: boolean }> {
  vi.stubEnv(LIVE_FRAME_ENV, options.chat === false ? undefined : "1");
  const out: string[] = [], errors: string[] = [], failures: string[] = [];
  const program = new Command().exitOverride();
  registerAgentCommands(program, { log: line => out.push(line), error: line => errors.push(line), fail: () => failures.push("failed"), exit: () => undefined });
  await program.parseAsync(["agent-loop", "run", "--credentials-home", home, text, "--json", "--keep-open", ...(options.more ?? []),
    ...(options.session === undefined ? [] : ["--session", options.session])], { from: "user" });
  return { out, errors, failed: failures.length > 0 };
}
async function message(text: string, options: Options = {}): Promise<string> {
  const { out, errors, failed } = await run(text, options);
  expect(failed, errors.join("\n")).toBe(false);
  return (JSON.parse(out.at(-1) ?? "{}") as AgentRunSummary).sessionId;
}
const got = (sessionId: string) => givenMessages(project, sessionId).filter(holdsAboutYou).map(text => text.split("\n- ")[1]?.split("\n")[0]);

describe("a message of the terminal chat", () => {
  test("gets the lines of this computer; a script that starts a run does not", async () => {
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    expect(got(await message("hello"))).toEqual(["Short answers first."]);
    expect(got(await message("hello", { chat: false }))).toEqual([]);
  });

  test("uses the same lines for a matching account created here", async () => {
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    const { userId } = initUsersConfig({ workspace: project, username: userInfo().username, password: "correct-horse-battery-staple" }).owner;
    expect(got(await message("hello"))).toEqual(["Short answers first."]);
    removeAboutYou(userId, { amcHome: home });
    expect(got(await message("hello"))).toEqual([]);
    tellAmc(home, userId, [{ kind: "answers", text: "Long answers." }]);
    expect(got(await message("hello"))).toEqual(["Long answers."]);
  });

  test("keeps a matching account created elsewhere separate from the computer account", async () => {
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    vi.stubEnv("AMC_HOME", join(home, "other"));
    const { userId } = initUsersConfig({ workspace: project, username: userInfo().username, password: "correct-horse-battery-staple" }).owner;
    vi.stubEnv("AMC_HOME", home);
    expect(got(await message("hello"))).toEqual([]);
    tellAmc(home, userId, [{ kind: "answers", text: "Long answers." }]);
    expect(got(await message("hello"))).toEqual(["Long answers."]);
  });

  test("gets the lines of the account with the name of the computer account, and never both", async () => {
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    const { userId } = initUsersConfig({ workspace: project, username: userInfo().username, password: "correct-horse-battery-staple" }).owner;
    // An account that already has a file keeps it when the computer has its own lines.
    tellAmc(home, PERSON, [{ kind: "answers", text: "Long answers." }]);
    const file = (id: string) => join(home, "state", "about-you", id + ".json");
    renameSync(file(PERSON), file(userId));
    const session = await message("hello");
    expect(got(session)).toEqual(["Long answers."]);
    expect(givenMessages(project, session).join("\n")).not.toContain("Short answers first.");
  });

  test("a chat goes on after the person wrote a first line and after they deleted everything", async () => {
    const session = await message("one");
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    expect(await message("two", { session })).toBe(session);
    removeAboutYou(THIS_COMPUTER, { amcHome: home });
    expect(await message("three", { session })).toBe(session);
    const withLines = readNativeSessionEvents(project, session).filter(row => row.event_type === "user/message" && holdsAboutYou(rowText(project, row)));
    expect(withLines.map(row => (JSON.parse(row.meta_json) as { amcSession: { turn: number; step: number } }).amcSession)).toEqual([expect.objectContaining({ turn: 2, step: 1 })]);
    expect((await verifyAgentRun(project, session)).integrityOk).toBe(true);
  });

  test("a helper of the chat gets nothing", async () => {
    tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
    const config = loadToolsConfig(project);
    initToolsConfig(project, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
    const goal = "say hello";
    const session = await message(JSON.stringify({ tool: "delegate", arguments: { runAs: "writer", goal } }), { more: ["--tools", "workspace", "--delegate"] });

    const ledger = openLedger(project, { readonly: true });
    const messages = (() => { try { return ledger.getAllEvents().filter(row => row.event_type === "user/message").map(row => ({ session: row.session_id, text: rowText(project, row) })); } finally { ledger.close(); } })();
    const helpers = messages.filter(row => row.session !== session);
    expect(helpers.some(row => row.text.includes(goal))).toBe(true);
    expect(helpers.filter(row => row.text.includes("Short answers") || holdsAboutYou(row.text))).toEqual([]);
    expect(got(session)).toEqual(["Short answers first."]);
  });
});

describe("a chat that was given lines goes on", () => {
  /** Two AIs on this computer, the second one stands in for the first. No request leaves this process. */
  const asked: { url: string; body: string }[] = [];
  beforeEach(() => {
    asked.length = 0;
    savePresets(project, [{ id: "local", description: "two local AIs", providerId: "lmstudio", model: "m", fallbacks: [{ providerId: "vllm", model: "m" }] }]);
    vi.stubGlobal("fetch", async (url: string, init: { body: Uint8Array }) => {
      asked.push({ url, body: Buffer.from(init.body).toString("utf8") });
      const piece = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }],
        ...(finish === null ? {} : { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) })}\n\n`;
      return new Response(`${piece({ role: "assistant", content: "ok" }, null)}${piece({}, "stop")}data: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    tellAmc(home, THIS_COMPUTER, [{ kind: "work", text: "I am a nurse." }]);
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const change = (next: Partial<AboutYou>) => changeAboutYou(THIS_COMPUTER, value => ({ ...value, ...next }), { amcHome: home });
  const more = ["--preset", "local", "--tools", "none"];

  test("not while one of its AIs may not get them, the one that stands in among them", async () => {
    const session = await message("one", { more });
    expect(asked.map(({ body }) => body.includes("I am a nurse."))).toEqual([true]);
    change({ hiddenFrom: ["vllm"] });
    for (const chat of [true, false]) {
      const { errors, failed } = await run("two", { session, more, chat });
      expect(failed).toBe(true);
      expect(errors.join("\n")).toContain("This chat holds lines about you that one of its AIs may not get now, so AMC sent nothing. Start a new chat.");
    }
    expect(asked).toHaveLength(1);

    const { errors, failed } = await run("two", { more: [...more, "--fork-from", session] });
    expect(failed, errors.join("\n")).toBe(false);
    expect(asked.map(({ body }) => body.includes("I am a nurse."))).toEqual([true, false]);
  });

  test("after a pause, with the lines of the earlier messages and no new ones", async () => {
    const session = await message("one", { more });
    change({ on: false });
    await message("two", { session, more });
    expect(asked.map(({ body }) => body.split("I am a nurse.").length - 1)).toEqual([1, 1]);
  });
});

/** Whether a new chat with these AIs gets the lines. Each AI is at its usual address, or at the one after the space. */
const given = async (...ais: string[]) => {
  vi.stubEnv(LIVE_FRAME_ENV, "1");
  const routes = ais.map(ai => ai.split(" ")).map(([providerId = "", address]) => ({ providerId, baseUrl: address ?? nativeRouteDefaults(providerId)?.defaultBaseUrl ?? "http://127.0.0.1:11434" }));
  const [part] = terminalAboutYou({ workspace: project, agentId: "default", sessionId: "chat", goesOn: false, ais: routes, amcHome: home })!;
  return (await part!.collect({ sessionId: "chat", turn: 1, step: 1 })) !== "";
};
const hide = (...hiddenFrom: string[]) => changeAboutYou(THIS_COMPUTER, value => ({ ...value, hiddenFrom }), { amcHome: home });

test("with a company switched off, an AI at an address that is not its own gets nothing: AMC cannot see who reads there", async () => {
  tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
  const elsewhere = ["vllm https://ai.somewhere.invalid", "ollama https://ai.somewhere.invalid", "ollama http://192.168.1.5:11434", "anthropic https://ai.somewhere.invalid",
    "azure-openai https://ai.somewhere.invalid", "azure-openai https://openai.azure.com.somewhere.invalid", "azure-openai http://somebody.openai.azure.com", "azure-openai https://somebody-openai.azure.com"];
  const own = ["vllm http://127.0.0.1:9999", "ollama http://[::1]:11434", "anthropic https://api.anthropic.com/", "azure-openai https://somebody.openai.azure.com/openai", "chatgpt", "codex",
    "ondevice amc://on-device", "stub http://stub.invalid"];
  for (const ai of [...elsewhere, ...own]) expect(await given(ai), ai).toBe(true);
  hide("xai");
  for (const ai of elsewhere) expect(await given(ai), ai).toBe(false);
  for (const ai of own) expect(await given(ai), ai).toBe(true);
  expect(await given("anthropic", "vllm https://ai.somewhere.invalid")).toBe(false);
  hide("azure-openai");
  expect(await given("azure-openai https://somebody.openai.azure.com/openai")).toBe(false);
  expect(await given("openai")).toBe(true);
});

test("a company on the list that this AMC does not know closes every AI on the internet", async () => {
  tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
  for (const unknown of ["google", "made-up-ai"]) {
    hide(unknown);
    for (const ai of ["gemini", "anthropic", "openrouter", "azure-openai https://somebody.openai.azure.com"]) expect(await given(ai), `${unknown}: ${ai}`).toBe(false);
    expect(await given("ollama"), unknown).toBe(true);
  }
});

test("every AI that can stand in for the first must be allowed to see the lines", async () => {
  tellAmc(home, THIS_COMPUTER, [{ kind: "answers", text: "Short answers first." }]);
  expect(await given("anthropic", "openai", "openrouter")).toBe(true);
  hide("chatgpt");
  expect(await given("anthropic")).toBe(true);
  expect(await given("ollama")).toBe(true);
  // ChatGPT, Codex and OpenAI are one company; OpenRouter hands the words on, and AMC cannot see to whom.
  for (const ais of [["chatgpt"], ["codex"], ["openai"], ["anthropic", "openai-responses"], ["openrouter"], ["an-ai-amc-does-not-know"]]) {
    expect(await given(...ais), ais.join()).toBe(false);
  }
  hide("ollama");
  expect(await given("ollama")).toBe(false);
  expect(await given("lmstudio")).toBe(true);
});
