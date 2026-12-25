import { RULE_STOPPED } from "../../approvals/again.js";
import type { ChatCommand } from "./command.js";

export const again: ChatCommand = {
  name: "again",
  pro: true,
  group: "ai",
  description: "Ask once more for a step that got a no",
  changes: true,
  async run(_words, { workspace, agentId, sessionId, copyWaits, say }) {
    const [{ authenticatedHistory }, { stepAnswers }] = await Promise.all([import("../../studio/nativeTaskProjection.js"), import("../../studio/refusedSteps.js")]);
    // A copy can end before the last answer of the first chat.
    const rows = sessionId === null || copyWaits ? [] : authenticatedHistory(workspace, sessionId, agentId).events;
    const answers = stepAnswers(workspace, agentId, rows), start = rows.map((row) => row.event_type).lastIndexOf("turn/start");
    const last = rows.slice(start + 1).flatMap(({ id }) => { const step = answers.get(id); return step && "refused" in step ? [step.refused] : []; }).at(-1);
    if (last === undefined) { say("No step of the last answer got a no."); return; }
    if (last.again === undefined) { say(RULE_STOPPED); return; }
    say(last.again);
    return last.again;
  }
};
