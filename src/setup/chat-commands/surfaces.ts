/** `/score` … `/a4`: the card of one AMC product in the chat, and `/amc` for all nine. The same cards stand on the page (src/surfaces/card.ts). */
import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { listVerifiedUsers, usersConfigPath } from "../../auth/authApi.js";
import { firstPerson } from "../../auth/firstPerson.js";
import { asAmcCalls } from "../../cli/otherNames.js";
import { runningStudioBridgeBase } from "../../studio/studioBridge.js";
import { SURFACE_WORDS, SURFACES, surfaceText, type Surface, type SurfaceCard, type SurfaceStep } from "../../surfaces/card.js";
import { surfaceCard, surfaceCards } from "../../surfaces/surfaceCards.js";
import { openExternalUrl } from "../../utils/openExternalUrl.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { passportPolicyPath } from "../../passport/passportStore.js";
import { pathExists } from "../../utils/fs.js";
import { when } from "../nativeInteractiveNavigation.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const FIRST_QUESTION = "What does this mean for me, and what should I do first?";

/** The card for the screen, without its steps. The first line is the heading. */
export function cardLines({ surface, says, facts, at }: SurfaceCard): string[] {
  const { name, asks } = SURFACE_WORDS[surface], wide = Math.max(0, ...facts.map(({ label }) => label.length));
  return [`${name} · ${asks}`, says, ...facts.map(({ label, value }) => `  ${label.padEnd(wide)}  ${value}`),
    ...(at === null ? [] : [`Measured ${when(at, Date.now())}.`])].map(line => escapeTerminalControls(line));
}

/** The words for the AI. It gets numbers and the names of agents, as whenever an AI looks at AMC. */
async function forTheAi({ workspace }: ChatCommandView, { surface, agentId }: SurfaceCard, asked: string): Promise<string> {
  // The question stands first, because the first words name the chat. A line that begins with / would be a command.
  return `${asked.startsWith("/") ? `My question: ${asked}` : asked}\n\n${surfaceText(await surfaceCard(surface, { workspace, agentId, sees: "counts" }))}`;
}

/** The page asks who is there. A link that signs in comes only from `amc up` in a terminal, for somebody alone in this folder. */
async function openPage({ workspace, say, log, question, amc }: ChatCommandView, page: string): Promise<void> {
  const users = pathExists(usersConfigPath(workspace)) ? listVerifiedUsers(workspace).users : [];
  if (users.length === 0 || firstPerson(users) !== undefined) { say("The page has to know you first. Type this in another terminal window. It opens AMC there and gives you a link that signs you in:"); log("  amc up"); return; }
  if (runningStudioBridgeBase(workspace) === null) {
    if ((await question("The page needs AMC to run on this computer. Start it now? Type y (Enter leaves): "))?.trim().toLowerCase() !== "y") { say("Nothing was started."); return; }
    await amc(["up", "--no-baseline"]);
  }
  const origin = runningStudioBridgeBase(workspace); // an address of this computer, or null
  if (origin === null) { say("AMC did not start. Type this in another terminal window. It says why:"); log("  amc up"); return; }
  const url = new URL(page, `${origin}/console/`).href;
  say(openExternalUrl(url) ? "The page opens in your browser. If nothing opens, use this address:" : "Open this address in your browser:");
  log(`  ${escapeTerminalControls(url)}`);
}

/** Runs what stands behind `amc` for this step and shows what it says. True when it ended well. */
async function runStep({ amc, say }: ChatCommandView, command: string, quiet: boolean): Promise<boolean> {
  const { code, stdout, cancelRequested } = await amc(asAmcCalls(command.trim().split(/\s+/))), lines = escapeTerminalControls(stripVTControlCharacters(stdout)).trim().split("\n");
  if (cancelRequested) { say("Stopped."); return false; }
  if (!quiet || code !== 0) {
    lines.slice(0, 40).forEach(line => { say(line); });
    if (lines.length > 40) say(`${lines.length - 40} more lines. All of it: amc ${escapeTerminalControls(command)}`);
  }
  if (code !== 0) say(`AMC could not do this here. The same in another window: amc ${escapeTerminalControls(command)}`);
  return code === 0;
}

