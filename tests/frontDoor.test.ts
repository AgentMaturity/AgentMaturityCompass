import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInReport, SignInState } from "../src/setup/agentSignIn.js";
import {
  chatArgs,
  defaultChoice,
  menuOptions,
  parseLastChoice,
  readLastChoice,
  runFrontDoor,
  saveLastChoice,
  scoreNextStep,
  shouldShowFrontDoor,
  type FrontDoorChoice,
  type FrontDoorIo,
  type FrontDoorState
} from "../src/setup/frontDoor.js";
import { detectProviderKeys } from "../src/setup/quickSetup.js";

const report = (id: "claude" | "codex", state: SignInState): SignInReport =>
  ({ id, displayName: id === "claude" ? "Claude Code" : "Codex", state, next: "" });

function state(over: Partial<FrontDoorState> = {}): FrontDoorState {
  return { signIn: [report("claude", "not-installed"), report("codex", "not-installed")], providerKeys: [], studioRunning: false,
    hasRun: false, lastChoice: null, ...over };
}

it("offers to go on with the last chat only when there is one, by its first words, and starts it", async () => {
  expect(menuOptions(state()).map(option => option.value)).not.toContain("last-chat");
  expect(menuOptions(state({ lastChat: null })).map(option => option.value)).not.toContain("last-chat");
  expect(menuOptions(state({ lastChat: "The March invoice\u001b[2J" }))[1]).toEqual({ value: "last-chat", name: "Go on with your last chat: The March invoice\\u001b[2J" });
  expect(menuOptions(state({ lastChat: "" }))[1]!.name).toBe("Go on with your last chat");
  const f = fake(["last-chat"]);
  await runFrontDoor(f.io);
  expect(f.amc).toEqual([["(chat env)", "agent-loop", "chat", "--continue"]]);
});

const values = (s: FrontDoorState): FrontDoorChoice[] => menuOptions(s).map((option) => option.value);

describe("front door gate", () => {
  // The settings of whoever runs this test do not count.
  beforeEach(() => { vi.stubEnv("AMC_HOME", join(tmpdir(), "amc-front-door-no-home")); });
  afterEach(() => { vi.unstubAllEnvs(); });
  const terminal = { args: [] as string[], env: {}, stdinTTY: true, stdoutTTY: true, operatorOk: true };
  it("shows the menu only for a bare amc in a terminal run by a person", () => {
    expect(shouldShowFrontDoor(terminal)).toBe(true);
  });
  it.each([
    ["any argument", { args: ["--json"] }],
    ["--no-menu", { args: ["--no-menu"] }],
    ["a command", { args: ["up"] }],
    ["AMC_NO_MENU=1", { env: { AMC_NO_MENU: "1" } }],
    ["stdin not a terminal", { stdinTTY: false }],
    ["stdout not a terminal", { stdoutTTY: false }],
    ["an agent marker or agent mode", { operatorOk: false }]
  ])("keeps today's behaviour with %s", (_label, over) => {
    expect(shouldShowFrontDoor({ ...terminal, ...over })).toBe(false);
  });
});

