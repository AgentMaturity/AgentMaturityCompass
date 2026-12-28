/**
 * `/goal <what should be true>`: AMC works round by round until the checks of the folder pass (docs/HELPERS.md). It
 * starts `agent-loop run --goal-rounds`, so the rounds, the checks and the record are the ones of that command
 * (src/autonomy). Only a check that passed makes a goal reached. What the AI says about it never does.
 */
import { IN_COPY } from "../../cli/copyOption.js";
import { handsOffPathProblem, SAME_FAILURE_REASON, snapshotHandsOff } from "../../autonomy/goalChecks.js";
import type { GoalRoundsResult } from "../../autonomy/goalRounds.js";
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { isContextSnapshot } from "../../prompt/assembly/interpolate.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadScopedSessionEventHistory } from "../../session/sessionEventHistory.js";
import { delegateNotSigned } from "../../studio/helpersOfChat.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { terminalApproverAllowed } from "../../approvals/approvalQuorum.js";
import { loadApprovalPolicy } from "../../approvals/approvalPolicyEngine.js";
import { approvalRuleForCall } from "../../rules/callRule.js";
import { knowsPrice } from "../../settings/chat/limits.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const USUAL_ROUNDS = 5, MOST_ROUNDS = 50;
const NO_CHECK = "A goal needs a check that says when it is reached. To find the checks of this project and sign them, type in a terminal: amc tools checks suggest --write. Or start the chat with --validate.";
const NO_COMMANDS = "A check is a command, and commands are not in the signed tool list of this folder. An owner adds bash with actionClass WRITE_HIGH to .amc/tools.yaml and runs: amc tools sign.";

interface LastGoal {
  readonly sessionId: string;
  readonly text: string;
  /** The files that had to stay as they are, each with its fingerprint at the start. */
  readonly handsOff: Readonly<Record<string, string>>;
  readonly rounds: number;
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
  return { sessionId, text, handsOff: (kept ?? {}) as Record<string, string>,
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
  .replace(/^hands-off path "(.*)" changed in round (\d+)$/, "$1 changed in round $2, and it had to stay as it was");
/** What the rules say about a check, before the first round costs anything. */
const whoSaysYes = (workspace: string): string => terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(workspace), { toolName: "bash", actionClass: "WRITE_HIGH" }))
  ? "AMC asks you before it runs a check. With a, that check then runs after every round without a question."
  : "The rules of this folder ask other people before a command, so each check waits for them on Approvals. An owner can change that in House rules.";
/** A limit in dollars that AMC could not hold: the goal would end after the first request. */
function noPrice({ provider, model, switches }: ChatCommandView): string | null {
  const dollars = switches().map(one => /^max-cost-usd:([\d.]+)$/.exec(one)?.[1]).find(Boolean);
  return dollars === undefined || knowsPrice({ provider, model: model ?? "" }) ? null : `AMC knows no price for this AI, so it cannot keep the limit of ${dollars} dollars. Nothing was started. Choose another AI with /model, or start the chat without that limit.`;
}
const rounds = (count: number): string => count === 1 ? "1 round" : `${count} rounds`;