/** A step with a word such as <name> in it needs something that only the person knows. These commands ask the person themselves, which only their own window can do. */
const runsHere = (command: string): boolean => !/[<>"'[\]]|^(?:vault unlock|agent add|approvals|leaves|init|passport verify)\b/.test(command);

async function show(chat: ChatCommandView, surface: Surface): Promise<string | void> {
  const { workspace, agentId, say, log, pick, provider, model } = chat;
  for (;;) {
    const card = await surfaceCard(surface, { workspace, agentId, sees: "all", ...(model === null || provider === "stub" ? {} : { chatAi: { provider, model } }), helpers: !chat.switches().includes("--no-delegate") });
    cardLines(card).forEach((line, at) => { if (line.startsWith("  ")) log(line); else say(at === 0 ? chalk.bold(line) : line); });
    type Choice = SurfaceStep | "ask" | null;
    // The page stands here only while AMC runs, so that the choice does something.
    const page = runningStudioBridgeBase(workspace) !== null && card.steps.every(step => step.command !== undefined) ? [{ name: "Open the page", value: { label: "Open the page", page: card.page } }] : [];
    const taken = await pick<Choice>("What next?", [...card.steps.map(step => ({ name: step.label, value: step })), ...page, { name: "Ask the AI about this", value: "ask" as const }, { name: "Nothing", value: null }]);
    if (taken === null) return;
    if (taken === "ask") {
      const asked = await chat.question(`Your question (Enter asks: ${FIRST_QUESTION}): `);
      return asked === null ? undefined : forTheAi(chat, card, asked.trim() || FIRST_QUESTION);
    }
    // An agent is made on the page, so A4 goes there. Everything else that has a command runs here.
    const command = surface === "a4" && taken.page !== undefined ? undefined : taken.command;
    if (command === "chat") { say("You are in a chat already. Type what the AI should do."); return; }
    if (command !== undefined && runsHere(command)) {
      // A folder where the page never ran has no rules for passports yet. The page writes the usual ones too.
      if (taken.run === "passport" && !pathExists(passportPolicyPath(workspace)) && !await runStep(chat, "passport init", true)) return;
      if (taken.run === "shield") say("AMC tries its tricks on this agent now. It can take some minutes. Esc stops it.");
      if (!await runStep(chat, command, taken.run !== undefined) || taken.run === undefined) return;
      if (taken.run === "passport") say("The passport is a file in this folder. Its name ends in .amcpass. Give it on together with the two files beside it that begin with the same name.");
      continue; // the same card with its new facts
    }
    if (command !== undefined) { say("Type this in another terminal window:"); log(`  amc ${escapeTerminalControls(command)}`); return; }
    if (taken.page !== undefined) await openPage(chat, taken.page);
    return;
  }
}

const one = (surface: Surface): ChatCommand => ({
  name: surface,
  group: "amc",
  description: SURFACE_WORDS[surface].short,
  // `/score why so low?` asks the AI at once.
  run: async (words, chat) => words === "" ? show(chat, surface) : forTheAi(chat, await surfaceCard(surface, { workspace: chat.workspace, agentId: chat.agentId, sees: "counts" }), words)
});

const all: ChatCommand = {
  name: "amc",
  group: "amc",
  description: "All nine at a glance",
  async run(_words, chat) {
    const cards = await surfaceCards({ workspace: chat.workspace, agentId: chat.agentId, sees: "all" });
    const taken = await chat.pick<Surface | null>("Look at which one?", [...cards.map(({ surface, brief }) => ({ name: `/${surface} · ${SURFACE_WORDS[surface].short} · ${brief}`, value: surface })), { name: "Nothing", value: null }]);
    return taken === null ? undefined : show(chat, taken);
  }
};

export const surfaces: readonly ChatCommand[] = [all, ...SURFACES.map(one)];
