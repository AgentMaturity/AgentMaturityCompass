import { count } from "../connections/facts.js";

/** Somebody has to read the programs now, so they stand open. */
export const toRead = state => state === "waiting" || state === "changed";

/** The two short sentences on top. */
export function heading({ state, hooks }) {
  const off = hooks.filter(one => one.off).length, n = state === "works" ? hooks.length - off : hooks.length, many = count(n, "hook");
  switch (state) {
    case "none": return ["No hooks yet.", "Let your own program check each step."];
    case "works": return [many + (n === 1 ? " works." : " work."), off ? count(off, "").trim() + (off === 1 ? " is switched off." : " are switched off.") : n ? "" : "The file holds none."];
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
export function triedWords({ answer, reason, milliseconds, tool }) {
  return `${ANSWERS[answer] ?? "AMC does not know what it answered."}${reason ? ` It said: ${reason}` : ""} ${milliseconds} ms.${tool ? ` AMC made up an action with ${tool}, and nothing was done.` : " AMC made up this moment."}`;
}

const NOTE_NAMES = { why: "Why it is there", source: "Where it comes from", removeWhen: "When it can go", reviewBy: "Look at it again by" };
export const noteRows = notes => notes.map(({ name, text }) => [NOTE_NAMES[name] ?? name, text]);

/** A first hook to copy, for somebody who has none. */
export const EXAMPLE = `{
  "hooks": {
    "PreToolUse": [
      { "matcher": "fs.write", "hooks": [{ "type": "command", "command": "node .amc/hooks/guard.js" }] }
    ]
  }
}`;
