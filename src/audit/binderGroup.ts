import { listTrustedRuns } from "../governor/runTrust.js";
import { loadVerifiedLatestOrgScorecard, findNodeScorecard } from "../org/orgScorecard.js";
import type { OrgConfig } from "../org/orgSchema.js";
import { nodeAgentIds, nodeMembershipDigest } from "../org/orgStore.js";
import { sha256Hex } from "../utils/hash.js";
import type { TransparencyEntry } from "../transparency/logSchema.js";
import type { AuditWindow } from "./binderCollector.js";

/** A group score belongs to the signed membership used when it was calculated.
 * The signed history also distinguishes the latest recorded scorecard from an older copy. */
export function groupMeasurement({ workspace, scope, start, through }: AuditWindow, config: OrgConfig | null,
  entries: readonly TransparencyEntry[]) {
  if (!config || scope.type === "AGENT") return null;
  const id = scope.type === "WORKSPACE" ? config.nodes.find(node => node.type === "ENTERPRISE")?.id : scope.id;
  if (!id) return null;
  const members = nodeAgentIds(config, id);
  if (!members.length) return null;
  const { scorecard } = loadVerifiedLatestOrgScorecard(workspace);
  if (!scorecard?.configTrusted || scorecard.enterpriseId !== config.enterpriseId ||
      scorecard.computedAt < start || scorecard.computedAt > through) return null;
  const recorded = entries.filter(entry => entry.type === "ORG_SCORECARD_RECORDED" && entry.agentId === "org" && entry.ts <= through).at(-1);
  if (!recorded || recorded.artifact.id !== String(scorecard.computedAt)
      || recorded.artifact.sha256 !== sha256Hex(Buffer.from(JSON.stringify(scorecard)))) return null;
  const node = findNodeScorecard(scorecard, id);
  if (!node || node.membershipSha256 !== nodeMembershipDigest(config, id) || !node.runRefs.length ||
      members.length !== node.agentIds.length || members.some((agent, index) => agent !== node.agentIds[index])) return null;
  const times = node.diagnosticTimes;
  if (!times || !Number.isSafeInteger(times.earliest) || !Number.isSafeInteger(times.latest) ||
      times.earliest < start || times.latest < times.earliest || times.latest > scorecard.computedAt) return null;
  return { node, latestRunTs: times.latest, digest: recorded.artifact.sha256 };
}

export function windowMeasurement({workspace,scope,start,through}:AuditWindow):{
  run: ReturnType<typeof listTrustedRuns>[number]|null; refusal:string|null
} {
  try {
    const run = listTrustedRuns(workspace,scope.id).find(row => row.ts>=start && row.ts<=through);
    return {run:run ?? null,refusal:run ? null : "no verified assessment in this period"};
  } catch { return {run:null,refusal:"the assessment history could not be verified"}; }
}