describe("menu options", () => {
  it("offers only what can work now when nothing is detected and keeps the demo selected", () => {
    const s = state();
    expect(values(s)).toEqual(["browser-chat", "demo-chat", "build", "console", "score"]);
    expect(defaultChoice(s)).toBe("demo-chat");
    expect(defaultChoice(state({lastChoice:"browser-chat"}))).toBe("demo-chat");
  });
  it("pre-selects watching a signed-in Claude Code, and offers Codex sign-in when Codex is signed out", () => {
    const s = state({ signIn: [report("claude", "signed-in"), report("codex", "signed-out")] });
    expect(menuOptions(s)[1]).toEqual({ value: "watch-claude", name: "Watch Claude Code as it works (signed in)" });
    expect(values(s)).toEqual(["browser-chat", "watch-claude", "sign-in-codex", "demo-chat", "build", "console", "score"]);
    expect(defaultChoice(s)).toBe("watch-claude");
  });
  it("pre-selects Codex when only Codex is signed in, and leaves out an agent AMC could not read", () => {
    const s = state({ signIn: [report("claude", "unknown"), report("codex", "signed-in")] });
    expect(values(s)).toEqual(["browser-chat", "watch-codex", "demo-chat", "build", "console", "score"]);
    expect(menuOptions(s)[1]!.name).toBe("Watch Codex as it works (signed in)");
    expect(defaultChoice(s)).toBe("watch-codex");
  });
  it("names the key it found for chat and pre-selects chat over the demo", () => {
    const s = state({ signIn: [report("claude", "signed-out"), report("codex", "not-installed")],
      providerKeys: [{ id: "openai", displayName: "OpenAI", apiKeyEnv: "OPENAI_API_KEY" }] });
    expect(menuOptions(s)).toContainEqual({ value: "chat", name: "Chat with an AI (OPENAI_API_KEY found)" });
    expect(menuOptions(s)).toContainEqual({ value: "sign-in-claude", name: "Sign in to Claude Code first" });
    expect(defaultChoice(s)).toBe("chat");
  });
  it("says the score is empty until AMC has a run", () => {
    expect(menuOptions(state()).at(-1)!.name).toBe("Score this folder (no score yet)");
    expect(menuOptions(state({ hasRun: true })).at(-1)!.name).toBe("Score this folder");
  });
  it("says when AMC is already running", () => {
    expect(menuOptions(state({ studioRunning: true }))).toContainEqual({ value: "console", name: "Open AMC in my browser (AMC is running)" });
  });
  it("pre-selects the last choice while it is still offered, else the best one", () => {
    expect(defaultChoice(state({ lastChoice: "score" }))).toBe("score");
    expect(defaultChoice(state({ lastChoice: "watch-claude" }))).toBe("demo-chat");
  });
  // 2026-11-15: after one "Build an agent" pick, Enter alone started AMC's services and opened the system browser.
  it("never pre-selects a remembered choice that starts services or opens a browser", () => {
    expect(defaultChoice(state({ lastChoice: "build" }))).toBe("demo-chat");
    expect(defaultChoice(state({ lastChoice: "console" }))).toBe("demo-chat");
    expect(defaultChoice(state({ lastChoice: "demo-chat" }))).toBe("demo-chat");
    expect(defaultChoice(state({ lastChoice: "sign-in-codex", signIn: [report("codex", "signed-out")] }))).toBe("sign-in-codex");
  });
});

describe("score next step", () => {
  it("names one next step from what was detected", () => {
    expect(scoreNextStep(state({ signIn: [report("claude", "signed-in"), report("codex", "signed-in")] }))).toBe("Next: run amc and choose Watch Claude Code.");
    expect(scoreNextStep(state({ signIn: [report("claude", "signed-out"), report("codex", "signed-in")] }))).toBe("Next: run amc and choose Watch Codex.");
    expect(scoreNextStep(state({ providerKeys: [{ id: "openai", displayName: "OpenAI", apiKeyEnv: "OPENAI_API_KEY" }] }))).toBe("Next: run amc and choose Chat with an AI.");
    expect(scoreNextStep(state())).toBe("Next: run amc and choose Try made-up answers.");
  });
  it("without detection (no terminal, --no-menu) points at the menu", () => {
    expect(scoreNextStep(null)).toBe("Next: type amc to open AMC or choose a job.");
  });
});

describe("chat arguments", () => {
  it("passes a native provider and its key's reference name, never a key value", () => {
    expect(chatArgs({ id: "openai", displayName: "OpenAI", apiKeyEnv: "OPENAI_API_KEY" })).toEqual(["agent-loop", "chat", "--provider", "openai", "--credential", "OPENAI_API_KEY"]);
  });
  it("lets chat ask when the provider has no native route, and uses the stub for the demo", () => {
    expect(chatArgs({ id: "not-a-route", displayName: "X", apiKeyEnv: "X_KEY" })).toEqual(["agent-loop", "chat"]);
    expect(chatArgs(null)).toEqual(["agent-loop", "chat", "--provider", "stub"]);
  });
});

