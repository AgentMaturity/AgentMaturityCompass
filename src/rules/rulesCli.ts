/** The rules in a terminal: the same view, the same question "Would this run?" and the same signed change as the page What an AI may do. */
import { asSeen, RulesConflict, switchRules, type RulesPreview, type RulesSigned } from "../governor/workingRules.js";
import { rulesInForce } from "../governor/yesOutcomes.js";
import { namedOwnerRefusal } from "./ownYes.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { commandRulesView, editCommandRule, type CommandList } from "./commandRules.js";
import { LOOKS } from "./keptNames.js";
import { changeList, type ListChangeInput, type ListEdit, type ListSigned } from "./listChange.js";
import { listNotTrusted, ListRefusal } from "./listRefusal.js";
import { rulesView } from "./listView.js";
import { editMyChecks } from "./myChecks.js";
import { changeTried, tryCall } from "./tryCall.js";
import { EARLIER_FOLDER, REVIEW_IN_CHAT, toolsOff } from "./workingNotice.js";

const ANSWERS = { yes: "Yes.", asks: "It asks first.", never: "Never." } as const;
const line = (title: string, entries: readonly string[]): string[] => entries.length === 0 ? [] : [`${title}: ${entries.join(", ")}`];

/** The six rows of the page and the words of the rules under them. */
export function showLines(workspace: string, chatView?: ReturnType<typeof rulesView>): string[] {
  const { earlier, rows, problem, commands, closed, folders, sites, reach, checks } = chatView ?? rulesView(workspace), rules = commands?.rules, wide = Math.max(0, ...rows.map(({ title }) => title.length)) + 2;
  const off = earlier ? null : toolsOff(rulesInForce(workspace), chatView ? "/rules update" : "amc rules update");
  const review = earlier ? [`${EARLIER_FOLDER} ${chatView ? REVIEW_IN_CHAT : "amc rules update shows what would change."}`, earlier, ""] : off === null ? [] : [off, ""];
  return [...review, "What an AI may do in this folder", "", ...rows.map(({ title, sentence }) => `${title.padEnd(wide)}${sentence}`), ...(rows.length > 0 ? [""] : []),
    ...(rules ? [...line("Never", rules.never.map(({ words }) => words)), ...line("Written by hand, never", rules.byHand), ...line("Always asks", rules.always),
      ...line(rules.asks === null ? "Runs without a question" : "Would run without a question, and asks for now", rules.skip), ...(rules.asks === null ? [] : [rules.asks]),
      ...line("Only what begins with this may run", rules.starts), ...line("Only exactly this may run", rules.exact), ...rules.notes] : []),
    ...line("Checks after a change", (checks?.checks ?? []).map(({ title }) => title)),
    ...line("Files closed by an owner", closed?.own ?? []), ...line("More folders to read", (folders?.open ?? []).map(({ path, agent }) => `${path} (agent ${agent})`)), ...line("Agents may open pages on", sites?.pages ?? []), ...line("Agents may search with", sites?.search ?? []),
    ...line("Commands may reach", [...(reach?.sets ?? []).filter(({ on }) => on).map(({ title }) => title), ...(reach?.own ?? [])]),
    ...(problem === null ? [] : [problem])];
}

/** The text goes into no answer, because it may hold a key. */
export function tryLines(workspace: string, text: string, agentId?: string): string[] {
  const { rows } = tryCall(workspace, { text, agentId });
  return [...rows.map(({ what, is, sentence }) => `${rows.length > 1 ? `${what}: ` : ""}${ANSWERS[is]} ${sentence.replace(/^It asks first\.\s*/, "")}`), "AMC started nothing. It only looked at the rules."];
}

/** What a word of `amc rules` does with a command. `remove` takes the command off every list that holds it, or off the checks when no list does. */
export const RULE_WORDS = { never: "never", only: "starts", ask: "always", allow: "skip" } as const satisfies Readonly<Record<string, CommandList>>;
export type RuleChange = { readonly list: CommandList; readonly text: string } | { readonly remove: string };

function removal(workspace: string, text: string): ListEdit {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace), command = text.trim().replace(/\s+/g, " ");
  if (config === null) throw new ListRefusal("RULES_NOT_TRUSTED", listNotTrusted(workspace));
  const { never, byHand, always, skip, starts, exact } = commandRulesView(workspace, config);
  const held: { readonly list: CommandList; readonly text: string }[] = [...never.filter(({ words }) => words === command).map(({ entry }) => ({ list: "never" as const, text: entry })),
    ...byHand.filter((entry) => entry === text.trim()).map((entry) => ({ list: "never" as const, text: entry })),
    ...(Object.entries({ always, skip, starts, exact }) as [CommandList, readonly string[]][]).flatMap(([list, entries]) => entries.includes(command) ? [{ list, text: command }] : [])];
  const check = held.length > 0 ? undefined : config.tools.afterEdits?.checks.find((one) => one.command === command || one.title === text.trim());
  if (check !== undefined) return editMyChecks(workspace, { remove: check.id });
  if (held.length === 0) throw new ListRefusal("NOTHING_TO_CHANGE", "No rule and no check holds exactly this command. Look at the rules first: amc rules show.");
  return (document, now) => held.reduce((list, rule) => editCommandRule(workspace, { ...rule, on: false })(document, list) as ToolsConfig, now);
}