function show({ say }: ChatCommandView, goal: LastGoal): void {
  const { decision, reason } = goal.decision ?? { decision: "none", reason: null };
  const minutes = Math.round((goal.endedAt - goal.startedAt) / 60_000);
  say(escapeTerminalControls(`Last goal: ${goal.text}`));
  say(escapeTerminalControls(`${rounds(goal.rounds)} in ${minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`}. ${
    decision === "complete" ? "Reached: the checks passed." : decision === "continue" ? "Not reached: the checks did not pass."
      : `Not reached: ${reason !== null ? plain(reason) : (decision === "cancelled" ? "you stopped it" : decision === "failed" ? SAME_FAILURE : "no check ran to its end")}.`}`));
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

/** What the person changes in the plan of a goal: a number of rounds, and files that must stay. Enter alone changes nothing, and null starts nothing. */
function changed(typed: string | null, kept: readonly string[] | null): { readonly most: number; readonly handsOff: readonly string[] } | null {
  if (typed === null || /^no?$/i.test(typed.trim())) return null;
  const parts = typed.split(",").map(part => part.trim()).filter(part => part !== "" && !/^y(?:es)?$/i.test(part)), numbers = parts.filter(part => /^-?\d+$/.test(part)), files = parts.filter(part => !numbers.includes(part));
  const most = numbers.length === 0 ? USUAL_ROUNDS : Number(numbers[0]);
  if (numbers.length > 1 || most < 1 || most > MOST_ROUNDS) throw new Error(`Type one number from 1 to ${MOST_ROUNDS}. Nothing was started.`);
  if (kept !== null && files.length > 0) throw new Error("The last goal keeps its files. Type the goal in new words to name other ones. Nothing was started.");
  return { most, handsOff: kept ?? files };
}

async function work(chat: ChatCommandView, text: string, before: Readonly<Record<string, string>> | null): Promise<void> {
  const { workspace, say, error } = chat, kept = before === null ? null : Object.keys(before);
  if (chat.switches().includes("--copy")) throw new Error(IN_COPY);
  say(escapeTerminalControls(`AMC works on this in up to ${rounds(USUAL_ROUNDS)} and runs the checks of this folder after each: ${chat.checks()!.checks.map(({ title }) => title).join(", ")}.${limitWords(chat.switches())} ${whoSaysYes(workspace)}`));
  const plan = changed(await chat.question(kept === null ? "Enter starts it. Or type another number of rounds, files to keep as they are (with commas), or no: " : "Enter starts it. Or type another number of rounds, or no: "), kept);
  if (plan === null) return say("Nothing was started.");
  const { most, handsOff } = plan;
  for (const file of handsOff) {
    const problem = handsOffPathProblem(workspace, file);
    if (problem !== null) throw new Error(`${problem.replace("--goal-hands-off ", "")}. Nothing was started.`);
  }
  const took = await taken(chat, before ?? {});
  if (took === null) return;
  say(escapeTerminalControls(`AMC works on it now, ${rounds(most)} at most.${handsOff.length > 0 ? ` These files must stay as they are: ${handsOff.join(", ")}.` : ""} Ctrl+C stops it.`));
  const run = await chat.run(["--delegate", "--goal-rounds", String(most), ...handsOff.flatMap(file => ["--goal-hands-off", file]), ...took], text);
  let result: { readonly sessionId: string; readonly goalRounds: GoalRoundsResult };
  try { result = JSON.parse(run.stdout) as typeof result; if (!result.goalRounds) throw new Error(); }
  // The command has said why on its own line.
  catch { return error("The goal ended without a result. Type /goal to see what AMC recorded."); }
  const { stoppedBy, reason, lastText, completionVerified } = result.goalRounds;
  if (lastText) say(escapeTerminalControls(lastText));
  say(escapeTerminalControls(completionVerified ? `The goal is reached after ${rounds(result.goalRounds.rounds)}. The checks passed.`
    : `The goal is not reached after ${rounds(result.goalRounds.rounds)}: ${WHY[stoppedBy] ?? plain(reason)}.`));
  say(`The goal has a record of its own: ${result.sessionId}. The AI of this chat sees the changed files, and not the talk of the rounds.${completionVerified ? "" : " /goal again goes on from here."}`);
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
    if (chat.own.plan.on) throw new Error("This chat only plans now. /mode usual lets the AI work, then give the goal again.");
    if (chat.checks() === null) throw new Error(NO_CHECK);
    // Without this a goal would pay for a round first and then hear that no check can run.
    if (!loadVerifiedToolsConfigSnapshot(workspace).config?.tools.allowedTools.some(({ name }) => name === "bash")) throw new Error(NO_COMMANDS);
    const unsigned = delegateNotSigned(workspace) ?? noPrice(chat);
    if (unsigned !== null) throw new Error(unsigned);
    if (text !== "again") return work(chat, text, null);
    const last = lastGoal(workspace, agentId);
    if (last === null) throw new Error("There is no goal to start again. Type /goal and what should be true at the end.");
    chat.say(escapeTerminalControls(`Again: ${last.text}`));
    return work(chat, last.text, last.handsOff);
  }
};
