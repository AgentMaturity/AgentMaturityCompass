/**
 * Comply: which lists of rules AMC compares this agent with, and how many points they have. Which points the records answer is a check
 * of the whole record, which the page does; a card never says "answered".
 */
import { frameworkChoices, getFrameworkFamily } from "../../compliance/frameworks.js";
import { loadVerifiedComplianceMaps } from "../../compliance/complianceEngine.js";
import { verifyComplianceMapsSignature } from "../../compliance/complianceMapPublication.js";
import { many, type Answer, type Look } from "./look.js";

/** The name of a law or a standard without what stands behind it in brackets or after a dash. */
const short = (name: string): string => name.split(/ [(—–]/)[0]!;

export function readComply({ workspace, agentId }: Look): Answer {
  const begin = { label: "Begin the list", run: "comply", command: "compliance init", page: "./compliance" } as const;
  const missing = { label: "See what is missing", page: `./compliance?agent=${encodeURIComponent(agentId)}&framework=EU_AI_ACT`, command: `compliance report --agent ${agentId} --framework EU_AI_ACT` };
  const list = verifyComplianceMapsSignature(workspace);
  if (!list.signatureExists) return { state: "empty", brief: "Not begun yet", says: "AMC can compare what your agent did with lists of rules, for example the EU AI Act. This is no legal advice.", facts: [], steps: [begin], at: null };
  if (!list.valid) return { state: "look", brief: "List was changed", says: "The list of rules does not pass its check, so AMC counts nothing with it. An owner has to look at it.", facts: [], steps: [{ label: "Open the page", page: "./compliance", command: "compliance verify" }], at: null };
  const points = loadVerifiedComplianceMaps(workspace).complianceMaps.mappings;
  const lists = frameworkChoices().flatMap((id) => { const own = points.filter(({ framework }) => framework === id); return own.length === 0 ? [] : [{ id, name: short(getFrameworkFamily(id).displayName), own }]; });
  const first = lists.find(({ id }) => id === "EU_AI_ACT"), shown = [...(first === undefined ? [] : [first]), ...lists.filter((one) => one !== first)].slice(0, 4);
  return { state: "look", brief: many(lists.length, "list"), at: null,
    says: `AMC compares this agent with ${many(lists.length, "list")} of rules. The page shows which of the ${points.length} points your records answer. This is no legal advice.`,
    facts: [...shown.map(({ name, own }) => ({ label: name, value: many(own.length, "point") })), ...(lists.length > shown.length ? [{ label: "More lists", value: `${lists.length - shown.length}` }] : [])],
    steps: [missing] };
}
