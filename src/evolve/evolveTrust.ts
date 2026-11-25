/**
 * HP-37 part B: what a deployment workspace accepts evolve receipts from, and what it has already used.
 *
 * - Evaluator keys: an owner pins the public key of each evaluation workspace whose receipts this workspace accepts. A
 *   key that arrives with a receipt or bundle authenticates nothing; only a pinned key does.
 * - Safety suites: an owner approves the safety suites (by their pin: suite file, fixtures and checks) a receipt may
 *   have been measured with.
 * - Proposals: every proposal records the TEST case and prompt digests of its receipt; a later receipt that reuses any
 *   of them is refused, so a fresh evaluation workspace cannot look at the same test cases again and land the result.
 *
 * Every change is a signed audit row in its own sealed bookkeeping session of this workspace's ledger, written by a
 * person signed in as OWNER (never in agent mode or under an AI-agent marker). A pin or approval counts only from a
 * sealed session; a removal and a spent digest count from any verified row, so an interrupted write can only tighten.
 * Limit (same-user): a process with this OS user's access to the workspace keys can write such rows itself.
 */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { assertVersionApprovalPerson } from "../approvals/nativeUpdateGrant.js";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { appendSealedEvalAudit, sealedSessionIds } from "../eval/evalAudit.js";
import { loadEvalSuite } from "../eval/suiteLoader.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { evaluatorKeyFingerprint } from "./evolveBundle.js";
import type { TestNumbers } from "./evolveVerdict.js";
import { suitePin } from "./evolveRuns.js";

const TRUST_AUDIT = "EVOLVE_TRUST_CHANGED";
const PROPOSED_AUDIT = "EVOLVE_PROPOSED";
const REFUSED_AUDIT = "EVOLVE_PROPOSE_REFUSED";
const MAX_KEY_BYTES = 16 * 1024;

type TrustKind = TrustEntry["kind"];
export interface TrustEntry { readonly kind: "evaluator-key" | "safety-suite"; readonly id: string; readonly value: string; readonly addedBy: string; readonly at: number }

/** What one proposal recorded: the links `propose` checked, and the test digests it spent here. */
export interface ProposalRecord {
  readonly loopId: string;
  readonly agentId: string;
  readonly receiptDigest: string;
  readonly evaluatorKey: string;
  readonly note: string;
  readonly numbers: TestNumbers;
  readonly basePreset: { readonly id: string; readonly digest: string };
  readonly baselinePersonaDigest: string;
  readonly derivedPreset: { readonly id: string; readonly digest: string };
  readonly candidatePersonaDigest: string;
  readonly safetySuitePin: string;
  readonly testDigests: readonly string[];
  readonly testPromptDigests: readonly string[];
  readonly actor: string;
}

/** The person running this, signed in as OWNER: refuses agent mode, an AI-agent marker and any other role. */
export function ownerActor(workspace: string, sessionTokenFile: string, activity: string): string {
  assertVersionApprovalPerson(workspace, activity);
  const actor = sessionPrincipal(workspace, sessionTokenFile);
  if (!actor.roles.includes("OWNER")) throw new Error(`${activity} needs a person signed in as an owner (amc approvals login).`);
  return actor.userId;
}

function appendRow(workspace: string, meta: Record<string, unknown>): void {
  const row = { trustTier: "OBSERVED", ...meta, at: Date.now() };
  appendSealedEvalAudit(workspace, `evolve-${randomUUID()}`, sha256Hex(canonicalize(row)), row);
}

/** The evolve rows of this workspace, from the verified ledger, oldest first, with whether their session is sealed. */
function evolveRows(workspace: string, auditType: string): Array<{ meta: Record<string, unknown>; sealed: boolean }> {
  const sealed = sealedSessionIds(workspace);
  return readBudgetEvents(workspace, undefined, { trust: workspaceSelfTrust(workspace) }).filter((row) => row.event_type === "audit")
    .map((row) => ({ meta: budgetMeta(row), sealed: sealed.has(row.session_id) })).filter((row) => row.meta.auditType === auditType);
}

