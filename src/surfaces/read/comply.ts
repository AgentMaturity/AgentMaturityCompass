/**
 * Comply: which lists of rules are filled in, and for how many points this folder holds records of the right kind. Whether such a record
 * answers its point is a check of the whole record, which the page does; a card never says "answered".
 */
import { frameworkChoices, getFrameworkFamily } from "../../compliance/frameworks.js";
import { loadVerifiedComplianceMaps } from "../../compliance/complianceEngine.js";
import { verifyComplianceMapsSignature } from "../../compliance/complianceMapPublication.js";
import { many, type Answer, type Look } from "./look.js";

/** The name of a law or a standard without what stands behind it in brackets or after a dash. */
const short = (name: string): string => name.split(/ [(—–]/)[0]!;

export function readComply(look: Look): Answer {
  const { workspace, agentId } = look, begin = { label: "Begin the list", run: "comply", command: "compliance init", page: "./compliance" } as const;
  const missing = { label: "See what is missing", page: `./compliance?agent=${encodeURIComponent(agentId)}&framework=EU_AI_ACT`, command: `compliance report --agent ${agentId}` };
  const list = verifyComplianceMapsSignature(workspace);
  if (!list.signatureExists) return { state: "empty", brief: "Not begun yet", says: "AMC can fill in lists of rules, for example the EU AI Act, and compare them with what your agent did. This is no legal advice.", facts: [], steps: [begin], at: null };
  if (!list.valid) return { state: "look", brief: "List was changed", says: "The list of rules does not pass its check, so AMC counts nothing with it. An owner has to look at it.", facts: [], steps: [{ label: "Open the page", page: "./compliance", command: "compliance verify" }], at: null };
  const points = loadVerifiedComplianceMaps(workspace).complianceMaps.mappings, kinds = look.kinds() ?? new Set<string>();
  const held = (one: typeof points[number]): boolean => one.evidenceRequirements.some((need) => need.type === "requires_evidence_event" && need.eventTypes.some((type) => kinds.has(type)));
  const lists = frameworkChoices().flatMap((id) => { const own = points.filter(({ framework }) => framework === id); return own.length === 0 ? [] : [{ id, name: short(getFrameworkFamily(id).displayName), own }]; });
  const first = lists.find(({ id }) => id === "EU_AI_ACT"), shown = [...(first === undefined ? [] : [first]), ...lists.filter((one) => one !== first)].slice(0, 4);
  return { state: "look", brief: many(lists.length, "list"), at: null,
    says: `${many(lists.length, "list")} of rules with ${points.length} points ${lists.length === 1 ? "is" : "are"} filled in. The page shows which points your records answer. This is no legal advice.`,
    facts: [...shown.map(({ name, own }) => ({ label: name, value: `Records for ${own.filter(held).length} of ${own.length} points` })), ...(lists.length > shown.length ? [{ label: "More lists", value: `${lists.length - shown.length}` }] : [])],
    steps: [missing] };
}