describe("remembered choice", () => {
  const dirs: string[] = [];
  afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
  it("parses only a known choice", () => {
    expect(parseLastChoice(JSON.stringify({ lastChoice: "console" }))).toBe("console");
    expect(parseLastChoice(JSON.stringify({ lastChoice: "rm -rf" }))).toBeNull();
    expect(parseLastChoice("{not json")).toBeNull();
    expect(parseLastChoice(null)).toBeNull();
  });
  it("writes and reads .amc/front-door.json", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-front-door-"));
    dirs.push(ws);
    expect(readLastChoice(ws)).toBeNull();
    mkdirSync(join(ws, ".amc"));
    saveLastChoice(ws, "demo-chat");
    expect(JSON.parse(readFileSync(join(ws, ".amc", "front-door.json"), "utf8"))).toEqual({ lastChoice: "demo-chat" });
    expect(readLastChoice(ws)).toBe("demo-chat");
    writeFileSync(join(ws, ".amc", "front-door.json"), "garbage");
    expect(readLastChoice(ws)).toBeNull();
  });
});

describe("provider key detection (quick setup's list)", () => {
  it("reports the env names that hold a non-empty key", () => {
    expect(detectProviderKeys({ OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: " ", GROQ_API_KEY: "y" }).map((key) => key.apiKeyEnv)).toEqual(["OPENAI_API_KEY", "GROQ_API_KEY"]);
  });
});

interface Fake { io: FrontDoorIo; lines: string[]; amc: string[][]; tools: string[]; opened: string[]; saved: FrontDoorChoice[]; scores: string[] }

function fake(picks: FrontDoorChoice[], { answers: replies, ...over }: Omit<Partial<FrontDoorIo>, "answers"> & { states?: FrontDoorState[]; answers?: boolean[]; origin?: (string | null)[]; codes?: number[] } = {}): Fake {
  const f: Fake = { lines: [], amc: [], tools: [], opened: [], saved: [], scores: [] } as unknown as Fake;
  const states = over.states ?? [state({ signIn: [report("claude", "signed-in"), report("codex", "signed-in")] })];
  const answers = [...(replies ?? [])];
  const origins = [...(over.origin ?? [null, "http://127.0.0.1:4000"])];
  const codes = [...(over.codes ?? [])];
  let detected = 0;
  f.io = {
    log: (line) => f.lines.push(line),
    detect: () => states[Math.min(detected++, states.length - 1)]!,
    select: async () => picks.shift()!,
    confirm: async () => answers.shift() ?? true,
    runAmc: (args, chat, extraEnv) => { f.amc.push([...(chat === true ? ["(chat env)"] : []), ...args, ...Object.entries(extraEnv ?? {}).map(([name, value]) => `${name}=${value}`)]); return codes.shift() ?? 0; },
    portsIfDefaultBusy: async () => null,
    runTool: (binary) => { f.tools.push(binary); return 0; },
    openUrl: (url) => { f.opened.push(url); return true; },
    studioOrigin: () => (origins.length > 1 ? origins.shift()! : origins[0]!),
    saveChoice: (choice) => f.saved.push(choice),
    showScore: async (next) => { f.scores.push(next); },
    ...over
  };
  return f;
}