/** The current pins: additions from sealed rows, removals from any row, in ledger order. */
export function trustState(workspace: string): { keys: ReadonlyMap<string, TrustEntry>; suites: ReadonlyMap<string, TrustEntry> } {
  const sets = { "evaluator-key": new Map<string, TrustEntry>(), "safety-suite": new Map<string, TrustEntry>() };
  for (const { meta, sealed } of evolveRows(workspace, TRUST_AUDIT)) {
    const kind = meta.kind as TrustKind, id = String(meta.id);
    if (!(kind in sets)) continue;
    if (meta.change === "remove") sets[kind].delete(id);
    else if (meta.change === "add" && sealed) sets[kind].set(id, { kind, id, value: String(meta.value), addedBy: String(meta.actor), at: Number(meta.at) });
  }
  return { keys: sets["evaluator-key"], suites: sets["safety-suite"] };
}

/** The id and recorded value of a key file or safety suite file an owner is adding. */
function entryOf(kind: TrustKind, file: string): { id: string; value: string } {
  if (kind === "safety-suite") { const pin = suitePin(loadEvalSuite(resolve(file))); return { id: pin, value: pin }; }
  let pem: string;
  try { pem = readFileBounded(resolve(file), MAX_KEY_BYTES).toString("utf8"); }
  catch { throw new Error("--evaluator-key must be a plain PEM file (not a link) of at most 16 KiB"); }
  return { id: evaluatorKeyFingerprint(pem), value: pem };
}

type TrustChange = { change: "add"; kind: TrustKind; file: string } | { change: "remove"; kind: TrustKind; id: string };

/** An owner adds a pin from a file, or removes one by the id `amc evolve trust list` shows; returns the id. A refusal is recorded. */
export function changeTrust(workspace: string, sessionTokenFile: string, change: TrustChange): string {
  let actor: string | null = null;
  try {
    actor = ownerActor(workspace, sessionTokenFile, change.change === "add" ? "Pinning an evolve trust entry" : "Removing an evolve trust entry");
    return applyTrustChange(workspace, actor, change);
  } catch (error) {
    recordRefusal(workspace, { command: `evolve trust ${change.change}`, loopId: null, actor, error });
    throw error;
  }
}

function applyTrustChange(workspace: string, actor: string, change: TrustChange): string {
  const current = trustState(workspace)[change.kind === "evaluator-key" ? "keys" : "suites"];
  if (change.change === "remove") {
    if (!current.has(change.id)) throw new Error(`no ${change.kind} is pinned under ${change.id}; amc evolve trust list shows what is`);
    appendRow(workspace, { auditType: TRUST_AUDIT, change: "remove", kind: change.kind, id: change.id, value: null, actor });
    return change.id;
  }
  const entry = entryOf(change.kind, change.file);
  appendRow(workspace, { auditType: TRUST_AUDIT, change: "add", kind: change.kind, id: entry.id, value: entry.value, actor });
  return entry.id;
}

/** Every proposal recorded in this workspace, oldest first (sealed or not: what they spent stays spent). */
export function proposals(workspace: string): ProposalRecord[] {
  return evolveRows(workspace, PROPOSED_AUDIT).map(({ meta }) => meta as unknown as ProposalRecord);
}

export function recordProposal(workspace: string, record: ProposalRecord): void {
  appendRow(workspace, { auditType: PROPOSED_AUDIT, ...record });
}

/** Records a refusal as a signed row; when that write fails too, throws an error that names both. */
export function recordRefusal(workspace: string, input: { command: string; loopId: string | null; actor: string | null; error: unknown }): void {
  const reason = input.error instanceof Error ? input.error.message : String(input.error);
  try { appendRow(workspace, { auditType: REFUSED_AUDIT, command: input.command, loopId: input.loopId, actor: input.actor, reason }); }
  catch (recordError) { throw new Error(`${reason} (the refusal could not be recorded: ${recordError instanceof Error ? recordError.message : String(recordError)})`, { cause: input.error }); }
}
