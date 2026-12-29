import { cliInitiator } from "../../approvals/approvalEngine.js";
import { canCreateFirstApprovalPolicy, createFirstApprovalPolicySync } from "../../approvals/approvalPolicyEngine.js";
import { endYesesOfChat, giveSmallChangesAhead, smallChangesAheadRefusal, standingYesNow, StandingRefusal, type Covers } from "../../approvals/standing/grant.js";
import { clock } from "../../utils/time.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { mayLeaveSteps, turned } from "./own.js";

/** On top of the signed rules of the folder, which stay as they are. A way that never asks is not among them. */
const MODES = [
  { word: "usual", name: "Ask as usual", mode: "default" },
  { word: "small", name: "Small changes without a question", mode: null },
  { word: "plan", name: "Plan first, change nothing", mode: null },
  { word: "everything", name: "Ask before everything", mode: "untrusted" }
] as const;

/** The ways that Shift+Tab goes through. The stricter one comes first, so one press too many gives no yes. */
const RING = ["usual", "plan", "small", "everything"] as const;
type Way = typeof MODES[number];
/** What was chosen when Shift+Tab made a copy for "everything". While that still counts, going on takes that copy back, for nothing was asked in it. */
let copiedByKey: string | null = null;
/** Everything that a person can choose for the next question. Equal words mean that nothing was chosen in between. */
const chosenNow = ({ sessionId, switches, style, aboutMe, servers }: ChatCommandView): string => JSON.stringify([sessionId, switches(), style, aboutMe, servers.now]);

/** The yeses that are wider than one step and hold in this chat. */
const wideNow = ({ workspace, sessionId, copyWaits }: ChatCommandView): Covers[] => sessionId === null || copyWaits ? [] : standingYesNow(workspace, sessionId).flatMap(({ record: { covers } }) => covers === "step" ? [] : [covers]);
const stillAsks = (view: ChatCommandView): string => `${wideNow(view).includes("commands") ? "Sending" : "Commands, sending"}, deleting and moving still ask.`;
const NOT_WRITTEN = "AMC could not write this down, so it asks as before.";
/** The signed yes for this chat, before the AI asks. A new chat has no record yet, so there it is written down with the first question. Null when it counts, else why not. */
async function letSmallChangesRun(view: ChatCommandView): Promise<string | null> {
  const { workspace, agentId, sessionId, copyWaits, own, say, error } = view;
  if (own.asking.mode === "untrusted") return "This chat asks before everything. Type /mode usual first, then /mode small.";
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) return `Only a person at this terminal can allow this: ${operatorRefusalText(operator)}.`;
  const account = cliInitiator(), giver = { userId: account, username: account, roles: ["OWNER" as const], authentication: "terminal" as const };
  const give = async (chat: string): Promise<string | null> => {
    try {
      own.openVault();
      const { until } = await giveSmallChangesAhead(workspace, { sessionId: chat, agentId }, giver);
      say(`Small changes to files run without a question in this chat until ${clock(Date.parse(until))}. ${stillAsks(view)} Recorded at this terminal by ${escapeTerminalControls(account)} (no sign-in). /mode usual ends it.`);
      return null;
    } catch (refused) { return refused instanceof StandingRefusal ? refused.message : NOT_WRITTEN; }
  };
  const refusal = smallChangesAheadRefusal(workspace, giver);
  if (refusal !== null) return refusal;
  // The yes is bound to the signed approval rules. A folder where nothing was asked yet gets its first ones here, as with a first question, and before the AI works.
  // With locked keys the chat stops before this, at the signed row of the command (nativeInteractiveCommandAudit.ts).
  try { own.openVault(); if (canCreateFirstApprovalPolicy(workspace)) createFirstApprovalPolicySync(workspace); } catch { return NOT_WRITTEN; }
  if (sessionId !== null && !copyWaits) return give(sessionId);
  own.small.wait(async (chat) => { const why = await give(chat); if (why !== null) error(why); });
  say(`From your next question on, the AI makes small changes to files in this chat without asking you. ${stillAsks(view)} /mode usual ends it.`);
  return null;
}

/** A yes that holds in this chat, or one that waits for its first question. */
const smallNow = (view: ChatCommandView): boolean => view.own.small.waits || wideNow(view).includes("small-changes");
function wayNow(view: ChatCommandView): Way["word"] | undefined {
  return view.own.plan.on ? "plan" : smallNow(view) ? "small" : MODES.find(one => one.mode !== null && one.mode === view.own.asking.mode)?.word;
}

