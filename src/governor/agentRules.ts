/**
 * The stricter rules of one agent. The rules of the workspace hold for every agent. An owner can make them stricter for one
 * of them: a kind of action asks first or never runs, fewer actions a day, one folder. Nothing in this file can allow
 * anything: "on its own" cannot even be written down, it is the absence of a line.
 *
 * The file is signed, and each save adds one signed row that names its digest. So AMC notices a changed, unsigned, foreign,
 * removed or older file, and a save that stopped half-way. Nothing runs for the agent then, until an owner saves again.
 * Without the whole store of the signed rows nobody can say what an owner saved, so nothing runs for any agent.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import YAML from "yaml";
import { z } from "zod";
import { approvalModeExemptTools } from "../approvals/approvalModes.js";
import { verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { normalizeAgentId } from "../fleet/paths.js";
import { highWaterKey, readHighWater } from "../keys/highWater.js";
import { anchoredStoreVerifier } from "../ledger/ledgerVerification.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { STORE_RECOVERY } from "../session/acceptHeadCommand.js";
import { anchoredElsewhere, headScope, readHeadMarkAt, readPathIdentity, readStoreHead, workspaceIdentity } from "../session/ledgerHeadAnchor.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { ACTION_CLASSES } from "./actionCatalog.js";
import type { GovernorDecision } from "./actionPolicyEngine.js";
import { newestSignedRow } from "./newestSignedRow.js";

const kind = z.enum(ACTION_CLASSES as [ActionClass, ...ActionClass[]]);
export const agentRulesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  agentId: z.string().min(1),
  savedBy: z.string().min(1),
  actions: z.partialRecord(kind, z.enum(["ASK_FIRST", "NEVER"])),
  /** How many a day. The lower of this number and the limit of the workspace holds. */
  dailyLimits: z.partialRecord(kind.exclude(["READ_ONLY"]), z.number().int().min(1)),
  /** One folder inside the workspace, relative to it. */
  folder: z.string().min(1).nullable(),
});
export type AgentRules = z.infer<typeof agentRulesSchema>;

export type AgentRulesState =
  | { readonly state: "none"; readonly digest: null }
  | { readonly state: "signed"; readonly digest: string; readonly rules: AgentRules }
  /** `digest`: of the file as it stands there, or null when there is none to read. */
  | { readonly state: "refused"; readonly digest: string | null; readonly reason: string };

export const AGENT_RULES_SAVED = "AGENT_RULES_SAVED";
/** Capital letters and spaces lead to the same file. Throws when nothing of the name is left. */
export const agentRulesPath = (workspace: string, agentId: string): string => join(workspace, ".amc", "agent-rules", `${normalizeAgentId(agentId)}.yaml`);

const sidecar = z.object({ digestSha256: z.string(), signature: z.string().min(1), signer: z.literal("auditor") });
const savedRow = z.object({ source: z.literal("ops"), subjectId: z.string() });
const storePath = (workspace: string): string => join(workspace, ".amc", "evidence.sqlite");

export const agentRulesKey = (scope: string, agentId: string): string => highWaterKey("agent-rules", `${scope}:${agentId}`);

type StoreFault = "missing" | "not complete" | "not readable";
type StoreCheck = { fault: StoreFault | null; scopes: string[] };

function lostRows(workspace: string, scope: string, identity: string): boolean {
  const { mark } = readHeadMarkAt(scope, "sqlite", identity);
  return mark !== null && mark.sequence > 0 && readStoreHead(workspace, "sqlite", mark.sequence).atMark !== mark.sha256;
}

/** Use the throwing anchor readers. An unavailable index or identity must never look like an empty one. */
export function checkAgentRulesStore(workspace: string, saving = false): StoreCheck {
  try {
    const here = headScope(workspace), scopes = [here], anchored = readPathIdentity(workspace);
    if (!existsSync(storePath(workspace))) {
      return { fault: anchored || existsSync(join(workspace, ".amc", "keys", "auditor_ed25519.pub")) ? "missing" : null, scopes };
    }
    const identity = workspaceIdentity(workspace);
    if ((anchored && anchored.sha256 !== identity) || lostRows(workspace, here, identity)) {
      return { fault: "not complete", scopes };
    }
    for (const other of anchoredElsewhere(workspace, anchored ? anchoredStoreVerifier() : undefined)) {
      // A copy must first be split from a live original. A move must first anchor this path.
      if (saving && !anchored) return { fault: "not complete", scopes };
      if (lostRows(workspace, other.scope, other.identity)) return { fault: "not complete", scopes };
      scopes.push(other.scope);
    }
    return { fault: null, scopes };
  } catch { return { fault: "not readable", scopes: [] }; }
}

/** The digest an owner signed last for this agent, or null when nobody ever saved rules for it. */
function savedLast(workspace: string, agentId: string): string | null {
  if (!existsSync(storePath(workspace))) return null;
  const row = newestSignedRow(workspace, AGENT_RULES_SAVED, agentId);
  return row === null ? null : savedRow.parse(JSON.parse(row.meta_json)).subjectId;
}

