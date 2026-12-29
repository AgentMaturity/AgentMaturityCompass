/**
 * `/goal <what should be true>`: AMC works round by round until the checks of the folder pass (docs/HELPERS.md). It
 * starts `agent-loop run --goal-rounds`, so the rounds, the checks and the record are the ones of that command
 * (src/autonomy). Only a check that passed makes a goal reached. What the AI says about it never does.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { IN_COPY } from "../../cli/copyOption.js";
import { handsOffPathProblem, SAME_FAILURE_REASON, snapshotHandsOff } from "../../autonomy/goalChecks.js";
import type { GoalRoundsResult } from "../../autonomy/goalRounds.js";
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { isContextSnapshot } from "../../prompt/assembly/interpolate.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadScopedSessionEventHistory } from "../../session/sessionEventHistory.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { terminalApproverAllowed } from "../../approvals/approvalQuorum.js";
import { loadApprovalPolicy } from "../../approvals/approvalPolicyEngine.js";
import { commandAsksEachTime } from "../../approvals/standing/grant.js";
import { ownYesWay, signNeed, staysOffHere } from "../../rules/alwaysHere.js";
import { approvalRuleForCall } from "../../rules/callRule.js";
import { signedRuleFor } from "../../rules/commandQuestions.js";
import { goalNeeds, proposedCheck, type GoalNeed } from "../../rules/goalNeeds.js";
import { ListRefusal } from "../../rules/listRefusal.js";
import { runPersonCommand } from "../../sandbox/personCommand.js";
import { workspaceTrustVerdict } from "../../security/workspaceTrust.js";
import { knowsPrice } from "../../settings/chat/limits.js";
import { regulatedWorkspace } from "../../studio/regulatedWorkspace.js";
import { tellsWhenDone } from "../../toolhub/checkSuggestions.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { failedChecks, watchedChange } from "../nativeChatSteps.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { readLine } from "./find.js";

const USUAL_ROUNDS = 5, MOST_ROUNDS = 50;
/** A check that needs longer than this before the first round counts as one that does not pass yet. */
const FIRST_LOOK_MS = 2 * 60_000;
const NOTHING = "Nothing was started.";
const CHECKS_OFF = "This chat was started with --no-verify-on-stop, so no check runs here, and nothing could say when a goal is reached. Start a new chat without it.";
const CHECKS_UNREAD = "AMC cannot use the checks of this folder. Look at them on the page What an AI may do, under Checks after a change.";
/** What a folder may lack for a goal, as the person reads it. */
const PARTS: Readonly<Record<GoalNeed, string>> = { commands: "commands", check: "a check that says when it is reached", helpers: "a helper for each round" };

interface LastGoal {
  readonly sessionId: string;
  readonly text: string;
  /** The files that had to stay as they are, each with its fingerprint at the start. */
  readonly handsOff: Readonly<Record<string, string>>;
  readonly rounds: number;
  /** Whether a step of a round may have changed a file. A record that does not say it counts as yes. */
  readonly changed: boolean;
  /** What AMC wrote after the last check, or null when none ran. */
  readonly decision: { readonly round: number; readonly decision: string; readonly reason: string | null } | null;
  readonly startedAt: number; readonly endedAt: number;
}

/**
 * The newest goal of this agent, from the checked records. In a goal the first round starts before any turn of the
 * record. A helper that an AI sends out always stands inside a turn, so an AI cannot pass off its own words as a goal.
 */
