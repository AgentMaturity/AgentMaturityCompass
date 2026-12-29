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
import { escapeTerminalControls, oneLineText } from "../../utils/terminalEscape.js";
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
  if (users.length === 0 || firstPerson(users) !== undefined) {
    say("To sign in, type this in another terminal window and follow the link.");
    log("  amc up");
    if (page === "./a4?new=1") say("On the page, choose Agents, then New agent.");
    if (page.startsWith("./agent-rules?")) say("Open this agent on the page to give it rules of its own.");
    return;
  }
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
    // The last lines of `leaves` say what actually went out, and what AMC cannot see.
    const shown = command === "leaves" ? lines : lines.slice(0, 40), left = lines.length - shown.length;
    shown.forEach(line => { say(line); });
    if (left > 0) say(`${left} more ${left === 1 ? "line" : "lines"}. All of it: amc ${escapeTerminalControls(command)}`);
  }
  if (code !== 0) say(`AMC could not do this here. The same in another window: amc ${escapeTerminalControls(command)}`);
  return code === 0;
}

/** These commands need a terminal of their own to ask questions. */
const needsTerminal: readonly [string, string][] = [
  ["trust pin-monitor", "Compare the key number with the number saved outside this folder, or ask the owner for it. After your yes, AMC accepts only records signed with this key."],
  ["improve", "Answer a few questions about this agent to get ideas for improving it."],
  ["agent add", "AMC asks for the agent's name, its job and its AI."],
  ["vault unlock", "AMC checks the password of this folder. The key store closes again when the command ends."],
  ["approvals", "Read each step and choose whether the agent may take it."],
  ["init", "Set up this folder first so AMC can sign what it records."],
  ["passport verify", "Replace <file> with the name of the passport you received."]
];

/** The names and last activity from `amc fleet status --inventory`, one agent per line. */
async function allAgents({ workspace, say }: ChatCommandView): Promise<void> {
  const { buildFleetInventory } = await import("../../fleet/inventory.js");
  const { agents, lastSeenKnown } = await buildFleetInventory(workspace, { light: true });
  if (!agents.length) say("No agent is listed yet. Choose Connect an agent in /fleet.");
  for (const { agentName, agentId, lastSeenTs } of agents) {
    const last = !lastSeenKnown ? "last activity unknown" : lastSeenTs === null ? "no work recorded" : `last seen ${when(lastSeenTs, Date.now())}`;
    say(`${oneLineText(agentName ?? agentId)} · ${last}`);
  }
}

function savedPassport({ say, agentId }: ChatCommandView): void {
  say(`AMC already saved ${oneLineText(agentId)}.amcpass in this folder.`);
  say("When sharing it, include the files with .sha256 and .sigstore.json after this name if they are there.");
}

/** The question with no record, from the same checked measurement as the Score page. */
async function missingRecord({ workspace, agentId, say }: ChatCommandView): Promise<void> {
  const { agentAssessmentStatus } = await import("../../studio/agentAssessment.js");
  const coverage = agentAssessmentStatus(workspace, agentId).latest?.coverage;
  if (!coverage) { say("AMC cannot check the questions of this measurement. Type /score and measure again."); return; }
  say(`AMC has a record for ${coverage.matched} of ${coverage.total} questions.`);
  if (typeof coverage.gap?.title === "string") say(`This question needs a record. ${oneLineText(coverage.gap.title)}`);
  say("Answers alone do not count. Ask the agent to do real work with tools, then measure again with /score.");
}

/** Read the same report as the command without saving a file in the folder. */
async function missingRules({ workspace, agentId, say }: ChatCommandView): Promise<void> {
  const { generateComplianceReport } = await import("../../compliance/complianceEngine.js");
  const report = generateComplianceReport({ workspace, agentId, framework: "EU_AI_ACT", window: "30d" });
  if (!report.configTrusted) { say("AMC cannot check the list of rules. Ask an owner to look at it."); return; }
  say("EU AI Act, last 30 days. AMC cannot tell which rules apply to you. This is no legal advice.");
  for (const point of report.categories) {
    if (point.status === "SATISFIED") continue;
    say(`${point.status === "MISSING" ? "Failed" : "Not checked"}: ${oneLineText(point.category)}`);
  }
  say("A point needs records of work that show whether the agent followed that rule.");
}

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
    // An agent is made on the page. A few other steps already have a command in this chat.
    const command = surface === "a4" && taken.page !== undefined ? undefined : taken.command;
    if (command === "chat") { say("You are in a chat already. Type what the AI should do."); return; }
    if (command === "rules show" || command === "rules update") {
      const rules = chat.own.commands.find(one => one.name === "rules")!;
      if (command === "rules show") return rules.run("", chat);
      const { runNativeInteractiveCommand } = await import("../nativeInteractiveCommandAudit.js");
      return runNativeInteractiveCommand({ workspace, command: rules.name, sessionId: chat.sessionId }, () => rules.run("update", chat));
    }
    if (surface === "shield" && command?.endsWith("--ai <company/name>")) { say("Type /model to choose an AI for this chat, then /shield to see which tests it can take."); return; }
    if (surface === "score" && taken.page?.startsWith("./score?")) return missingRecord(chat);
    if (command === "fleet status --inventory") return allAgents(chat);
    if (command === `compliance report --agent ${agentId} --framework EU_AI_ACT`) return missingRules(chat);
    if (taken.page === "./a4?new=1") say("Describe the job on the page. AMC writes a plan with you. Nothing runs before you agree.");
    if (taken.run === "passport-file" && card.facts.some(fact => fact.value === `${agentId}.amcpass`)) return savedPassport(chat);
    if (command !== undefined) {
      const help = needsTerminal.find(([name]) => command === name || command.startsWith(name + " "))?.[1];
      if (help !== undefined || /[<>"'[\]]/.test(command)) {
        say(help ?? "Replace the words in brackets with your choice.");
        say("Type this in another terminal window:"); log(`  amc ${escapeTerminalControls(command)}`); return;
      }
      // A folder where the page never ran has no rules for passports yet. The page writes the usual ones too.
      if (taken.run === "passport" && !pathExists(passportPolicyPath(workspace)) && !await runStep(chat, "passport init", true)) return;
      if (taken.run === "shield") say("AMC tries its tricks on this agent now. It can take some minutes. Esc stops it.");
      if (!await runStep(chat, command, taken.run !== undefined)) return;
      if (command.startsWith("sessions list ")) say("Type /resume to choose an earlier chat. Then /recap shows where the work stands.");
      if (taken.run === undefined) return;
      if (taken.run === "passport") savedPassport(chat);
      continue; // the same card with its new facts
    }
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
