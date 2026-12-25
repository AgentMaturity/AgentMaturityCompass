/**
 * `amc` alone in a person's terminal is `amc chat` (opensChat). `amc menu` is one menu of what can work right now, the best
 * choice pre-selected (watch Claude Code or Codex, chat, open the console, or the score).
 *
 * Every action runs the existing command (`amc up`, `amc connect hooks install`, `amc agent-loop chat`, `amc login`) as a
 * child with the terminal attached, so each keeps its own vault gates, agent-marker refusals and confirmations. The menu
 * itself never runs without a terminal or under an agent marker.
 * Decisions are pure functions; terminal, process and file I/O come in through FrontDoorIo.
 */
import { logo } from "../cliFormat.js";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import inquirer from "inquirer";
import { getAgentPaths } from "../fleet/paths.js";
import { quietly } from "../net/companyNetwork.js";
import { readyAi, rowPicker, type ReadyAi } from "./starterAi.js";
import { menuWanted, plainLines, seesAll } from "./terminalChoices.js";
import { runningStudioBridgeBase } from "../studio/studioBridge.js";
import { defaultPortOrFree } from "../studio/studioLifecycle.js";
import { writeFileAtomic } from "../utils/fs.js";
import { inspectSignIn, type SignInReport } from "./agentSignIn.js";
import { codingAdoptionBlockers, hasCodingSetup } from "./codingAdoption.js";
import { codingMoveInterrupted } from "./codingMove.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { vaultExists, vaultOpensWith } from "../vault/vault.js";
import { NATIVE_FIRST_USE_PROVIDERS } from "./nativeFirstUseGuide.js";
import { lastChatName } from "./nativeInteractiveNavigation.js";
import { detectProviderKeys, type DetectedProviderKey } from "./quickSetup.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { stripAmcSecrets } from "../utils/providerKeys.js";

const FRONT_DOOR_CHOICES = ["browser-chat", "watch-claude", "watch-codex", "sign-in-claude", "sign-in-codex", "coding-chat", "coding-setup", "last-chat", "chat", "demo-chat", "build",
  "console", "score"] as const;
export type FrontDoorChoice = (typeof FRONT_DOOR_CHOICES)[number];

export interface FrontDoorState {
  readonly signIn: readonly SignInReport[];
  readonly providerKeys: readonly DetectedProviderKey[];
  readonly studioRunning: boolean;
  readonly hasRun: boolean;
  readonly lastChoice: FrontDoorChoice | null;
  /** UX-01: this folder has `init --coding`'s setup ("ready"), or is a menu workspace that can move to it ("can-set-up"). */
  readonly coding?: "ready" | "can-set-up" | "interrupted";
  /** What answers when the person chooses to chat here, besides a key in the environment (starterAi.ts). Null: the list of `amc chat` helps to get one. */
  readonly answers?: ReadyAi | null;
  /** "How much you see" is on Pro: the menu then has the lines that only open another page of the same. */
  readonly all?: boolean;
  /** The first words of the newest terminal chat that can go on; empty when AMC cannot show them. */
  readonly lastChat?: string | null;
}

export interface MenuOption {
  readonly value: FrontDoorChoice;
  readonly name: string;
}

/** `amc` with no argument at all, AMC_NO_MENU unset, the chat not switched off (terminal.menu), a terminal on both ends, and a person (interactiveOperator). */
export function shouldShowFrontDoor(input: { args: readonly string[]; env: NodeJS.ProcessEnv; stdinTTY: boolean; stdoutTTY: boolean; operatorOk: boolean }): boolean {
  return input.args.length === 0 && !input.env.CI && !input.env.GITHUB_ACTIONS && input.env.AMC_NO_MENU !== "1" && input.stdinTTY && input.stdoutTTY && input.operatorOk && menuWanted();
}