export function lastGoal(workspace: string, agentId: string): LastGoal | null {
  const { events } = loadScopedSessionEventHistory({ workspace }, "continuation").history;
  const metaOf = (row: typeof events[number]) => JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as Record<string, unknown>;
  const turned = new Set<string>(), first = new Map<string, string>();
  for (const row of events) {
    if (row.event_type === "turn/start") turned.add(row.session_id);
    if (row.event_type !== "agent_delegation_started" || turned.has(row.session_id) || first.has(row.session_id)) continue;
    const { childRunAs, childSessionId, governedAs } = metaOf(row);
    if (childRunAs === "goal-round" && governedAs === agentId) first.set(row.session_id, String(childSessionId));
  }
  const newest = [...first].at(-1);
  if (newest === undefined) return null;
  const [sessionId, childId] = newest, own = events.filter(row => row.session_id === sessionId);
  let text = "";
  for (const row of events) {
    if (row.session_id !== childId || row.event_type !== "user/message") continue;
    const read = readEventPayload(workspace, row);
    if (read.status !== "ok") throw new Error("The words of the last goal are not in its record any more. Type the goal again.");
    text = read.bytes.toString("utf8");
    if (!isContextSnapshot(text)) break;
  }
  const checks = own.filter(row => row.event_type === "audit").map(metaOf).filter(({ kind }) => kind === "native-goal-check");
  const kept = checks.find(({ phase }) => phase === "hands-off-snapshot")?.paths, last = checks.filter(({ phase }) => phase === "round-decision").at(-1);
  const roundsOf = new Set(own.filter(row => row.event_type === "agent_delegation_started").map(row => metaOf(row).childSessionId));
  const turns = events.filter(row => roundsOf.has(row.session_id) && row.event_type === "audit").map(metaOf).filter(({ kind }) => kind === "native-turn-verification");
  return { sessionId, text, handsOff: (kept ?? {}) as Record<string, string>, changed: turns.length < roundsOf.size || turns.some(({ changes }) => changes !== 0),
    rounds: own.filter(row => row.event_type === "agent_delegation_started").length,
    decision: last === undefined ? null : { round: Number(last.round), decision: String(last.decision), reason: typeof last.reason === "string" ? last.reason : null },
    startedAt: own[0]!.ts, endedAt: own.at(-1)!.ts };
}

const SAME_FAILURE = "the checks failed in the same way three times";
/** The record keeps the words of the program. A person reads these. */
const plain = (reason: string): string => reason
  .replace(/^the limit max-cost-usd:([\d.]+)(.*) was reached$/, (_, usd: string, unknown: string) => /no known cost/.test(unknown) ? "AMC does not know what one request cost, so it cannot hold your limit in dollars" : `your limit of ${usd} dollars is reached`)
  .replace(/^the limit max-tokens:(\d+)(.*) was reached$/, (_, tokens: string, unknown: string) => /usage/.test(unknown) ? "the AI did not say how many tokens it used, so AMC cannot hold your limit" : `your limit of ${tokens} tokens is reached`)
  .replace("(execution-denied)", "because a rule or a person did not allow it").replace("(day-limit)", "because this workspace reached its limit for today. An owner can change it in House rules").replace(SAME_FAILURE_REASON, SAME_FAILURE)
  .replace(/^child turn did not complete \((.*)\)$/, (_, end: string) => end === "max_steps" ? "the AI reached the number of steps that it may take in one round"
    : `the AI gave no whole answer${end === "error" ? ". Send it a message here to see why" : ""}`)
  .replace(/^hands-off path "(.*)" changed in round (\d+)$/, "$1 changed in round $2, and it had to stay as it was");
interface Check { readonly title: string; readonly command: string }
const OTHERS = "The rules of this folder ask other people before a command, so each check waits for them on Approvals.";
/** Who says yes to the checks, before the first round costs anything. `paper`: with the paper of this goal the own yes is enough. */
function whoSaysYes({ workspace, own }: ChatCommandView, paper: boolean, checks: readonly Check[]): string {
  // For regulated work AMC never advises one person in place of two.
  if (!paper && !terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(workspace), { toolName: "bash", actionClass: "WRITE_HIGH" })))
    return regulatedWorkspace(workspace) ? OTHERS : `${OTHERS} ${ownYesWay(workspace, "bash") ?? "An owner can change that in House rules."}`;
  const asks = checks.map(({ command }) => own.asking.mode === "untrusted" ? "each" : signedRuleFor(workspace, { name: "bash", arguments: { command } }) !== null ? "never"
    : commandAsksEachTime(workspace, { toolName: "bash", arguments: { command } }) === null ? "once" : "each");
  const which = (how: typeof asks[number], all: string): string => asks.every(one => one === how) ? all : checks.filter((_, at) => asks[at] === how).map(({ title }) => title).join(", ");
  const once = which("once", "a check"), each = which("each", "a check"), never = which("never", "them");
  return [once && `AMC asks you before it runs ${once}. With a, that check then runs after every round without a question.`, each && `AMC asks you each time before it runs ${each}.`,
    never && `The rules of this folder let ${never} run without a question.`].filter(Boolean).join(" ");
}
/** A limit in dollars that AMC could not hold: the goal would end after the first request. */
function noPrice({ provider, model, switches }: ChatCommandView): string | null {
  const dollars = switches().map(one => /^max-cost-usd:([\d.]+)$/.exec(one)?.[1]).find(Boolean);
  return dollars === undefined || knowsPrice({ provider, model: model ?? "" }) ? null : `AMC knows no price for this AI, so it cannot keep the limit of ${dollars} dollars. Nothing was started. Choose another AI with /model, or start the chat without that limit.`;
}
/** The checks can pass without any work. Then they say nothing about the goal. */
const UNCHANGED = "The AI changed nothing.";
const rounds = (count: number): string => count === 1 ? "1 round" : `${count} rounds`;

