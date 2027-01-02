/** `amc look`: the cards of AMC's eight products and of A4 in the shell. `amc shield` alone is `amc look shield` (src/cli/otherNames.ts). */
import chalk from "chalk";
import type { Command } from "commander";
import { resolveAgentId } from "./fleet/paths.js";
import { cardLines } from "./setup/chat-commands/surfaces.js";
import { runningStudioBridgeBase } from "./studio/studioBridge.js";
import { isSurface, SURFACE_WORDS, SURFACES, type SurfaceCard } from "./surfaces/card.js";
import { surfaceCard, surfaceCards, type SurfaceQuestion } from "./surfaces/surfaceCards.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { wrapLine } from "./utils/terminalMarkdown.js";
import { interactiveOperator } from "./vault/operatorContext.js";

const say = (line: string): void => { for (const part of wrapLine(escapeTerminalControls(line), process.stdout.columns ?? null)) console.log(part); };

function sayCard(card: SurfaceCard, workspace: string): void {
  const [title, ...lines] = cardLines(card), origin = runningStudioBridgeBase(workspace);
  console.log(chalk.bold(title!));
  for (const line of lines) if (line.startsWith("  ")) console.log(line); else say(line);
  const steps = card.steps.flatMap(({ label, command, page }) => command !== undefined ? [`  ${label}: amc ${command}`] : page !== undefined && origin !== null ? [`  ${label}: ${new URL(page, `${origin}/console/`).href}`] : []);
  if (steps.length > 0) { console.log("Next:"); steps.forEach(line => { console.log(escapeTerminalControls(line)); }); }
  console.log(chalk.dim(`amc ${card.surface} --help shows every command.`));
}

export function registerSurfaceCommands(program: Command): void {
  program.command("look [name]")
    .description("See what AMC knows about your agent: score, shield, enforce, vault, watch, comply, fleet, passport or a4.")
    .option("--agent <id>", "Choose which agent to look at.")
    .option("--json", "Output as JSON")
    .action(async (name: string | undefined, _options: unknown, command: Command) => {
      const { agent } = command.optsWithGlobals<{ agent?: string }>(), workspace = process.cwd();
      const json = command.opts<{ json?: boolean }>().json || command.parent?.opts<{ json?: boolean }>().json;
      if (name !== undefined && !isSurface(name)) throw new Error(`AMC has no card with this name. Choose one: ${SURFACES.join(", ")}.`);
      const question: SurfaceQuestion = { workspace, agentId: resolveAgentId(workspace, agent), sees: interactiveOperator({ workspace }).ok ? "all" : "counts" };
      const cards = name === undefined ? await surfaceCards(question) : [await surfaceCard(name, question)];
      if (json) { console.log(JSON.stringify(name === undefined ? cards : cards[0], null, 2)); return; }
      if (name !== undefined) { sayCard(cards[0]!, workspace); return; }
      for (const { surface, brief } of cards) console.log(escapeTerminalControls(`${surface.padEnd(9)} ${SURFACE_WORDS[surface].short.padEnd(20)} ${brief}`));
      say("More about one: amc look score");
    });
}