/** What stands before the words that the person types. It says when the AI only plans, and when small changes run without a question. */
export const inputSign = (view: ChatCommandView): string => {
  const way = view.tools === "workspace" ? wayNow(view) : undefined;
  return way === "plan" ? "you (plan)> " : way === "small" ? "you (small changes run)> " : "you> ";
};

/** Changes the way. Gives back why it stays as it is, "" when the person knows already, or null when the new one counts. `agree` hears whether the steps would stay behind in a copy. */
async function take(way: Way, view: ChatCommandView, agree: (stepsStay: boolean) => Promise<boolean>): Promise<string | null> {
  const { workspace, sessionId, change, own, say } = view;
  // The yes ends before anything can be refused.
  const ends = way.word !== "plan" && way.word !== "small", waited = ends && own.small.waits, ended = ends ? wideNow(view) : [];
  const kept = (why: string): string => {
    if (waited || ended.includes("small-changes")) say("Small changes to files ask you again.");
    if (ended.includes("commands")) say("Commands ask you again.");
    return why;
  };
  if (way.word !== "small") own.small.wait(null);
  if (ended.length > 0) await endYesesOfChat(workspace, sessionId!, cliInitiator(), ["small-changes", "commands"]);
  if (way.word === "small") {
    const why = await letSmallChangesRun(view);
    if (why === null && own.plan.on) change({ plan: false });
    return why;
  }
  const refusal = way.mode === null ? own.plan.refusal : way.mode === own.asking.mode ? null : own.asking.refusal;
  if (refusal !== null) return kept(refusal);
  if (way.mode !== null && way.mode !== own.asking.mode) {
    let why = "";
    if (!await turned(own, { approvalMode: way.mode }, line => { why = line; }, agree)) return kept(why);
  }
  change({ plan: way.word === "plan" });
  return null;
}

/** Shift+Tab: the next way that counts here. One that AMC does not allow in this chat is passed over, and the press then gives no yes for small changes. */
async function goOn(view: ChatCommandView): Promise<void> {
  const { say, change, copyWaits } = view, now = wayNow(view), from = RING.findIndex(one => one === now);
  const done = (way: Way): void => { say(`${way.name}, from your next question on. Shift+Tab goes on to the next way.`); };
  if (now === "everything" && copyWaits && copiedByKey === chosenNow(view)) {
    copiedByKey = null;
    change({ copy: false }); change({ plan: false });
    done(MODES.find(one => one.word === wayNow(view)) ?? MODES[0]);
    return;
  }
  let passedOver = false;
  for (let step = 1; step < RING.length; step += 1) {
    const way = MODES.find(one => one.word === RING[(from + step) % RING.length])!;
    if (way.word === "small" && passedOver) continue;
    if (await take(way, view, async stepsStay => !stepsStay) !== null) { passedOver = true; continue; }
    if (way.word === "everything" && !copyWaits && view.copyWaits) copiedByKey = chosenNow(view);
    if (way.word !== "small") done(way);
    return;
  }
  say("There is no other way of working in this chat. /mode says why.");
}

export const mode: ChatCommand = {
  name: "mode",
  also: ["approvals"],
  group: "ai",
  words: "[way]",
  description: "Say how often AMC asks you (Shift+Tab)",
  changes: true,
  async run(words, view) {
    const { tools, say, error, pick } = view;
    if (tools !== "workspace") { error("This chat has no tools for the folder, so there is nothing to ask you about. amc agent-loop chat --tools workspace starts a chat with them."); return; }
    if (words === "next") { await goOn(view); return; }
    const now = wayNow(view), typed = words.toLowerCase(), commands = wideNow(view).includes("commands"), here = commands && now !== "plan" ? " (now, with commands that run without a question)" : " (now)";
    const taken = words === "" ? await pick("How should AMC ask you?", MODES.map(one => ({ name: `${one.name}${one.word === now ? here : ""}`, value: one }))) : MODES.find(one => one.word === typed);
    if (taken === undefined) { error(`Type /mode ${MODES.map(one => one.word).join(", /mode ")}, or /mode alone for the list.`); return; }
    // The usual way asks before each command again, also where nothing else changes.
    if (taken === null || (taken.word === now && !(now === "usual" && commands))) { say("Nothing was changed."); return; }
    const why = await take(taken, view, mayLeaveSteps(view));
    if (why !== null) { if (why === "") say(wayNow(view) === now ? "Nothing was changed." : "The rest stays as it is."); else error(why); return; }
    if (taken.word !== "small") say(`${taken.name}: this counts from your next question on. The signed rules of this folder stay as they are.`);
  }
};
