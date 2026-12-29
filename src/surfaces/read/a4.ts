/** A4: the agents that are in the making, and the step where each one stands. */
import { STAGE_PLAIN, STEP_PLAIN } from "../../console/assets/a4Plain.js";
import type { A4ProjectRow } from "../../a4/a4Schema.js";
import { many, type Answer, type Look } from "./look.js";

/** Its Setup was carried out, and Rules did not begin. The agent stands as its plan says, so nothing waits. */
const carriedOut = ({ stage, step }: A4ProjectRow): boolean => stage === "assemble" && ["built", "reviewed", "completion_approved"].includes(step);

export function readA4(look: Look): Answer {
  const make = { label: "Make an agent", page: "./a4?new=1", command: "a4 guide" }, projects = look.projects();
  if (projects === null) return look.week() === null
    ? { state: "empty", brief: "Nothing yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null }
    : { state: "look", brief: "Cannot be read now", says: "AMC cannot check the plans for agents in this folder now. Open the page to see why.", facts: [], steps: [{ label: "Open the page", page: "./a4" }], at: null };
  const live = projects.filter(({ stage }) => stage !== "retired"), ready = live.filter((row) => row.deployed_release_id !== null);
  const open = live.filter((row) => row.deployed_release_id === null).sort((a, b) => b.updated_ts - a.updated_ts), setUp = open.filter(carriedOut), making = open.filter((row) => !carriedOut(row));
  if (live.length === 0) return { state: "empty", brief: "No agent begun yet", says: "Tell AMC what the job is, and it builds an agent for it with you, step by step.", facts: [], steps: [make], at: null };
  const next = making[0], seeAll = { label: "Open your agents", page: "./a4", command: "a4 list" }, finished = { label: "Finished", value: `${ready.length}` };
  if (open.length === 0) return { state: "good", brief: `${ready.length} ready`, says: `${many(ready.length, "agent")} ${ready.length === 1 ? "is" : "are"} finished and released.`, facts: [finished], steps: [make], at: null };
  const says = [setUp.length > 0 && `The Setup of ${many(setUp.length, "agent")} is carried out.`, making.length > 0 && `${many(making.length, "agent")} ${making.length === 1 ? "is" : "are"} in the making.`].filter(Boolean).join(" ");
  const state = next ? "look" : "good", brief = next ? `${making.length} in the making` : `${setUp.length} set up`;
  // Only its members, an owner and an auditor may read a project (assertVisible in src/a4/a4Router.ts). Others get the numbers.
  if (look.sees === "counts") return { state, brief, says, facts: [{ label: "Set up", value: `${setUp.length}` }, { label: "In the making", value: `${making.length}` }, finished], steps: [seeAll, make], at: null };
  const row = ({ name, hold, stage, step }: A4ProjectRow, where = `${STAGE_PLAIN[stage as keyof typeof STAGE_PLAIN]}: ${STEP_PLAIN[step]}`) => ({ label: name, value: `${hold === 1 ? "On hold. " : ""}${where}` });
  return { state, brief, says: next ? `${says} ${next.name} waits at: ${STEP_PLAIN[next.step]}.` : says, at: null,
    facts: [...[...making.map((one) => row(one)), ...setUp.map((one) => row(one, "Set up"))].slice(0, 4), finished],
    steps: [next ? { label: "Go on with this agent", page: `./a4Project?project=${encodeURIComponent(next.project_id)}`, command: "a4 list" } : seeAll, make] };
}