/** `amc` alone opens a chat for a person at a terminal, as `claude`, `codex` and `pi` do. A pipe, a script and an AI get the score of the folder. */
export const opensChat = (args: readonly string[]): boolean => args.length === 0 && shouldShowFrontDoor({ args, env: process.env,
  stdinTTY: process.stdin.isTTY === true, stdoutTTY: process.stdout.isTTY === true, operatorOk: interactiveOperator({ workspace: process.cwd() }).ok });

const AGENTS = {
  claude: { watch: "watch-claude", signIn: "sign-in-claude", name: "Claude Code", provider: "claude-code", binary: "claude" },
  codex: { watch: "watch-codex", signIn: "sign-in-codex", name: "Codex", provider: "codex", binary: "codex" }
} as const;

function agentOption(report: SignInReport): MenuOption | null {
  const agent = AGENTS[report.id];
  if (report.state === "signed-in") return { value: agent.watch, name: `Watch ${agent.name} as it works (signed in)` };
  if (report.state === "signed-out") return { value: agent.signIn, name: `Sign in to ${agent.name} first` };
  return null; // not installed, or its status could not be read: nothing it offers can work right now
}

/** `chat` in a folder that is ready for work: the same command with the tools of the folder, so one line is enough for both. */
function chatOption({ coding, providerKeys: [key], answers }: FrontDoorState): MenuOption {
  const found = key !== undefined ? ` (${key.apiKeyEnv} found)` : " (choose an AI)", ai = key === undefined && answers ? escapeTerminalControls(answers.name) : null;
  return coding === "ready" ? { value: "coding-chat", name: `Work here with ${ai ?? `an AI${found}`}. It asks before edits and commands` }
    : { value: "chat", name: `Chat here in the terminal${ai === null ? found : `, with ${ai}`}` };
}

/** Only options that can work now, in this order: chat here, in the browser, the last chat, the agents, the demo, a job, the score. */
export function menuOptions(state: FrontDoorState): MenuOption[] {
  return [
    chatOption(state),
    { value: "browser-chat", name: "Chat with an AI in my browser" },
    ...(state.lastChat === undefined || state.lastChat === null ? [] : [{ value: "last-chat" as const, name: `Go on with your last chat${state.lastChat === "" ? "" : `: ${escapeTerminalControls(state.lastChat)}`}` }]),
    ...state.signIn.map(agentOption).filter((option): option is MenuOption => option !== null),
    ...(state.coding === "can-set-up" ? [{ value: "coding-setup" as const, name: "Set up file edits and commands (asks you first)" }]
      : state.coding === "interrupted" ? [{ value: "coding-setup" as const, name: "Finish or undo the interrupted setup (asks you first)" }] : []),
    { value: "demo-chat", name: "Try made-up answers (no account or key needed)" },
    { value: "build", name: "Give an agent a job" },
    ...(state.all === true || state.studioRunning ? [{ value: "console" as const, name: state.studioRunning ? "Open AMC in my browser (AMC is running)" : "Open AMC in my browser" }] : []),
    { value: "score", name: state.hasRun ? "Score this folder" : "Score this folder (no score yet)" }
  ];
}

const BEST: readonly FrontDoorChoice[] = ["watch-claude", "watch-codex", "coding-chat", "chat"];

/**
 * Choices that start AMC's background services, open a browser, or change what an agent may do here (the coding
 * setup): a remembered one is never the pre-selected line.
 */
const STARTS_SERVICES: readonly FrontDoorChoice[] = ["browser-chat", "watch-claude", "watch-codex", "build", "console", "coding-setup"];

/**
 * The last choice while it is still offered and does nothing beyond this terminal, else the most useful one that is.
 * A remembered line that starts services or opens a browser is not pre-selected: Enter by habit must not do that.
 */
export function defaultChoice(state: FrontDoorState): FrontDoorChoice {
  const offered = new Set(menuOptions(state).map((option) => option.value));
  if (state.lastChoice !== null && offered.has(state.lastChoice) && !STARTS_SERVICES.includes(state.lastChoice)) return state.lastChoice;
  return BEST.find((choice) => offered.has(choice)) ?? "score";
}

