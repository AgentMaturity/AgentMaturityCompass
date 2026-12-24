/**
 * `/goal <what should be true>`: AMC works round by round until the checks of the folder pass (docs/HELPERS.md). It
 * starts `agent-loop run --goal-rounds`, so the rounds, the checks and the record are the ones of that command
 * (src/autonomy). Only a check that passed makes a goal reached. What the AI says about it never does.
 */
import { handsOffPathProblem } from "../../autonomy/goalChecks.js";
import type { GoalRoundsResult } from "../../autonomy/goalRounds.js";
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { isContextSnapshot } from "../../prompt/assembly/interpolate.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadScopedSessionEventHistory } from "../../session/sessionEventHistory.js";
import { delegateNotSigned } from "../../studio/helpersOfChat.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const USUAL_ROUNDS = 5, MOST_ROUNDS = 50;
const NO_CHECK = "A goal needs a check that says when it is reached. Start the chat with --validate to choose one, or let an owner sign one in .amc/tools.yaml under tools.afterEdits.checks.";
const NO_COMMANDS = "A check is a command, and commands are not in the signed tool list of this folder. An owner adds bash with actionClass WRITE_HIGH to .amc/tools.yaml and runs: amc tools sign.";

interface LastGoal {
  readonly sessionId: string;
  readonly text: string;
  readonly handsOff: readonly string[];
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
  return { sessionId, text, handsOff: Object.keys((kept ?? {}) as object),
    rounds: own.filter(row => row.event_type === "agent_delegation_started").length,
    decision: last === undefined ? null : { round: Number(last.round), decision: String(last.decision), reason: typeof last.reason === "string" ? last.reason : null },
    startedAt: own[0]!.ts, endedAt: own.at(-1)!.ts };
}

const plain = (reason: string): string => reason.replace("(execution-denied)", "because a rule or a person did not allow it");
const rounds = (count: number): string => count === 1 ? "1 round" : `${count} rounds`;

function show({ say }: ChatCommandView, goal: LastGoal): void {
  const { decision, reason } = goal.decision ?? { decision: "none", reason: null };
  const minutes = Math.round((goal.endedAt - goal.startedAt) / 60_000);
  say(escapeTerminalControls(`Last goal: ${goal.text}`));
  say(escapeTerminalControls(`${rounds(goal.rounds)} in ${minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`}. ${
    decision === "complete" ? "Reached: the checks passed." : decision === "continue" ? "Not reached: the checks did not pass."
      : `Not reached: ${reason !== null ? plain(reason) : (decision === "cancelled" ? "you stopped it" : "no check ran to its end")}.`}`));
  say(`Its record: ${goal.sessionId}. /goal again starts it once more.`);
}

/** Why it ended, for a person. The words of AMC, except for the name of a check or a file. */
const WHY: Partial<Record<GoalRoundsResult["stoppedBy"], string>> = {
  "max-rounds": "all rounds are used", blocked: "three rounds in a row gave the same answer", cancelled: "you stopped it"
};

async function work(chat: ChatCommandView, text: string, before: readonly string[] | null): Promise<void> {
  const { workspace, say, error } = chat;
  const many = await chat.question(`How many rounds at most? (${USUAL_ROUNDS}) `);
  if (many === null) return;
  const most = many.trim() === "" ? USUAL_ROUNDS : Number(many);
  if (!Number.isSafeInteger(most) || most < 1 || most > MOST_ROUNDS) throw new Error(`Type a number from 1 to ${MOST_ROUNDS}. Nothing was started.`);
  let handsOff = before;
  if (handsOff === null) {
    const files = await chat.question("Which files must stay as they are? Put commas between them. (none) ");
    if (files === null) return;
    handsOff = files.split(",").map(file => file.trim()).filter(Boolean);
  }
  for (const file of handsOff) {
    const problem = handsOffPathProblem(workspace, file);
    if (problem !== null) throw new Error(`${problem.replace("--goal-hands-off ", "")}. Nothing was started.`);
  }
  say(`AMC works on it now, ${rounds(most)} at most. After each round it runs the checks: ${chat.checks()!.checks.map(({ title }) => title).join(", ")}. Ctrl+C stops it.`);
  const run = await chat.run(["--delegate", "--goal-rounds", String(most), ...handsOff.flatMap(file => ["--goal-hands-off", file])], text);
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
  description: "Work in rounds until the checks of this folder pass: /goal <what should be true>. Alone it shows the last goal. /goal again starts that one once more.",
  changes: true,
  async run(words, chat) {
    const text = words.trim(), { workspace, agentId } = chat;
    if (text === "") {
      const last = lastGoal(workspace, agentId);
      return last === null ? chat.say("No goal yet. Type /goal and what should be true at the end.") : show(chat, last);
    }
    if (chat.tools !== "workspace") throw new Error("A goal needs the tools of the folder. Start the chat with --tools workspace.");
    if (chat.planMode) throw new Error("Leave plan mode first with /plan.");
    if (chat.checks() === null) throw new Error(NO_CHECK);
    // Without this a goal would pay for a round first and then hear that no check can run.
    if (!loadVerifiedToolsConfigSnapshot(workspace).config?.tools.allowedTools.some(({ name }) => name === "bash")) throw new Error(NO_COMMANDS);
    const unsigned = delegateNotSigned(workspace);
    if (unsigned !== null) throw new Error(unsigned);
    if (text !== "again") return work(chat, text, null);
    const last = lastGoal(workspace, agentId);
    if (last === null) throw new Error("There is no goal to start again. Type /goal and what should be true at the end.");
    chat.say(escapeTerminalControls(`Again: ${last.text}${last.handsOff.length > 0 ? ` These files must stay as they are: ${last.handsOff.join(", ")}.` : ""}`));
    return work(chat, last.text, last.handsOff);
  }
};