describe("the coding setup in the menu (UX-01)", () => {
  it("offers the setup for a menu workspace, never pre-selected, and the coding chat once it is set up", () => {
    const fresh = state({ coding: "can-set-up" });
    expect(menuOptions(fresh)).toContainEqual({ value: "coding-setup", name: "Set up file edits and commands (asks you first)" });
    expect(defaultChoice(fresh)).toBe("demo-chat");
    expect(defaultChoice(state({ coding: "can-set-up", lastChoice: "coding-setup" })), "a remembered setup is not pre-selected").toBe("demo-chat");
    const ready = state({ coding: "ready" });
    expect(values(ready)).toEqual(["browser-chat", "coding-chat", "demo-chat", "build", "console", "score"]);
    expect(defaultChoice(ready)).toBe("coding-chat");
    expect(values(state())).not.toContain("coding-setup");
  });

  it("runs init --coding, comes back to the menu, then starts the coding chat that asks before each edit or command", async () => {
    const f = fake(["coding-setup", "coding-chat"], { states: [state({ coding: "can-set-up" }), state({ coding: "ready" })] });
    await runFrontDoor(f.io);
    expect(f.amc).toEqual([["(chat env)", "init", "--coding"],
      ["agent-loop", "chat", "--provider", "stub", "--tools", "workspace", "--approval-mode", "default"]]);
  });
});

