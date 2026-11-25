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
 * Every change is written by a person signed in as OWNER (never in agent mode or under an AI-agent marker) as a strictly
 * admitted, anti-rollback-marked row (src/evolve/evolveRows.ts). Limit (same-user): a process with this OS user's access
 * to the workspace keys and AMC home can write such rows and marks itself.
 */
import { createPublicKey } from "node:crypto";
import { resolve } from "node:path";
import { assertVersionApprovalPerson } from "../approvals/nativeUpdateGrant.js";
import { fixtureManifest, loadEvalSuite, type LoadedSuite } from "../eval/suiteLoader.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { TestNumbers } from "./evolveVerdict.js";
import { anchorOf, appendEvolveRow, evolveRows, PROPOSED_AUDIT, recordRefusal, TRUST_AUDIT, type Anchor } from "./evolveRows.js";

const MAX_KEY_BYTES = 16 * 1024;

type TrustKind = TrustEntry["kind"];

/**
 * A public key's fingerprint: the SHA-256 of its DER encoding, so PEM whitespace does not change it. Throws on anything but an Ed25519 public key.
 * It lives here, not in evolveBundle, so the version review path reads trust without reaching the evaluator's judge (H2X-28).
 */
export function evaluatorKeyFingerprint(pem: string): string {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("an evaluator key is an Ed25519 public key in PEM form");
  return sha256Hex(key.export({ type: "spki", format: "der" }));
}

/** The pin of a suite: its file bytes and the bytes and modes of every fixture, grader-only file and labelled set. Here for the same reason. */
export function suitePin(loaded: LoadedSuite): string {
  return sha256Hex(canonicalize({ suite: loaded.suiteSha256, fixtures: fixtureManifest(loaded, "fixtures"), graderFixtures: fixtureManifest(loaded, "graderFixtures"),
    labels: [...loaded.labelSets.entries()].map(([path, set]) => [path, set.sha256, set.signature === null ? null : sha256Hex(set.signature)]).sort() }));
}
export interface TrustEntry { readonly kind: "evaluator-key" | "safety-suite"; readonly id: string; readonly value: string; readonly addedBy: string; readonly at: number }

/** What one proposal recorded: the links `propose` checked, and the test digests it spent here. */
export interface ProposalRecord {
  readonly loopId: string;
  readonly agentId: string;
  readonly receiptDigest: string;
  readonly evaluatorKey: string;
  readonly note: string;
  readonly isolation: string;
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

/** One read of the admitted evolve rows: the current pins, the proposals, whether this machine can check rollback, and what was ignored. */
export function evolveState(workspace: string): { keys: ReadonlyMap<string, TrustEntry>; suites: ReadonlyMap<string, TrustEntry>; proposals: ProposalRecord[]; anchor: Anchor; ignored: string[] } {
  const { rows, ignored } = evolveRows(workspace);
  const sets = { "evaluator-key": new Map<string, TrustEntry>(), "safety-suite": new Map<string, TrustEntry>() };
  for (const { meta } of rows.filter((row) => row.auditType === TRUST_AUDIT)) {
    const kind = meta.kind as TrustKind, id = String(meta.id);
    if (meta.change === "remove") sets[kind].delete(id);
    else sets[kind].set(id, { kind, id, value: String(meta.value), addedBy: String(meta.actor), at: Number(meta.at) });
  }
  return { keys: sets["evaluator-key"], suites: sets["safety-suite"], proposals: rows.filter((row) => row.auditType === PROPOSED_AUDIT).map((row) => row.meta as unknown as ProposalRecord),
    anchor: anchorOf(workspace, rows), ignored };
}

/** Every admitted proposal in this workspace, oldest first. */
export const proposals = (workspace: string): ProposalRecord[] => evolveState(workspace).proposals;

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
export function changeTrust(workspace: string, sessionTokenFile: string, change: TrustChange, options: { acceptUnanchored?: boolean } = {}): string {
  let actor: string | null = null;
  try {
    actor = ownerActor(workspace, sessionTokenFile, change.change === "add" ? "Pinning an evolve trust entry" : "Removing an evolve trust entry");
    return applyTrustChange(workspace, actor, change, options);
  } catch (error) {
    recordRefusal(workspace, { command: `evolve trust ${change.change}`, loopId: null, actor, error });
    throw error;
  }
}

function applyTrustChange(workspace: string, actor: string, change: TrustChange, options: { acceptUnanchored?: boolean }): string {
  const state = evolveState(workspace), current = change.kind === "evaluator-key" ? state.keys : state.suites;
  if (change.change === "remove") {
    if (!current.has(change.id)) throw new Error(`no ${change.kind} is pinned under ${change.id}; amc evolve trust list shows what is`);
    appendEvolveRow(workspace, { auditType: TRUST_AUDIT, change: "remove", kind: change.kind, id: change.id, value: null, actor }, options);
    return change.id;
  }
  const entry = entryOf(change.kind, change.file);
  appendEvolveRow(workspace, { auditType: TRUST_AUDIT, change: "add", kind: change.kind, id: entry.id, value: entry.value, actor }, options);
  return entry.id;
}

export function recordProposal(workspace: string, record: ProposalRecord, options: { acceptUnanchored?: boolean } = {}): void {
  appendEvolveRow(workspace, { ...record, auditType: PROPOSED_AUDIT }, options);
}