function show({ workspace, say, log }: ChatCommandView, goal: LastGoal): void {
  const { decision, reason } = goal.decision ?? { decision: "none", reason: null };
  const minutes = Math.round((goal.endedAt - goal.startedAt) / 60_000);
  say(escapeTerminalControls(`Last goal: ${goal.text}`));
  say(escapeTerminalControls(`${rounds(goal.rounds)} in ${minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`}. ${
    decision === "complete" ? goal.changed ? "Reached: the checks passed." : `The checks passed. ${UNCHANGED}` : decision === "continue" ? "Not reached: the checks did not pass."
      : `Not reached: ${reason !== null ? plain(reason) : (decision === "cancelled" ? "you stopped it" : decision === "failed" ? SAME_FAILURE : "no check ran to its end")}.`}`));
  if (decision !== "complete") for (const line of failedChecks(workspace, goal.sessionId)) log(line);
  const watched = watchedChange(workspace, goal.sessionId);
  if (watched !== null) say(watched);
  say(`Its record: ${goal.sessionId}. /goal again starts it once more.`);
}

/** Why it ended, for a person. The words of AMC, except for the name of a check or a file. */
const WHY: Partial<Record<GoalRoundsResult["stoppedBy"], string>> = {
  "max-rounds": "all rounds are used", blocked: "three rounds in a row gave the same answer", cancelled: "you stopped it"
};

/** Files that are not as they were at the start of the last goal. Null: the person does not take one of them, so nothing starts. */
async function taken({ workspace, question, say }: ChatCommandView, before: Readonly<Record<string, string>>): Promise<string[] | null> {
  const now = snapshotHandsOff(workspace, Object.keys(before)), flags: string[] = [];
  for (const [file, earlier] of Object.entries(before)) {
    if (now.get(file) === earlier) continue;
    const answer = await question(escapeTerminalControls(now.get(file) === "missing" ? `${file} was there at the start of the last goal, and now it is gone. Go on without it? (no) `
      : `${file} is not the same any more as at the start of the last goal. Take it as it is now? (no) `));
    if (!/^y(?:es)?$/i.test(answer?.trim() ?? "")) {
      if (answer !== null) say(escapeTerminalControls(`Nothing was started. Bring the old ${file} back, for example with Git, and type /goal again.`));
      return null;
    }
    flags.push("--goal-hands-off-taken", `${file}=${earlier}`);
  }
  return flags;
}

/** The limits that hold over all rounds, from the settings of the person or of this chat. */
function limitWords(switches: readonly string[]): string {
  const of = (name: string) => switches.map(one => new RegExp(`^${name}:([\\d.]+)$`).exec(one)?.[1]).find(Boolean), dollars = of("max-cost-usd"), tokens = of("max-tokens");
  const limits = [...(dollars === undefined ? [] : [`${dollars} dollars`]), ...(tokens === undefined ? [] : [`${Number(tokens).toLocaleString("en-US")} tokens`])];
  return limits.length === 0 ? "" : ` It stops at ${limits.join(" or ")}.`;
}

/** Why AMC cannot watch a file with this name, or null. A word that is no file at all is told as one that AMC does not understand. */
function notKept(workspace: string, name: string): string | null {
  const state = handsOffPathProblem(workspace, name) === null ? snapshotHandsOff(workspace, [name]).get(name)! : "refused";
  if (state === "missing" || (state === "refused" && !existsSync(join(workspace, name)))) return `AMC does not understand “${name}”. It is not a number, and this folder has no file with this name.`;
  return state === "refused" || state === "not-a-regular-file" ? `AMC cannot keep “${name}”. Name a file inside this folder, not a folder or a link. The name may have letters, digits, dots, - and _.` : null;
}

interface Plan { readonly most: number; readonly handsOff: readonly string[] }
/** What the person changes in the plan of a goal: a number of rounds, and files that must stay. Enter alone changes nothing, and null starts nothing. A text says what is wrong with the answer. */
function changed(workspace: string, typed: string | null, kept: readonly string[] | null): Plan | string | null {
  if (typed === null || /^no?$/i.test(typed.trim())) return null;
  const parts = typed.split(",").map(part => part.trim()).filter(Boolean), numbers = parts.filter(part => /^[-+]?\d+(?:\.\d+)?$/.test(part)), files = [...new Set(parts.filter(part => !numbers.includes(part)))];
  const most = numbers.length === 0 ? USUAL_ROUNDS : Number(numbers[0]);
  const wrong = [...(numbers.length > 1 ? ["Type only one number of rounds."] : Number.isInteger(most) && most >= 1 && most <= MOST_ROUNDS ? [] : [`A goal has 1 to ${MOST_ROUNDS} rounds.`]),
    ...files.map(file => notKept(workspace, file) ?? (kept === null ? null : "The last goal keeps its files. Type the goal in new words to name other ones."))].filter(Boolean);
  return wrong.length > 0 ? [...new Set(wrong)].join(" ") : { most, handsOff: kept ?? files };
}

/** What the signed list lacks for a goal, and the check that goes on it with the rest. */
interface Missing { readonly needs: readonly GoalNeed[]; readonly check?: string }

/** The command that says when the goal is reached: the one that AMC found, or what the person types. Null: the person names none. */
async function namedCheck({ workspace, question, say }: ChatCommandView): Promise<string | null> {
  const refused = (check: string) => staysOffHere(workspace, { goal: { check } });
  const known = proposedCheck(workspace), found = known === null || await refused(known.command) !== null ? null : known;
  if (found !== null) say(escapeTerminalControls(`AMC found this check in ${found.from.split(" ")[0]}: ${found.command}.${found.script === null ? "" : ` It runs now: ${found.script}`}`));
  for (;;) {
    if (found === null) say("Which command shows that it is done? For example: sh check.sh");
    const typed = (await question(found === null ? "Type the command, or no: " : `Which command shows that it is done? Enter takes ${found.command}. Or type another one, or no: `))?.trim() ?? "no";
    // A yes takes the command that AMC found. It names none itself, and neither does a command of the chat, such as /exit.
    const command = typed === "" || /^y(?:es)?$/i.test(typed) ? found?.command ?? "" : readLine(typed, []).kind === "message" ? typed : "";
    if (/^no?$/i.test(command) || (typed === "" && command === "")) return null;
    const why = command === "" ? `AMC cannot take “${typed}” as the check.` : await refused(command);
    if (why === null) return command;
    say(escapeTerminalControls(why));
  }
}

/** Looks before the first question whether one signature here is enough. Null: the person names no check, so nothing starts. */
async function missingHere(chat: ChatCommandView): Promise<Missing | null> {
  const { workspace, own, say } = chat, checks = chat.checks();
  if (checks === null && chat.switches().includes("--no-verify-on-stop")) throw new Error(CHECKS_OFF);
  const needs = goalNeeds(workspace).filter(need => need !== "check" || checks === null || !tellsWhenDone(checks.checks));
  if (checks === null && !needs.includes("check")) throw new Error(CHECKS_UNREAD);
  if (needs.length === 0) return { needs };
  own.openVault();
  const parts = needs.map(need => PARTS[need]).join(", "), stays = await staysOffHere(workspace, { goal: {} });
  if (stays !== null) throw new Error(`For a goal this folder still needs: ${parts}. ${stays}`);
  say(`For a goal this folder still needs: ${parts}. You sign once, before the first round.`);
  if (!needs.includes("check")) return { needs };
  const check = await namedCheck(chat);
  return check === null ? null : { needs, check };
}

/** The one paper with everything that is missing. False: the person did not sign it, and nothing changed. */
async function signed({ workspace, say, question }: ChatCommandView, check: string | undefined): Promise<boolean> {
  try {
    if (!await signNeed(workspace, { goal: check === undefined ? {} : { check } }, line => { say(escapeTerminalControls(line)); }, async text => /^y(?:es)?$/i.test((await question(`${text} (y/N) `))?.trim() ?? ""))) return false;
  } catch (error) { throw new Error(`${error instanceof ListRefusal ? error.message : "AMC could not sign this."} ${NOTHING}`, { cause: error }); }
  // Only the person says whether a folder from somewhere else is trusted with its new rules.
  if (workspaceTrustVerdict(workspace).state !== "trusted") throw new Error("Signed. This folder has new rules now, so trust it again before the goal starts. Type in another terminal window: amc trust workspace. Then type the goal again.");
  return true;
}

/** Whether the checks pass before the AI begins, so that they cannot show that the goal is reached. AMC runs them only where a rule lets each of them run without a question. */
async function passAlready({ workspace, agentId, own, say }: ChatCommandView, checks: readonly Check[]): Promise<boolean> {
  if (checks.length === 0 || own.asking.mode === "untrusted" || checks.some(({ command }) => signedRuleFor(workspace, { name: "bash", arguments: { command } }) === null)) return false;
  own.openVault();
  say("AMC runs the checks once before the AI begins.");
  try {
    for (const { command } of checks) if ((await runPersonCommand({ workspace, agentId, command, via: "chat", person: terminalPerson(workspace), timeoutMs: FIRST_LOOK_MS })).exitCode !== 0) return false;
    return true;
  } catch { return false; } // the check of the first round says why it does not run
}
/** Lets the person name a check that does not pass yet. False: nothing starts. */
async function checksThatTell(chat: ChatCommandView, checks: readonly Check[]): Promise<boolean> {
  const { workspace, say, question } = chat;
  let passed: readonly Check[] = checks;
  while (await passAlready(chat, passed)) {
    say(escapeTerminalControls(`${passed.length === 1 ? "This check passes" : "These checks pass"} already, before the AI did anything: ${passed.map(({ title }) => title).join(", ")}. So ${passed.length === 1 ? "it does" : "they do"} not show that the goal is reached.`));
    for (;;) {
      const typed = (await question("Type a command that shows when it is done. Or Enter starts the goal all the same, or no: "))?.trim() ?? "no";
      if (typed === "") return true;
      if (/^no?$/i.test(typed)) { say(NOTHING); return false; }
      const why = readLine(typed, []).kind === "message" ? await staysOffHere(workspace, { goal: { check: typed } }) : `AMC cannot take “${typed}” as the check.`;
      if (why !== null) { say(escapeTerminalControls(why)); continue; }
      if (!await signed(chat, typed)) { say(`Nothing was signed. ${NOTHING}`); return false; }
      passed = [{ title: typed, command: typed }];
      break;
    }
  }
  return true;
}

function nothingChanged({ workspace, agentId }: ChatCommandView, sessionId: string): boolean {
  try { const last = lastGoal(workspace, agentId); return last?.sessionId === sessionId && !last.changed; } catch { return false; }
}

async function work(chat: ChatCommandView, text: string, before: Readonly<Record<string, string>> | null, { needs, check }: Missing): Promise<void> {
  const { workspace, say, error } = chat, kept = before === null ? null : Object.keys(before), known = chat.checks()?.checks ?? [], named = check === undefined ? [] : [{ title: check, command: check }];
  const checks = [...known, ...named], tell = [...known.filter(one => tellsWhenDone([one])), ...named];
  say(escapeTerminalControls(`AMC works on this in up to ${rounds(USUAL_ROUNDS)} and runs the checks of this folder after each: ${checks.map(({ title }) => title).join(", ")}.${limitWords(chat.switches())} ${whoSaysYes(chat, needs.includes("commands"), checks)}`));
  const start = needs.length === 0 ? "Enter starts it" : "Enter goes on";
  const ask = async () => changed(workspace, await chat.question(kept === null ? `${start}. Or type another number of rounds, files to keep as they are (with commas), or no: ` : `${start}. Or type another number of rounds, or no: `), kept);
  let plan = await ask();
  while (typeof plan === "string") { say(escapeTerminalControls(plan)); plan = await ask(); }
  if (plan === null) return say(NOTHING);
  const { most, handsOff } = plan;
  for (const file of handsOff) {
    const problem = handsOffPathProblem(workspace, file);
    if (problem !== null) throw new Error(`${problem.replace("--goal-hands-off ", "")}. Nothing was started.`);
  }
  const took = await taken(chat, before ?? {});
  if (took === null) return;
  if (needs.length > 0 && !await signed(chat, check)) return say(`Nothing was signed. ${NOTHING}`);
  if (!await checksThatTell(chat, tell)) return;
  say(escapeTerminalControls(`AMC works on it now, ${rounds(most)} at most.${handsOff.length > 0 ? ` These files must stay as they are: ${handsOff.join(", ")}.` : ""} Ctrl+C stops it.`));
  const run = await chat.run(["--delegate", "--goal-rounds", String(most), ...handsOff.flatMap(file => ["--goal-hands-off", file]), ...took], text);
  let result: { readonly sessionId: string; readonly goalRounds: GoalRoundsResult };
  try { result = JSON.parse(run.stdout) as typeof result; if (!result.goalRounds) throw new Error(); }
  // The command has said why on its own line.
  catch { return error("The goal ended without a result. Type /goal to see what AMC recorded."); }
  const { stoppedBy, reason, lastText, completionVerified } = result.goalRounds;
  if (lastText) say(escapeTerminalControls(lastText));
  say(escapeTerminalControls(completionVerified ? nothingChanged(chat, result.sessionId) ? `The checks passed after ${rounds(result.goalRounds.rounds)}. ${UNCHANGED} So look whether the goal is reached.` : `The goal is reached after ${rounds(result.goalRounds.rounds)}. The checks passed.`
    : `The goal is not reached after ${rounds(result.goalRounds.rounds)}: ${WHY[stoppedBy] ?? plain(reason)}.`));
  let watched: string | null = null;
  try { watched = watchedChange(workspace, result.sessionId); } catch { /* The end of the goal is told also without its record. amc session check says what is wrong with that. */ }
  if (watched !== null) say(watched);
  say(`The goal has a record of its own: ${result.sessionId}. The AI of this chat sees the changed files, and not the talk of the rounds.${completionVerified ? "" : " /goal again goes on from here."}`);
  if (["max-rounds", "blocked", "check-failed"].includes(stoppedBy) && failedChecks(workspace, result.sessionId).length > 0) say("/goal shows what the check said.");
}

export const goal: ChatCommand = {
  name: "goal",
  group: "ai",
  pro: true,
  words: "[words]",
  description: "Work in rounds until the checks pass",
  changes: true,
  async run(words, chat) {
    const text = words.trim(), { workspace, agentId } = chat;
    if (text === "") {
      const last = lastGoal(workspace, agentId);
      return last === null ? chat.say("No goal yet. Type /goal and what should be true at the end.") : show(chat, last);
    }
    if (chat.tools !== "workspace") throw new Error("A goal needs the tools of the folder. Start the chat with --tools workspace.");
    if (chat.switches().includes("--copy")) throw new Error(IN_COPY);
    if (chat.own.plan.on) throw new Error("This chat only plans now. /mode usual lets the AI work, then give the goal again.");
    const dear = noPrice(chat);
    if (dear !== null) throw new Error(dear);
    const last = text === "again" ? lastGoal(workspace, agentId) : null;
    if (text === "again" && last === null) throw new Error("There is no goal to start again. Type /goal and what should be true at the end.");
    if (last !== null) chat.say(escapeTerminalControls(`Again: ${last.text}`));
    const missing = await missingHere(chat);
    return missing === null ? chat.say(NOTHING) : work(chat, last?.text ?? text, last?.handsOff ?? null, missing);
  }
};