const NEXT_LABEL: Partial<Record<FrontDoorChoice, string>> = { "watch-claude": "Watch Claude Code", "watch-codex": "Watch Codex" };

/** One next step under the score: the best menu choice when AMC knows what is here, else the chat. */
export function scoreNextStep(state: FrontDoorState | null): string {
  const offered = new Set(state === null ? [] : menuOptions(state).map((option) => option.value));
  const watch = NEXT_LABEL[BEST.find((choice) => offered.has(choice)) ?? "chat"];
  return watch === undefined ? "Next: type amc and ask an AI to work here." : `Next: type amc menu and choose ${watch}.`;
}

/** `amc agent-loop chat` arguments: a found key's provider and its reference name (never the value), else the AI that is ready, else none: chat shows its list. */
export function chatArgs(key: DetectedProviderKey | null, answers: ReadyAi | null = null): string[] {
  if (key === null) return ["agent-loop", "chat", ...(answers?.ai === undefined ? [] : ["--provider", answers.ai.provider, "--model", answers.ai.model])];
  return NATIVE_FIRST_USE_PROVIDERS.includes(key.id) ? ["agent-loop", "chat", "--provider", key.id, "--credential", key.apiKeyEnv] : ["agent-loop", "chat"];
}

const isChoice = (value: unknown): value is FrontDoorChoice => FRONT_DOOR_CHOICES.includes(value as FrontDoorChoice);

export function parseLastChoice(text: string | null): FrontDoorChoice | null {
  if (text === null) return null;
  try {
    const value = (JSON.parse(text) as { lastChoice?: unknown }).lastChoice;
    return isChoice(value) ? value : null;
  } catch {
    return null;
  }
}

/** AMC's default gateway and proxy ports (src/config/envSchema.ts, src/gateway/config.ts): one set per machine. */
const DEFAULT_GATEWAY_PORT = 3210;
const DEFAULT_PROXY_PORT = 3211;
const choicePath = (workspace: string): string => join(workspace, ".amc", "front-door.json");

export function readLastChoice(workspace: string): FrontDoorChoice | null {
  return parseLastChoice(existsSync(choicePath(workspace)) ? readFileSync(choicePath(workspace), "utf8") : null);
}

/** Not a secret: only which menu entry was picked, so it is pre-selected next time. */
export function saveLastChoice(workspace: string, choice: FrontDoorChoice): void {
  writeFileAtomic(choicePath(workspace), `${JSON.stringify({ lastChoice: choice })}\n`, 0o644);
}

export interface FrontDoorIo {
  readonly log: (line: string) => void;
  readonly detect: () => FrontDoorState;
  /** Looks once, at the programs on this computer only, for an AI that can answer. */
  readonly answers?: () => Promise<ReadyAi | null>;
  readonly select: (message: string, options: readonly MenuOption[], selected: FrontDoorChoice) => Promise<FrontDoorChoice>;
  /** A yes/no question whose default is yes. */
  readonly confirm: (message: string) => Promise<boolean>;
  /**
   * Runs this AMC CLI with the terminal attached; returns its exit code. `chat` (the vault environment) is true for AMC's
   * own chat, for `amc up` and for the hook install the operator just said yes to: they may inherit the vault passphrase
   * bare amc already resolved for this operator. The vendor sign-in and claude or codex never get it.
   */
  readonly runAmc: (args: readonly string[], chat?: boolean, extraEnv?: Readonly<Record<string, string>>) => number;
  /** Free ports for this folder when another AMC folder holds the default gateway port and none was configured; else null. */
  readonly portsIfDefaultBusy: () => Promise<{ AMC_GATEWAY_PORT: string; AMC_PROXY_PORT: string } | null>;
  /** Runs claude or codex in this folder with the terminal attached; returns its exit code. */
  readonly runTool: (binary: string) => number;
  readonly openUrl: (url: string) => boolean;
  /** The running Studio's origin (http://host:port), or null when none runs for this workspace. */
  readonly studioOrigin: () => string | null;
  readonly saveChoice: (choice: FrontDoorChoice) => void;
  readonly showScore: (nextStep: string) => Promise<void>;
}