/** Read at every call, each file once: the bytes checked are the bytes applied. Never throws. */
export function readAgentRules(workspace: string, agentIdInput: string): AgentRulesState {
  let digest: string | null = null;
  const refused = (why: string): AgentRulesState => ({ state: "refused", digest, reason: `AMC could not check the rules of this agent: ${why}. An owner has to save them again.` });
  const store = (fault: string): AgentRulesState => ({ state: "refused", digest, reason: `AMC cannot check the rules of this agent. Its store is ${fault}. Run amc verify all to see what is wrong.${fault === "not complete" ? " " + STORE_RECOVERY : ""}` });
  try {
    const agentId = normalizeAgentId(agentIdInput), path = agentRulesPath(workspace, agentId), pair = captureOrgPairs([path]);
    const body = orgPairBytes(pair, path), signature = orgPairBytes(pair, `${path}.sig`);
    if (body !== null) digest = sha256Hex(body);
    const { fault, scopes } = checkAgentRulesStore(workspace);
    if (fault !== null) return store(fault);
    let mismatch = false;
    try {
      mismatch = scopes.some(scope => {
        const mark = readHighWater(agentRulesKey(scope, agentId));
        return mark !== null && mark.sha256 !== digest;
      });
    } catch { return store("not readable"); }
    const saved = savedLast(workspace, agentId);
    if (body === null) return !mismatch && saved === null && signature === null ? { state: "none", digest: null } : refused("the file is gone");
    if (signature === null) return refused("the file has no signature");
    const signed = sidecar.parse(JSON.parse(signature.toString("utf8")));
    if (signed.digestSha256 !== digest) return refused("the file was changed after an owner signed it");
    if (!verifyRawConfigSignature(workspace, signed.digestSha256, signed.signature)) return refused("the signature is not one of this workspace");
    if (mismatch) return refused("the file does not match the last save on this computer");
    if (saved !== digest) return refused("the file is not the one an owner saved last");
    const rules = agentRulesSchema.parse(YAML.parse(body.toString("utf8")));
    return rules.agentId === agentId ? { state: "signed", digest: signed.digestSha256, rules } : refused("the file belongs to another agent");
  } catch (error) { return error instanceof Database.SqliteError ? store("not readable") : refused("the file or its signed record is not readable"); }
}

export interface AgentCallFacts { readonly workspace: string; readonly agentId: string; readonly toolName: string; readonly actionClass: ActionClass }

/** Why nothing at all runs for the agent, also no question to an AI company, or null. */
export const stopOf = (own: AgentRulesState): string | null => own.state === "refused" ? `Nothing runs for this agent. ${own.reason}` : null;
/** Why this kind of action never runs for the agent, or null. */
export const refusalOf = (own: AgentRulesState, actionClass: ActionClass): string | null => stopOf(own)
  ?? (own.state === "signed" && own.rules.actions[actionClass] === "NEVER" ? `The rules of this agent say never to this kind of action (${actionClass}).` : null);
/** Why a person says yes first, or null. Rules that AMC cannot check are such a reason too. */
export const questionOf = (own: AgentRulesState, actionClass: ActionClass): string | null => own.state === "refused" ? own.reason
  : own.state === "signed" && own.rules.actions[actionClass] === "ASK_FIRST" ? `The rules of this agent ask a person before each action of this kind (${actionClass}).` : null;

/** Why a person says yes to this call first, by the agent's own rules, or null. */
export function agentRulesNeedPerson({ workspace, agentId, toolName, actionClass }: AgentCallFacts): string | null {
  const own = readAgentRules(workspace, agentId);
  // Nobody is asked whether the agent may ask a person, as in the approval mode that asks about everything else.
  return own.state === "signed" && approvalModeExemptTools("untrusted").includes(toolName) ? null : questionOf(own, actionClass);
}

/** The rule a question is raised under: at least one person has to say yes when the agent's own rules ask for a person. */
export function agentApprovalRule<R extends { readonly requiredApprovals: number }>(call: AgentCallFacts, rule: R): R {
  return rule.requiredApprovals > 0 || agentRulesNeedPerson(call) === null ? rule : { ...rule, requiredApprovals: 1 };
}

/** A governor's decision under the agent's own rules too, for everybody who asks beforehand what this agent may do. `usedUp`: why none is left today. Never widens. */
export function underAgentRules(decision: GovernorDecision, own: AgentRulesState, { actionClass, approvedByPerson, usedUp = null }: { readonly actionClass: ActionClass; readonly approvedByPerson?: boolean; readonly usedUp?: string | null }): GovernorDecision {
  const never = refusalOf(own, actionClass) ?? usedUp, first = approvedByPerson === true ? null : questionOf(own, actionClass);
  if (never !== null) return { ...decision, allowed: false, effectiveMode: "SIMULATE", reasons: [never] };
  return first === null ? decision : { ...decision, effectiveMode: "SIMULATE", reasons: [first, ...decision.reasons], requiredApprovals: [first, ...decision.requiredApprovals] };
}
