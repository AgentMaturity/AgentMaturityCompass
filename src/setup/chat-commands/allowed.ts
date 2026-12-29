import { shellStep, endYesForChat, standingYesNow } from "../../approvals/standing/grant.js";
import { toolCovered, WIDE } from "../../approvals/standing/list.js";
import { cliInitiator } from "../../approvals/approvalEngine.js";
import { askedStep } from "../../evidence/sessionAudit.js";
import { clock } from "../../utils/time.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { rulesView } from "../../rules/listView.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** The commands that a rule of this folder lets run without a question, in every chat that may ask at all. */
function byRule({ workspace, tools, own }: ChatCommandView): string | null {
  if (tools !== "workspace" || own.asking.mode === "untrusted") return null;
  const rules = rulesView(workspace).commands?.rules;
  return rules?.asks !== null || rules.skip.length === 0 ? null : `The rules of this folder let these run without a question: ${rules.skip.join(", ")}. /rules shows and changes them.`;
}

export const allowed: ChatCommand = {
  name: "allowed",
  pro: true,
  group: "ai",
  words: "[end 1]",
  description: "What needs no question, and until when",
  changes: true,
  async run(words, chat) {
    const { workspace, sessionId, copyWaits, say, log } = chat, rule = byRule(chat);
    const [verb, number, ...more] = words.trim().split(/\s+/);
    if (verb !== "" && (verb !== "end" || !/^[1-9][0-9]{0,2}$/.test(number ?? "") || more.length > 0)) throw new Error("Type /allowed, or /allowed end 1 with a number of that list.");
    // A copy of a chat begins without the yeses of the first one.
    const steps = sessionId === null || copyWaits ? [] : standingYesNow(workspace, sessionId);
    if (steps.length === 0) {
      say(rule === null ? "Nothing runs without a question in this chat." : "You allowed nothing for this chat alone.");
      if (rule !== null) say(escapeTerminalControls(rule));
      return;
    }
    if (verb === "end") {
      const step = steps[Number(number) - 1];
      if (!step) throw new Error(`This list has ${steps.length} ${steps.length === 1 ? "line" : "lines"}. Type /allowed to see it.`);
      say(await endYesForChat(workspace, step.record, cliInitiator()) ? "AMC asks again."
        : "AMC asks again. It could not sign the end, so the record holds it without a signature.");
      return;
    }
    say(`${steps.some(({ record }) => record.covers !== "step") ? "These run" : steps.length === 1 ? "1 step runs" : `${steps.length} steps run`} without a question in this chat:`);
    steps.forEach(({ record, request }, at) => {
      const asked = request && askedStep(workspace, request), step = asked && shellStep(asked.call);
      log(escapeTerminalControls(`${at + 1}. ${record.covers !== "step" ? WIDE[record.covers] : toolCovered(workspace, record) ?? step?.command ?? "A command that AMC cannot show"}`));
      say(`   ${escapeTerminalControls(record.givenBy.username)} allowed it at ${clock(Date.parse(record.from))}. It ends with the chat, or at ${clock(Date.parse(record.until))}.`);
    });
    if (steps.some(({ record }) => record.covers === "commands")) say("A command that deletes, moves or sends still asks, also as one of several in a line.");
    say("It ends sooner when the rules of this folder change, or when the AI reads a text from the web.");
    say("A copy of this chat asks again. /fork, /rewind, /model and /effort make one.");
    if (rule !== null) say(escapeTerminalControls(rule));
    say("/allowed end 1 asks again before the first one.");
  }
};