/**
 * The running AMC's origin, starting it with `amc up` (its own gates) when none runs. AMC's default gateway port is
 * shared by every folder, and a busy one is refused on purpose (clients that assume it would reach the other folder's
 * gateway). So when another folder holds it, the operator is asked before this folder starts on ports of its own.
 */
async function ensureStudio(io: FrontDoorIo, extraEnv: Readonly<Record<string, string>> = {}): Promise<string | null> {
  const running = io.studioOrigin();
  if (running !== null) return running;
  const ownPorts = await io.portsIfDefaultBusy();
  if (ownPorts !== null) {
    io.log("Another AMC folder is already running on this computer and holds AMC's default ports.");
    if (!(await io.confirm("Start AMC for this folder on its own ports?"))) {
      io.log("Nothing was started. To use the default ports here, run amc down in the other folder first.");
      return null;
    }
    io.log(`This folder's AMC uses gateway port ${ownPorts.AMC_GATEWAY_PORT}. Commands that send model traffic through AMC's gateway from here need `
      + `AMC_GATEWAY_PORT=${ownPorts.AMC_GATEWAY_PORT} set; amc connect prints the right address.`);
  }
  io.log("Starting AMC on this computer.");
  const origin = io.runAmc(["up", "--no-baseline"], true, { ...extraEnv, ...ownPorts }) === 0 ? io.studioOrigin() : null;
  if (origin === null) io.log("AMC did not start; the lines above say why. Fix that, then type amc menu again.");
  return origin;
}

async function watchAgent(io: FrontDoorIo, agent: (typeof AGENTS)[keyof typeof AGENTS]): Promise<void> {
  const origin = await ensureStudio(io);
  if (origin === null) return;
  if (!(await io.confirm(`Add AMC's watch hook to this project's ${agent.name} settings? It sends what ${agent.name} does to AMC on this computer (${origin}).`))) {
    io.log(`Nothing was changed. To add it later: amc connect hooks install --provider ${agent.provider} --mode observe --agent default`);
    return;
  }
  const install = ["connect", "hooks", "install", "--provider", agent.provider, "--mode", "observe", "--agent", "default", "--bridge-url", origin];
  // The yes above is the operator's go-ahead for this one signed change, so the install runs with the vault as this menu holds it.
  if (io.runAmc(install, true) !== 0) {
    io.log("The watch hook was not installed; the lines above say why.");
    return;
  }
  if (await io.confirm(`Start ${agent.name} here now?`)) io.runTool(agent.binary);
  else io.log(`Start ${agent.binary} in this folder when you are ready. Check the hook: amc connect hooks status --provider ${agent.provider}`);
  io.log(`See what the other program reported to AMC: ${origin}/console`);
}

/** A browser window is opened only on a yes; on a no, or when it cannot be opened, the address is printed instead. */
async function showInBrowser(io: FrontDoorIo, url: string): Promise<void> {
  const opened = (await io.confirm(`Open ${url} in your browser now?`)) && io.openUrl(url);
  io.log(opened ? `Opening ${url}` : `Open ${url} in your browser.`);
}

async function openConsole(io: FrontDoorIo): Promise<void> {
  const origin = await ensureStudio(io);
  if (origin === null) return;
  await showInBrowser(io, `${origin}/console`);
}

/**
 * Agent projects (A4 Forge) are a preview that Studio serves by default (AMC_A4_PREVIEW=0 turns it off). Choosing this
 * line starts AMC if needed and opens the five questions; an AMC that already runs is left as it is.
 */
