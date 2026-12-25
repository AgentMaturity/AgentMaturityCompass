import { cliInitiator } from "../../approvals/approvalEngine.js";
import { endYesesOfChat, giveSmallChangesAhead, smallChangesAheadRefusal, standingYesNow, StandingRefusal } from "../../approvals/standing/grant.js";
import { clock } from "../../utils/time.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { turned } from "./own.js";

/** On top of the signed rules of the folder, which stay as they are. A way that never asks is not among them. */
const MODES = [
  { word: "usual", name: "Ask as usual", mode: "default" },
  { word: "small", name: "Small changes without a question", mode: null },
  { word: "plan", name: "Plan first, change nothing", mode: null },
  { word: "everything", name: "Ask before everything", mode: "untrusted" }
] as const;

const STILL_ASKS = "Commands, sending, deleting and moving still ask.";
/** The signed yes for this chat, before the AI asks. A new chat has no record yet, so there it is written down with the first question. Null when it counts, else why not. */
async function letSmallChangesRun({ workspace, agentId, sessionId, copyWaits, own, say, error }: ChatCommandView): Promise<string | null> {
  if (own.asking.mode === "untrusted") return "This chat asks before everything. Type /mode usual and ask your next question first.";
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) return `Only a person at this terminal can allow this: ${operatorRefusalText(operator)}.`;
  const account = cliInitiator(), giver = { userId: account, username: account, roles: ["OWNER" as const], authentication: "terminal" as const };
  const give = async (chat: string): Promise<string | null> => {
    try {
      own.openVault();
      const { until } = await giveSmallChangesAhead(workspace, { sessionId: chat, agentId }, giver);
      say(`Small changes to files run without a question in this chat until ${clock(Date.parse(until))}. ${STILL_ASKS} Recorded at this terminal by ${escapeTerminalControls(account)} (no sign-in). /mode usual ends it.`);
      return null;
    } catch (refused) { return refused instanceof StandingRefusal ? refused.message : "AMC could not write this down, so it asks as before."; }
  };
  if (sessionId !== null && !copyWaits) return give(sessionId);
  const refusal = smallChangesAheadRefusal(workspace, giver);
  if (refusal !== null) return refusal;
  own.small.wait(async (chat) => { const why = await give(chat); if (why !== null) error(why); });
  say(`From your next question on, the AI makes small changes to files in this chat without asking you. ${STILL_ASKS} /mode usual ends it.`);
  return null;
}

export const mode: ChatCommand = {
  name: "mode",
  also: ["approvals"],
  group: "ai",
  words: "[way]",
  description: "Say how often AMC asks you",
  changes: true,
  async run(words, view) {
    const { workspace, sessionId, copyWaits, tools, say, error, pick, change, own } = view;
    if (tools !== "workspace") { error("This chat has no tools for the folder, so there is nothing to ask you about. amc agent-loop chat --tools workspace starts a chat with them."); return; }
    const small = sessionId !== null && !copyWaits && standingYesNow(workspace, sessionId).some(({ record }) => record.covers === "small-changes");
    const now = own.plan.on ? "plan" : small || own.small.waits ? "small" : MODES.find(one => one.mode !== null && one.mode === own.asking.mode)?.word;
    const typed = words.toLowerCase();
    const taken = words === "" ? await pick("How should AMC ask you?", MODES.map(one => ({ name: `${one.name}${one.word === now ? " (now)" : ""}`, value: one }))) : MODES.find(one => one.word === typed);
    if (taken === undefined) { error(`Type /mode ${MODES.map(one => one.word).join(", /mode ")}, or /mode alone for the list.`); return; }
    if (taken === null || taken.word === now) { say("Nothing was changed."); return; }
    if (taken.word === "small") {
      const why = await letSmallChangesRun(view);
      if (why !== null) error(why);
      else if (own.plan.on) change({ plan: false });
      return;
    }
    own.small.wait(null);
    if (small && taken.word !== "plan") await endYesesOfChat(workspace, sessionId!, cliInitiator(), "small-changes");
    if (taken.mode === null) {
      if (own.plan.refusal !== null) { error(own.plan.refusal); return; }
      change({ plan: true });
    } else {
      if (own.asking.refusal !== null) { error(own.asking.refusal); return; }
      if (taken.mode !== own.asking.mode && !await turned(own, { approvalMode: taken.mode }, error)) return;
      change({ plan: false });
    }
    say(`${taken.name}: this counts from your next question on. The signed rules of this folder stay as they are.`);
  }
};
