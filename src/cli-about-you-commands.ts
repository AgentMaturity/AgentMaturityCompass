import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Option, type Command } from "commander";
import { changeAlways } from "./you/alwaysText.js";
import { changeChoices } from "./you/aboutYouChoices.js";
import { aiCompanies, aiName, mainAi, type AiCompany } from "./you/aboutYouCompanies.js";
import { addLines, changeLine, forgetLine, keptText } from "./you/aboutYouLines.js";
import { assertAboutYouAllowed, terminalPerson } from "./you/aboutYouPerson.js";
import { workLine } from "./you/aboutYouSignals.js";
import { ABOUT_YOU_KINDS, aboutYouEverywhere, changeAboutYou, DAMAGED, removeAboutYou, whyDamaged, type AboutYou, type AboutYouKind, type AboutYouLine, type WorkKind } from "./you/aboutYouStore.js";
import { aboutYouView, type LineView } from "./you/aboutYouView.js";
import { changeWay } from "./you/ownWay.js";
import { KNOWN_ALREADY, rememberedSentence, rememberWords } from "./you/remember.js";
import { THIS_COMPUTER } from "./you/personalFile.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/**
 * `amc me`: what AMC keeps about the person at this terminal (docs/ABOUT_YOU.md), with the file and the rules of
 * /api/v1/about-you.
 */
const OLD_CHATS = "Old chats keep the words they were given.";
const EVERYTHING = "To delete everything: amc me forget --all";

/** The person whose lines this terminal shows and changes. */
function whose(workspace: string): string {
  const person = terminalPerson(workspace);
  if (person === null) throw new Error("AMC cannot check the accounts of this folder, so it does not know which lines are yours. Look at them with: amc user verify");
  return person;
}

function lineAt({ lines }: AboutYou, number: string): AboutYouLine {
  const line = lines.find(one => String(one.number) === number);
  if (line === undefined) throw new Error(`There is no line ${number}. Type amc me to see your lines and their numbers.`);
  return line;
}

function cameFrom({ because, from, assistant, at }: LineView): string {
  const did = { you: "You wrote it", asked: "You said yes to it", brought: `You brought it from ${assistant ?? "another assistant"}` }[from];
  return because ?? `${did} on ${new Date(at).toLocaleDateString("en-GB", { dateStyle: "long" })}.`;
}

function show(workspace: string, person: string): string {
  const view = aboutYouView(workspace, person), { lines, on, reason, damaged } = view;
  const without = view.companies.filter(company => !company.gets).map(company => company.name);
  const problem = damaged ? whyDamaged(person) : null;
  const chosen = Object.entries(view.work).map(([kind, { provider }]) => workLine(kind as WorkKind, provider)).filter(text => !lines.some(line => line.text === text));
  return [
    person === THIS_COMPUTER ? "About you, for you at this computer: here, on the page About you, and in every folder where you have no account. An account has its own lines."
      : aboutYouEverywhere(person) ? "About you. It counts in every folder on this computer, here and on the page." : "About you, for your account in this folder.",
    ...lines.flatMap(line => [`${line.number}. ${line.text}${line.on ? "" : " (off)"}`, `   ${cameFrom(line)}`]),
    ...(view.always === null ? [] : [`Your text for every AI${view.always.on ? "" : " (off)"}:`, ...view.always.text.split("\n").map(line => `  ${line}`)]),
    ...(view.way === null ? [] : [`Your own way of answering, for chats that chose it: ${view.way.name}`, ...view.way.text.split("\n").map(line => `  ${line}`)]),
    ...(lines.length === 0 && view.always === null && !damaged ? ['AMC keeps no lines about you yet. Add one: amc me add "Short answers first."'] : []),
    ...new Set([reason, problem, problem === DAMAGED ? EVERYTHING : null].filter(text => text !== null)),
    ...(on ? [] : [`You paused your lines, so AMC adds them to no message. To end the pause: amc me on. ${OLD_CHATS}`]),
    ...(view.goesAlong === null ? [] : ["In your own chats, the AI gets what is on here."]),
    ...(lines.some(line => line.kind === "tools") ? ["AMC keeps the lines about your tools for itself. No AI gets them."] : []),
    ...(without.length === 0 ? [] : [`These get no lines: ${without.join(", ")}.`]),
    ...(view.order.length === 0 ? [] : [`Your AIs, first one first: ${view.order.map(ai => `${ai.called ?? aiName(ai.provider)} (${ai.model})`).join(", ")}.`]),
    ...chosen.map(text => `Your choice: ${text}`),
    ...(view.notice ? [] : ["AMC does not count which buttons you press."]),
    ...view.noticed.map(({ because }) => `Noticed, not used yet: ${because}`)
  ].join("\n");
}