async function buildAgent(io: FrontDoorIo, wasRunning: boolean): Promise<void> {
  const origin = await ensureStudio(io);
  if (origin === null) return;
  await showInBrowser(io, `${origin}/console/a4?new=1`);
  io.log("Sign in as the owner. To make the first account, type amc account and link your authenticator.");
  io.log("AMC asks five short questions and writes a plan. Nothing runs before the plan has its yes.");
  io.log("To look first, open More on Home and choose Try a guided example. It works with made-up data, without a key.");

  if (wasRunning) io.log("AMC was already running. If the page says agent projects are turned off, it was started with AMC_A4_PREVIEW=0: run amc down, then choose this line again.");
}

export const STARTING = "AMC starts on this computer. This takes a few seconds.";

async function openChat(io: FrontDoorIo): Promise<void> {
  const ports = io.studioOrigin() ? null : await io.portsIfDefaultBusy();
  if (io.runAmc(["up", "--no-baseline"], true, { ...ports, AMC_OPEN_CHAT: "1" }) !== 0)
    throw new Error("AMC did not start. Check the message above and type amc up.");
}

async function act(io: FrontDoorIo, choice: FrontDoorChoice, state: FrontDoorState): Promise<"done" | "menu"> {
  switch (choice) {
    case "browser-chat": await openChat(io); return "done";
    case "watch-claude": await watchAgent(io, AGENTS.claude); return "done";
    case "watch-codex": await watchAgent(io, AGENTS.codex); return "done";
    case "sign-in-claude": io.runAmc(["login", "claude"]); return "menu";
    case "sign-in-codex": io.runAmc(["login", "codex"]); return "menu";
    // `init --coding` asks the person before it changes anything, and the menu comes back with the coding chat on it.
    case "coding-setup": io.runAmc(["init", "--coding"], true); return "menu";
    // The operator's own environment: after the setup the vault opens only with the passphrase the person chose.
    case "coding-chat": io.runAmc([...chatArgs(state.providerKeys[0] ?? null, state.answers), "--tools", "workspace", "--approval-mode", "default"]); return "done";
    case "last-chat": io.runAmc(["agent-loop", "chat", "--continue"], true); return "done";
    case "chat": io.runAmc(chatArgs(state.providerKeys[0] ?? null, state.answers), true); return "done";
    case "demo-chat": io.runAmc(["agent-loop", "chat", "--provider", "stub"], true); return "done";
    case "build": await buildAgent(io, state.studioRunning); return "done";
    case "console": await openConsole(io); return "done";
    default: await io.showScore(scoreNextStep(state)); return "done";
  }
}

/** The menu loop: a sign-in returns to the menu with fresh detection; every other choice ends it. */
export async function runFrontDoor(io: FrontDoorIo): Promise<void> {
  io.log(logo(["Welcome to AMC.", "Choose what you want to do."]));
  const answers = await io.answers?.() ?? null;
  for (;;) {
    const state = { ...io.detect(), answers };
    const choice = await io.select("What do you want to do?", menuOptions(state), defaultChoice(state));
    io.saveChoice(choice);
    if ((await act(io, choice, state)) === "done") return;
  }
}

/** Ctrl-C belongs to the child (chat cancels a turn, claude handles its own); this process waits for it to exit. */
export function attached(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): number {
  const ignore = (): void => undefined;
  process.on("SIGINT", ignore);
  try {
    const result = spawnSync(command, [...args], { cwd, env, stdio: "inherit" });
    return result.error ? 127 : result.status ?? 1;
  } finally {
    process.off("SIGINT", ignore);
  }
}

function hasRun(workspace: string, agentId: string): boolean {
  try {
    const runs = getAgentPaths(workspace, agentId).runsDir;
    return existsSync(runs) && readdirSync(runs).some((name) => name.endsWith(".json"));
  } catch {
    return false;
  }
}

/** Whether `init --coding`'s setup is here, or this menu workspace can move to it; neither when a file cannot be read. */
function codingState(workspace: string): Pick<FrontDoorState, "coding"> {
  try {
    // A half-moved folder is never shown as ready: its only line finishes or undoes the move.
    if (codingMoveInterrupted(workspace)) return { coding: "interrupted" };
    if (hasCodingSetup(workspace)) return { coding: "ready" };
    return codingAdoptionBlockers(workspace).length === 0 ? { coding: "can-set-up" } : {};
  } catch {
    return {};
  }
}

