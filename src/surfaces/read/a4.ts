/** A4: the agents that are in the making, and the step where each one stands. */
import { STAGE_PLAIN, STEP_PLAIN } from "../../console/assets/a4Plain.js";
import { many, type Answer, type Look } from "./look.js";

export function readA4(look: Look): Answer {
  const make = { label: "Make an agent", page: "./a4?new=1", command: "a4 guide" }, projects = look.projects();
  if (projects === null) return look.week() === null
    ? { state: "empty", brief: "Nothing yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null }
    : { state: "look", brief: "Cannot be read now", says: "AMC cannot check the plans for agents in this folder now. Open the page to see why.", facts: [], steps: [{ label: "Open the page", page: "./a4" }], at: null };
  const live = projects.filter(({ stage }) => stage !== "retired"), ready = live.filter((row) => row.deployed_release_id !== null), making = live.filter((row) => row.deployed_release_id === null).sort((a, b) => b.updated_ts - a.updated_ts);
  if (live.length === 0) return { state: "empty", brief: "No agent begun yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null };
  const next = making[0], count = `${many(making.length, "agent")} ${making.length === 1 ? "is" : "are"} in the making.`, finished = { label: "Finished", value: `${ready.length}` };
  if (next === undefined) return { state: "good", brief: `${ready.length} ready`, says: `${many(ready.length, "agent")} ${ready.length === 1 ? "is" : "are"} finished and released.`, facts: [finished], steps: [make], at: null };
  const brief = `${making.length} in the making`;
  // Only its members, an owner and an auditor may read a project (assertVisible in src/a4/a4Router.ts). Others get the numbers.
  if (look.sees === "counts") return { state: "look", brief, says: count, facts: [{ label: "In the making", value: `${making.length}` }, finished], steps: [{ label: "Open your agents", page: "./a4", command: "a4 list" }, make], at: null };
  return { state: "look", brief, says: `${count} ${next.name} waits at: ${STEP_PLAIN[next.step]}.`, at: null,
    facts: [...making.slice(0, 4).map((row) => ({ label: row.name, value: `${row.hold === 1 ? "On hold. " : ""}${STAGE_PLAIN[row.stage as keyof typeof STAGE_PLAIN]}: ${STEP_PLAIN[row.step]}` })), finished],
    steps: [{ label: "Go on with this agent", page: `./a4Project?project=${encodeURIComponent(next.project_id)}`, command: "a4 list" }, make] };
}