describe("runFrontDoor", () => {
  // 2026-11-14: AMC's default gateway port is one per machine and a busy one is refused, so a second folder could not start.
  it("when another AMC folder holds the default ports, asks before starting this folder on its own, and names the port", async () => {
    const ports = { AMC_GATEWAY_PORT: "50001", AMC_PROXY_PORT: "50002" };
    const yes = fake(["console"], { portsIfDefaultBusy: async () => ports, answers: [true] });
    await runFrontDoor(yes.io);
    expect(yes.amc).toEqual([["(chat env)", "up", "--no-baseline", "AMC_GATEWAY_PORT=50001", "AMC_PROXY_PORT=50002"]]);
    expect(yes.lines.join("\n")).toContain("Another AMC folder is already running");
    expect(yes.lines.join("\n")).toContain("AMC_GATEWAY_PORT=50001");
    const no = fake(["console"], { portsIfDefaultBusy: async () => ports, answers: [false] });
    await runFrontDoor(no.io);
    expect(no.amc).toEqual([]);
    expect(no.opened).toEqual([]);
    expect(no.lines.join("\n")).toContain("run amc down in the other folder");
  });


  it("speaks before the sign-in checks", async () => {
    const f = fake(["score"]);
    const detect = f.io.detect;
    await runFrontDoor({ ...f.io, detect: () => {
      expect(f.lines[0]).toBe("AMC starts on this computer. This takes a few seconds.");
      return detect();
    } });
  });

  it("build an agent: starts AMC (the A4 preview is on by default) and opens the five questions; a running AMC is left as it is", async () => {
    const f = fake(["build"]);
    await runFrontDoor(f.io);
    expect(f.amc).toEqual([["(chat env)", "up", "--no-baseline"]]);
    expect(f.opened).toEqual(["http://127.0.0.1:4000/console/a4?new=1"]);
    const instructions = f.lines.join("\n");
    expect(instructions).toContain("five short questions");
    expect(instructions).toContain("amc account");
    expect(instructions).toContain("authenticator");
    expect(instructions).toContain("without a key");
    expect(instructions).not.toContain("amc user init");
    const running = fake(["build"], { origin: ["http://127.0.0.1:4000"], states: [state({ studioRunning: true })] });
    await runFrontDoor(running.io);
    expect(running.amc).toEqual([]);
    expect(running.lines.join("\n")).toContain("run amc down, then choose this line again");
  });

  it("watch Claude Code: starts AMC, asks before writing the hook, installs observe only, then offers to start claude", async () => {
    const f = fake(["watch-claude"], { answers: [true, true] });
    await runFrontDoor(f.io);
    expect(f.amc).toEqual([["(chat env)", "up", "--no-baseline"], ["(chat env)", "connect", "hooks", "install", "--provider", "claude-code", "--mode", "observe", "--agent", "default", "--bridge-url", "http://127.0.0.1:4000"]]);
    expect(f.tools).toEqual(["claude"]);
    expect(f.saved).toEqual(["watch-claude"]);
    expect(f.lines.at(-1)).toContain("http://127.0.0.1:4000/console");
  });
  it("does not start AMC again when it is running, and changes nothing when consent is refused", async () => {
    const f = fake(["watch-codex"], { answers: [false], origin: ["http://127.0.0.1:4000"] });
    await runFrontDoor(f.io);
    expect(f.amc).toEqual([]);
    expect(f.tools).toEqual([]);
    expect(f.lines.join("\n")).toContain("Nothing was changed");
  });
  it("codex: installs the codex hook, and does not start codex on no", async () => {
    const f = fake(["watch-codex"], { answers: [true, false], origin: ["http://127.0.0.1:4000"] });
    await runFrontDoor(f.io);
    expect(f.amc[0]).toContain("codex");
    expect(f.tools).toEqual([]);
    expect(f.lines.join("\n")).toContain("amc connect hooks status --provider codex");
  });
  it("stops with a plain message when AMC cannot start or the hook cannot be installed", async () => {
    const down = fake(["watch-claude"], { codes: [1] });
    await runFrontDoor(down.io);
    expect(down.amc).toEqual([["(chat env)", "up", "--no-baseline"]]);
    expect(down.lines.join("\n")).toContain("AMC did not start");
    const refused = fake(["watch-claude"], { codes: [1], origin: ["http://127.0.0.1:4000"] });
    await runFrontDoor(refused.io);
    expect(refused.tools).toEqual([]);
    expect(refused.lines.join("\n")).toContain("The watch hook was not installed");
  });
  it("says so when AMC started but its address cannot be read", async () => {
    const f = fake(["console"], { origin: [null] });
    await runFrontDoor(f.io);
    expect(f.opened).toEqual([]);
    expect(f.lines.join("\n")).toContain("AMC did not start");
  });
  it("sign-in runs amc login, then returns to the menu with fresh detection", async () => {
    const f = fake(["sign-in-claude", "score"], { states: [state({ signIn: [report("claude", "signed-out"), report("codex", "not-installed")] }), state()] });
    await runFrontDoor(f.io);
    expect(f.amc).toEqual([["login", "claude"]]);
    expect(f.scores).toEqual(["Next: run amc and choose Try made-up answers."]);
    expect(f.saved).toEqual(["sign-in-claude", "score"]);
  });
  it("chat, demo chat and console run the existing commands", async () => {
    const key = { id: "anthropic", displayName: "Anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" };
    const chat = fake(["chat"], { states: [state({ providerKeys: [key] })] });
    await runFrontDoor(chat.io);
    expect(chat.amc).toEqual([["(chat env)", "agent-loop", "chat", "--provider", "anthropic", "--credential", "ANTHROPIC_API_KEY"]]);
    const demo = fake(["demo-chat"]);
    await runFrontDoor(demo.io);
    expect(demo.amc).toEqual([["(chat env)", "agent-loop", "chat", "--provider", "stub"]]);
    const open = fake(["console"], { origin: ["http://127.0.0.1:4000"] });
    await runFrontDoor(open.io);
    expect(open.opened).toEqual(["http://127.0.0.1:4000/console"]);
  });
  it("asks before opening a browser, and on a no prints the address and opens nothing", async () => {
    for (const [pick, path] of [["console", "/console"], ["build", "/console/a4?new=1"]] as const) {
      const asked: string[] = [];
      const f = fake([pick], { origin: ["http://127.0.0.1:4000"], confirm: async (message) => { asked.push(message); return false; } });
      await runFrontDoor(f.io);
      expect(asked).toEqual([`Open http://127.0.0.1:4000${path} in your browser now?`]);
      expect(f.opened).toEqual([]);
      expect(f.lines.join("\n")).toContain(`Open http://127.0.0.1:4000${path} in your browser.`);
    }
  });
  it("prints the console address when the browser cannot be opened", async () => {
    const f = fake(["console"], { origin: ["http://127.0.0.1:4000"], openUrl: () => false });
    await runFrontDoor(f.io);
    expect(f.lines.join("\n")).toContain("Open http://127.0.0.1:4000/console in your browser");
  });
});
