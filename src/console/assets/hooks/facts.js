import { count } from "../connections/facts.js";

/** Stands before the number of a hook that the person keeps for all folders. */
export const MINE = "mine-";

/** Somebody has to read the programs now, so they stand open. */
export const toRead = state => state === "waiting" || state === "changed";

/** The two short sentences on top. */
export function heading({ state, hooks, mine }) {
  const off = hooks.filter(one => one.off).length, never = hooks.filter(one => !one.off && one.misses?.all).length, n = state === "works" ? hooks.length - off - never : hooks.length, many = count(n, "hook"), some = n => count(n, "hook").split(" ")[0];
  switch (state) {
    case "none": return mine?.hooks.length ? ["This folder has no hooks.", mine.here ? "Yours for all folders run here." : "Yours for all folders are off here."] : ["No hooks yet.", "Let your own program check each step."];
    case "works": return [many + (n === 1 ? " works." : " work."), never ? some(never) + (never === 1 ? " fits no tool here." : " fit no tool here.") : off ? some(off) + (off === 1 ? " is switched off." : " are switched off.") : n ? "" : "The file holds none."];
    case "off": return [many + (n === 1 ? " stands still." : " stand still."), "You switched " + (n === 1 ? "it" : "them") + " off."];
    case "folder-not-trusted": return [many + (n === 1 ? " stands still." : " stand still."), "Trust this folder first."];
    case "turned-off": return [many + (n === 1 ? " stands still." : " stand still."), "Your organisation switched them off."];
    case "waiting": return [many + (n === 1 ? " waits." : " wait."), "Read the programs, then trust them."];
    case "changed": return ["The hooks changed.", "Look at them again."];
    case "gone": return ["The hooks are gone.", "AMC refuses every action until you decide."];
    default: return ["The file has a mistake.", "AMC refuses every action until it is repaired."];
  }
}

const ANSWERS = {
  refused: "It refused.", asks: "It wants a person to decide.", "lets-through": "It let the action through.",
  watched: "It ran to its end.", failed: "It did not run to its end."
};
/** What a try showed, in one line. */
export function triedWords({ answer, reason, milliseconds, tool }, misses) {
  return `${ANSWERS[answer] ?? "AMC does not know what it answered."}${reason ? ` It said: ${reason}` : ""} ${milliseconds} ms.${tool ? ` AMC made up an action with ${tool}, and nothing was done.` : " AMC made up this moment."}${misses ? " " + misses.words : ""}`;
}

const NOTE_NAMES = { why: "Why it is there", source: "Where it comes from", removeWhen: "When it can go", reviewBy: "Look at it again by" };
export const noteRows = notes => notes.map(({ name, text }) => [NOTE_NAMES[name] ?? name, text]);

/** A first hook to copy, for somebody who has none. */
export const EXAMPLE = `{
  "hooks": {
    "PreToolUse": [
      { "matcher": "fs.write|fs.edit|apply_patch", "hooks": [{ "type": "command", "command": "node .amc/hooks/guard.js" }] }
    ]
  }
}`;

/** The moments of a hook, for the form. The words of a hook that stands there come from AMC (src/extensions/hookWords.ts). */
export const MOMENTS = [["PreToolUse", "Before the AI uses a tool (may refuse)"], ["PostToolUse", "After the AI used a tool"], ["PermissionRequest", "When AMC checks whether a person has to say yes (may refuse)"],
  ["UserPromptSubmit", "Before your words go to the AI (may refuse)"], ["Stop", "When the AI has answered"], ["SessionStart", "When a chat starts"], ["SessionEnd", "When a chat ends"],
  ["SubagentStart", "When a helper starts"], ["SubagentStop", "When a helper is done"], ["PreCompact", "Before AMC shortens a long chat"], ["PostCompact", "After AMC shortened a long chat"], ["Notification", "When AMC asks you for a yes"]];
export const TOOL_MOMENTS = ["PreToolUse", "PostToolUse", "PermissionRequest"];