/** A company by its name, or by an AI of it: "claude" is Anthropic. */
function companyOf(typed: string, { hiddenFrom }: AboutYou): AiCompany {
  const companies = aiCompanies(hiddenFrom).filter(({ ais }) => !ais.includes("stub")), said = typed.trim().toLowerCase();
  const found = companies.find(({ name, ais }) => [name, ...ais, ...ais.map(aiName)].some(one => one.toLowerCase() === said));
  if (found === undefined) throw new Error(`AMC does not know a company with the name ${typed}. It knows: ${companies.map(({ name }) => name).join(", ")}.`);
  return found;
}

/** Yes only from a person who types it here. */
async function agrees(question: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("AMC asks you before a company gets your lines again. Type this in your own terminal.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(?:es)?$/i.test((await prompt.question(`${question} (y/n) `)).trim()); } finally { prompt.close(); }
}

async function switchCompany(workspace: string, person: string, typed: string, on: boolean): Promise<string> {
  // A change that gives back what it got writes nothing. It refuses an AI process and a file that cannot be read before AMC asks anything.
  const before = changeAboutYou(person, value => value, { workspace }), { name, ais } = companyOf(typed, before);
  const hidden = ({ hiddenFrom }: AboutYou): boolean => hiddenFrom.some(ai => ais.includes(ai) || ais.includes(mainAi(ai)));
  if (hidden(before) !== on) return on ? `${name} is not switched off.` : `${name} is switched off already.`;
  if (on && !await agrees(`Then ${name} gets your lines again. Continue?`)) return "Nothing changed.";
  changeAboutYou(person, value => {
    const rest = value.hiddenFrom.filter(ai => !ais.includes(ai));
    return changeChoices(value, { hiddenFrom: { was: value.hiddenFrom, is: on ? rest : [...rest, ...ais] } });
  }, { workspace });
  return on ? `${name} gets your lines again, from your next message on.`
    : `${name} gets no lines from now on. A chat that already gave it your lines sends nothing more, so start a new chat. While a company is off, OpenRouter and addresses that AMC cannot identify get no lines either.`;
}

export function registerAboutYouCommands(program: Command): void {
  /** Runs one command for the person here and prints its answer, or what went wrong. */
  const answer = async (work: (workspace: string, person: string) => string | Promise<string>): Promise<void> => {
    const workspace = process.cwd();
    try { console.log(escapeTerminalControls(await work(workspace, whose(workspace)))); } catch (error) {
      console.error(escapeTerminalControls(toErrorMessage(error)));
      process.exitCode = 1;
    }
  };
  /** One line of the list the person sees. The answer names the words that the number stands for. */
  const oneLine = (number: string, change: (value: AboutYou, id: string) => AboutYou, said: (text: string) => string): Promise<void> => answer((workspace, person) => {
    let text = "";
    changeAboutYou(person, value => { const line = lineAt(value, number); text = line.text; return change(value, line.id); }, { workspace });
    return said(text);
  });

  const me = program.command("me").description("Show what AMC keeps about you and gives to the AIs in your chats").option("--json", "JSON output")
    .action(({ json }: { json?: boolean }) => answer((workspace, person) => json ? JSON.stringify(aboutYouView(workspace, person), null, 2) : show(workspace, person)));
  me.command("add <sentence...>").description("Keep one sentence about you, for every AI you chat with")
    .addOption(new Option("--kind <kind>", "what the sentence is about").choices(ABOUT_YOU_KINDS).default("answers"))
    .addOption(new Option("--from-chat", "as /remember in a chat keeps it").hideHelp())
    .action((words: string[], { kind, fromChat }: { kind: AboutYouKind; fromChat?: boolean }) => answer((workspace, person) => {
      assertAboutYouAllowed(workspace);
      const typed = words.join(" ");
      let known = false;
      const keep = (change: (value: AboutYou) => AboutYou): AboutYou => changeAboutYou(person, value => { const next = change(value); known = next === value; return next; }, { workspace });
      if (fromChat) { const now = keep(value => rememberWords(value, typed)); return known ? KNOWN_ALREADY : rememberedSentence(now, typed); }
      const text = keptText(typed), { lines } = keep(value => addLines(value, [{ kind, text }], "you"));
      return `${known ? `${KNOWN_ALREADY} It is line` : "Kept as line"} ${lines.find(line => line.text === text)!.number}: ${text}`;
    }));
  me.command("always [text]").description("Write one text that every AI you chat with gets, or switch it on or off")
    .option("--file <path>", "take the text from this file").option("--off", "switch the text off and keep it").option("--on", "switch it on again")
    .action((words: string | undefined, { file, off, on }: { file?: string; off?: boolean; on?: boolean }) => answer((workspace, person) => {
      if ([words, file, off, on].filter(one => one !== undefined).length !== 1) throw new Error('Say one thing: amc me always "Use metric units.", --file notes.md, --off or --on. An empty text "" takes it away.');
      const text = file === undefined ? words : readFileSync(file, "utf8");
      if (file !== undefined && !text!.trim()) throw new Error("This file has no words, so your text stays as it is.");
      if (text?.trim() || on) assertAboutYouAllowed(workspace);
      const { always } = changeAboutYou(person, value => changeAlways(value, text === undefined ? { on: on === true } : { text }), { workspace });
      if (always === undefined) return `Your text is gone. ${OLD_CHATS}`;
      return always.on ? `Kept, ${always.text.length.toLocaleString("en-US")} characters. Every AI you chat with gets it from your next message on.` : "Off. No message brings it now. To switch it on again: amc me always --on";
    }));
  me.command("way [name] [text]").description("Write your own way of answering, which you can choose in a chat with /style own")
    .option("--file <path>", "take the words from this file").option("--delete", "take your way of answering away")
    .action((name: string | undefined, words: string | undefined, { file, delete: gone }: { file?: string; delete?: boolean }) => answer((workspace, person) => {
      const text = gone ? "" : file === undefined ? words : readFileSync(file, "utf8");
      if (text === undefined || gone === (name !== undefined) || words !== undefined && file !== undefined) throw new Error('Say a name and the words: amc me way "Dry" "Facts only. No small talk." To take the words from a file: amc me way "Dry" --file way.md. To take it away: amc me way --delete');
      if (!gone && !text.trim()) throw new Error("There are no words, so nothing changed.");
      if (!gone) assertAboutYouAllowed(workspace);
      const { way } = changeAboutYou(person, value => changeWay(value, { name: name ?? "", text }), { workspace });
      return way === undefined ? `Your way of answering is gone. A chat that chose it goes on in the normal way. ${OLD_CHATS}`
        : `Kept: ${way.name}. Choose it in a chat with /style own, or for all new chats: amc settings set chat.style own`;
    }));
  const pause = (on: boolean, said: string): Promise<void> => answer((workspace, person) => { changeAboutYou(person, value => changeChoices(value, { on }), { workspace }); return said; });
  me.command("pause").description("Pause everything: no AI gets your lines or your text until you end the pause")
    .action(() => pause(false, `Paused. Your next message brings no lines, and AMC counts no buttons. ${OLD_CHATS} To end the pause: amc me on`));
  me.command("on").description("End the pause").action(() => pause(true, "The pause is over. Your next message brings your lines again."));
  me.command("company <name> <off|on>").description("Switch an AI company off, so that none of its AIs gets your lines, or on again")
    .action((name: string, to: string) => answer((workspace, person) => {
      if (to !== "off" && to !== "on") throw new Error(`Say off or on: amc me company ${name} off`);
      return switchCompany(workspace, person, name, to === "on");
    }));
  me.command("off <number>").description("Switch one line off. amc me shows the numbers")
    .action((number: string) => oneLine(number, (value, id) => changeLine(value, id, { on: false }), text => `Off: ${text}\nTo switch it on again, add the same sentence again.`));
  me.command("forget [number]").description("Delete one line, or everything").option("--all", "delete everything AMC keeps about you here. Companies you switched off stay switched off")
    .action((number: string | undefined, { all }: { all?: boolean }) => {
      if (number !== undefined && !all) return oneLine(number, forgetLine, text => `Deleted: ${text}\n${OLD_CHATS}`);
      return answer((workspace, person) => {
        if (number !== undefined || !all) throw new Error(`Say which line to delete: amc me forget 1. ${EVERYTHING}`);
        const { hiddenFrom } = removeAboutYou(person, { workspace });
        return `AMC deleted everything it kept about you here.${hiddenFrom.length === 0 ? "" : " The AI companies you switched off stay switched off."} ${OLD_CHATS}`;
      });
    });
}