/** The change as `changeList` takes it. */
export function changeFor(workspace: string, change: RuleChange): Pick<ListChangeInput, "edit" | "tried"> {
  if ("remove" in change) return { edit: removal(workspace, change.remove) };
  const text = change.text.trim();
  const edit = editCommandRule(workspace, { ...change, on: true });
  return text === LOOKS ? { edit } : { edit, tried: (before, after) => changeTried(workspace, "command", text, before, after) }; // the first stands for many commands
}

/** Asks one yes or no. No answer is a no. */
export type AskPerson = (question: string) => Promise<boolean>;
export const NOT_SIGNED = "Nothing changed.";
/** Why nobody can sign from this shell, or null. */
export function personRefusal(workspace: string): string | null {
  const person = interactiveOperator({ workspace });
  return person.ok ? null : `Signing a rule needs you at your own terminal, and ${operatorRefusalText(person)}. ${NOT_SIGNED}`;
}

/** Above the points of a change that a person has not signed yet, because "Switched on" alone sounds as if it had happened. */
export const WHEN_SIGNED = "This happens when you sign:";

/** Shows what changes and asks for each point that is less strict. The last question is the signature. Null: the person said no. `open`: opens the keys for it, once there is something to sign. */
export async function signChange(workspace: string, change: Pick<ListChangeInput, "edit" | "tried" | "from">, say: (line: string) => void, ask: AskPerson, open?: () => Promise<void>): Promise<ListSigned | null> {
  const input: ListChangeInput = { ...change, workspace, ownerId: THIS_COMPUTER, checkOwner: () => { const refusal = personRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); } };
  const seen = await changeList(input);
  for (const text of [WHEN_SIGNED, ...seen.words, ...seen.also]) say(text);
  const checkOwner = (): void => {
    input.checkOwner();
    if (seen.weaker.length === 0) return;
    const refusal = namedOwnerRefusal(workspace);
    if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", `${refusal} An owner does that on the page What an AI may do. ${NOT_SIGNED}`);
  };
  checkOwner();
  await open?.();
  const points = seen.weaker.map((point) => `Less strict: ${point} `);
  for (const point of points.slice(0, -1)) if (!await ask(`${point}Allow this?`)) return null;
  if (!await ask(`${points.at(-1) ?? ""}Sign this change?`)) return null;
  return await changeList({ ...input, checkOwner, approve: seen.digest, confirmed: seen.weaker }) as ListSigned;
}

/** The line for a shell that makes this rule, with the words in quotes. */
export const shellLine = (word: string, text: string): string => `amc rules ${word} '${text.replaceAll("'", "'\\''")}'`;

/** A script may return the exact digest instead of answering a prompt. All the other checks still apply, also while publishing. Where only an owner on the page may sign, `code` says that this was the review alone. */
export async function updateRules(workspace: string, options: {
  readonly back?: boolean; readonly yes?: string; readonly ask?: AskPerson; readonly say: (line: string) => void;
  readonly open: () => void | Promise<void>; readonly inChat?: true;
}): Promise<{ readonly message: string; readonly change?: RulesPreview | RulesSigned; readonly code?: "NOT_POSSIBLE" }> {
  const { back, yes, ask, say, open } = options;
  const checkPerson = (): void => {
    const person = interactiveOperator({ workspace });
    if (!person.ok && (person.reason !== "no-tty" || ask !== undefined)) {
      throw new ListRefusal("NOT_POSSIBLE", `AMC needs an owner here, and ${operatorRefusalText(person)}. ${NOT_SIGNED}`);
    }
  };
  const notHere = (): string | null => {
    const refusal = namedOwnerRefusal(workspace);
    if (refusal === null) return null;
    return back ? "The terminal cannot bring back the earlier rules of this folder, and no page has a button for it. docs/GOVERNOR.md shows an owner the request."
      : `${refusal} An owner can choose Review working rules on the agent's rules page.`;
  };
  const checkOwner = (): void => {
    checkPerson();
    const refusal = notHere();
    if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  };
  const input = { workspace, ownerId: THIS_COMPUTER, set: back ? "previous" as const : "working" as const };
  let approve = yes;
  if (approve === undefined) {
    let seen: RulesPreview | RulesSigned;
    try { seen = await switchRules({ ...input, checkOwner: checkPerson }); }
    catch (error) {
      if (error instanceof RulesConflict && error.code === "NOTHING_TO_CHANGE") return { message: "This folder already has the working rules." };
      throw error;
    }
    const refusal = notHere(), lines = [refusal === null ? WHEN_SIGNED : "This happens when an owner signs:", ...seen.words];
    const review = { change: seen, ...(refusal !== null && { code: "NOT_POSSIBLE" as const }) };
    if (ask === undefined) {
      const command = `amc rules update${back ? " --back" : ""}`;
      const next = refusal === null ? [`In a terminal, run ${command}`, `To sign exactly this change, run ${command} --yes ${seen.digest}`] : [refusal];
      return { ...review, message: [...lines, NOT_SIGNED, ...next].join("\n") };
    }
    for (const line of lines) say(line);
    if (refusal !== null) { say(NOT_SIGNED); return { ...review, message: refusal }; }
    if (!await ask("Sign this change?")) return { message: NOT_SIGNED };
    approve = seen.digest;
  }
  checkOwner();
  asSeen(workspace, input.set, approve); // opening can update the records of an earlier folder, so only for a digest that still fits
  await open();
  const change = await switchRules({ ...input, checkOwner, approve });
  const again = "If AMC asks you to trust the folder again, check amc trust workspace --status first. Review all changes before running amc trust workspace.";
  return { change, message: `AMC signed the ${back ? "earlier" : "working"} rules. They count from now on.${options.inChat ? " Type /exit." : ""} Start a new chat with amc chat. ${again}` };
}