/** Loopback only: the state file is unsigned workspace content, so a host that is not this machine is never a hook target. */
function studioOrigin(workspace: string): string | null {
  return runningStudioBridgeBase(workspace);
}

/** The menu with numbers, for a screen reader. */
async function selectInLines(message: string, options: readonly MenuOption[]): Promise<FrontDoorChoice> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const taken = await rowPicker({ plain: true, log: line => { console.log(line); }, ask: question => lines.question(question) })(message, options);
    if (taken === null) { console.log("Nothing was started."); process.exit(0); }
    return taken;
  } finally { lines.close(); }
}

/**
 * The terminal, process and file I/O runFrontDoor uses in a real terminal. `operatorEnv` is the environment as the
 * operator started amc, taken before the workspace step: that step can put the local vault passphrase into this
 * process's environment (loadLocalVaultPassphrase: an operator, never an agent, and only for a vault this machine
 * created). AMC's own chat, `amc up` and the hook install the operator confirmed inherit it, as bare amc signs its score with it.
 * The vendor sign-in, claude and codex never see it, and claude and codex are started without any of AMC's secret variables.
 */
export function terminalFrontDoorIo(params: { workspace: string; agentId: string; operatorEnv: NodeJS.ProcessEnv;
  openUrl: (url: string) => boolean; showScore: (nextStep: string) => Promise<void> }): FrontDoorIo {
  const { workspace, agentId, operatorEnv } = params;
  const entry = process.argv[1] ?? "";
  return {
    log: (line) => console.log(line),
    detect: () => ({ signIn: inspectSignIn(), providerKeys: detectProviderKeys(operatorEnv), studioRunning: studioOrigin(workspace) !== null,
      hasRun: hasRun(workspace, agentId), lastChoice: readLastChoice(workspace), lastChat: lastChatName(workspace, agentId), all: seesAll(workspace), ...codingState(workspace) }),
    answers: () => readyAi(workspace),
    select: async (message, options, selected) => plainLines(workspace) ? selectInLines(message, options) : (await inquirer.prompt<{ choice: FrontDoorChoice }>([{ type: "select", name: "choice", message,
      choices: options.map((option) => ({ name: option.name, value: option.value })), default: selected }])).choice,
    confirm: async (message) => (await inquirer.prompt<{ yes: boolean }>([{ type: "confirm", name: "yes", message, default: true }])).yes,
    runAmc: (args, chat, extraEnv) => {
      const code = attached(process.execPath, [...quietly(), entry, ...args], workspace, { ...(chat === true ? process.env : operatorEnv), ...extraEnv });
      // A child can change the vault passphrase (the coding setup does): one that no longer opens the vault is not passed on.
      const held = process.env.AMC_VAULT_PASSPHRASE;
      if (held && vaultExists(workspace) && !vaultOpensWith(workspace, held)) delete process.env.AMC_VAULT_PASSPHRASE;
      return code;
    },
    portsIfDefaultBusy: async () => {
      if ((operatorEnv.AMC_GATEWAY_PORT ?? "").length > 0) return null;
      const gateway = await defaultPortOrFree("127.0.0.1", DEFAULT_GATEWAY_PORT);
      return gateway === DEFAULT_GATEWAY_PORT ? null : { AMC_GATEWAY_PORT: String(gateway), AMC_PROXY_PORT: String(await defaultPortOrFree("127.0.0.1", DEFAULT_PROXY_PORT)) };
    },
    // The vendor's agent keeps its own credentials but never AMC's: its hooks reach AMC through the Bridge lease file.
    runTool: (binary) => attached(binary, [], workspace, stripAmcSecrets(operatorEnv)),
    openUrl: params.openUrl,
    studioOrigin: () => studioOrigin(workspace),
    saveChoice: (choice) => saveLastChoice(workspace, choice),
    showScore: params.showScore
  };
}
