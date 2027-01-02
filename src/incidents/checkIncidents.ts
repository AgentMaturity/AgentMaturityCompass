/**
 * A check of the records that fails warns by itself. Each cause has one signed incident: the first failing check opens
 * it, the next ones add nothing, and the first check that passes again closes it. A check that could not be made in full
 * does neither. A connected channel hears about both.
 *
 * Whoever can write into the store can also put rows there. So only an incident that AMC signed counts as open, and any
 * row that closes one counts as its end. A planted row can make AMC warn twice; it cannot keep AMC quiet.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordActionIncidents } from "../actions/actionRecovery.js";
import type { TrustFlags } from "../cli-trust-flags.js";
import { signHexDigest } from "../crypto/keys.js";
import { connectorMessagesQueued, incidentTransitionDigest, tellWebhooks } from "../integrations/connectorPublication.js";
import { getPurposeKeyHistory, getSigningKey } from "../keys/signingKeys.js";
import { openLedger, type VerifyResult } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { LEDGER_UNANCHORED_MESSAGE } from "../ledger/ledgerVerification.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { commandUpdateRefusal } from "../setup/updateNotice.js";
import { isKeyRefused } from "../trust/signatureCheck.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { vaultStatus } from "../vault/vault.js";
import type { VerifyAllCheck, VerifyAllReport } from "../verify/verifyAll.js";
import { createIncidentStore, incidentIsAuthentic } from "./incidentStore.js";
import type { IncidentState, IncidentTransition } from "./incidentTypes.js";

/** What one check says about one cause. `check` is the name of its row in `amc verify all`. */
export interface CheckResult { check: string; result: "failed" | "passed" | "unknown"; detail: string }
/** A check that failed and has not passed since. `sentence` says what failed and what to do. */
export interface OpenCheck { incidentId: string; check: string; sentence: string; since: number }
/** The ids of the incidents this call opened and closed. `notWritten` says in a sentence why it could not write. */
export interface NotedChecks { opened: string[]; closed: string[]; notWritten: string | null }

/** The incident table wants an agent; `amc incident list` shows this one when nobody names another. */
const AGENT = "default";
/** Begins the `triggerId` of every incident about a check; the name of the check follows. */
export const CHECK_CAUSE = "record_check:";
const RECORDS = "ledger-hash-chain", RECORDER_KEY = "ledger-trust-root";
const TITLES: Readonly<Record<string, string>> = {
  [RECORDS]: "A check of the signed records and files failed.",
  [RECORDER_KEY]: "The key that signs the records was not accepted."
};
/** How a check of the records begins its finding about a key that is not the expected one (ledgerVerification.ts). */
const OTHER_KEY = "trust root: ";
/** What a set of causes is about: whose incidents they are, how their causes begin, and the words for people. */
export interface CauseSet { readonly agent: string; readonly prefix: string; readonly titles: Readonly<Record<string, string>>; readonly next: string; readonly over: string }
const RECORD_CHECKS: CauseSet = { agent: AGENT, prefix: CHECK_CAUSE, titles: TITLES, next: "Run amc verify all to see what is wrong.", over: "The check passed again." };
const CLOSED: ReadonlySet<IncidentState> = new Set(["RESOLVED", "POSTMORTEM"]);

/** False when nobody compared where the records end: then a pass says nothing about records that were cut off. */
const endIsKnown = (end: VerifyResult["headAnchor"]): boolean => end === undefined || end.status === "matched" || end.status === "unsupported-backend";

type Row = Pick<VerifyAllCheck, "id" | "status" | "details">;

/** The two rows of `amc verify all` that a check of the records alone can fill, filled as verifyAll fills them. */
function rowsOf(verified: VerifyResult): Row[] {
  const { errors, trustRoot } = verified, monitor = trustRoot.monitorAdmission;
  return [
    { id: RECORDS, status: errors.length > 0 ? "FAIL" : verified.ok && !verified.payloadsNotEvaluated?.length ? "PASS" : "SKIP", details: errors },
    { id: RECORDER_KEY, status: trustRoot.anchored ? "PASS" : "FAIL",
      details: [monitor && isKeyRefused(monitor) ? `monitor key ${monitor.status}: ${monitor.detail ?? ""}` : LEDGER_UNANCHORED_MESSAGE] }
  ];
}

/**
 * What a check says about each cause. FAIL is failed and PASS is passed. Everything else is unknown: a thing that is gone
 * is not repaired. In a new workspace nobody has pinned the recorder's key yet, which is no damage. A key that is not the
 * expected one is a cause of its own, although a check of the records reports it among its findings.
 */
export function checkResults(verified: VerifyAllReport | VerifyResult): CheckResult[] {
  const all: readonly Row[] = "checks" in verified ? verified.checks : rowsOf(verified);
  const otherKey = all.find((row) => row.id === RECORDS && row.status === "FAIL")?.details.find((line) => line.startsWith(OTHER_KEY));
  return [...new Set(all.map((row) => row.id))].map((check) => {
    const rows = all.filter((row) => row.id === check);
    const findings = rows.filter((row) => row.status === "FAIL").flatMap((row) => row.details.length > 0 ? row.details : [""])
      .filter((line) => line !== LEDGER_UNANCHORED_MESSAGE && !(check === RECORDS && line.startsWith(OTHER_KEY)));
    const finding = findings[0] ?? (check === RECORDER_KEY ? otherKey : undefined);
    const passed = rows.every((row) => row.status === "PASS") && (check !== RECORDS || endIsKnown(verified.headAnchor));
    return { check, result: finding !== undefined ? "failed" : passed ? "passed" : "unknown", detail: finding ?? "" };
  });
}

/** Every check that failed and has not passed since. A store that cannot be read throws. */
export function openChecks(workspace: string, about: CauseSet = RECORD_CHECKS): OpenCheck[] {
  return active(workspace, about).map(({ state: _state, ...entry }) => entry);
}

function active(workspace: string, { agent, prefix }: CauseSet): (OpenCheck & { state: IncidentState })[] {
  if (!existsSync(storePath(workspace))) return [];
  const ledger = openLedger(workspace, { readonly: true });
  try {
    if (!hasTable(ledger.db, "incidents")) return [];
    const store = createIncidentStore(ledger.db), keys = getPurposeKeyHistory(workspace, "ledger-row");
    const signed = store.getIncidentsByAgent(agent).filter((row) => row.triggerId.startsWith(prefix) && incidentIsAuthentic(workspace, row, keys));
    const states = store.getLatestIncidentStates(signed.map((row) => row.incidentId));
    return signed.map((row) => ({ incidentId: row.incidentId, check: row.triggerId.slice(prefix.length), sentence: row.description, since: row.createdTs,
      state: states.get(row.incidentId) ?? row.state })).filter((entry) => !CLOSED.has(entry.state));
  } finally { ledger.close(); }
}

const storePath = (workspace: string): string => join(workspace, ".amc", "evidence.sqlite");

/** Which rows change the list: a cause that is new in it, and a cause that is gone. */
function changes(rows: readonly CheckResult[], open: ReturnType<typeof active>) {
  return { failed: rows.filter((row) => row.result === "failed" && !open.some((entry) => entry.check === row.check)),
    over: open.filter((entry) => rows.some((row) => row.check === entry.check && row.result === "passed")) };
}

/** Brings the list of problems up to date with one check. Never throws and never asks for a passphrase. */
export function noteChecks(workspace: string, rows: readonly CheckResult[], about: CauseSet = RECORD_CHECKS): NotedChecks {
  const refused = (why: string): NotedChecks => ({ opened: [], closed: [], notWritten: `AMC could not update the list of problems, because ${why}.` });
  try {
    const { failed, over } = changes(rows, active(workspace, about));
    if (failed.length + over.length === 0) return { opened: [], closed: [], notWritten: null };
    const refusal = commandUpdateRefusal(workspace);
    if (refusal) return { opened: [], closed: [], notWritten: refusal };
    if (!existsSync(storePath(workspace))) return refused("the store of the records is missing");
    if (process.env.AMC_NO_SIGN === "1") return refused("AMC runs without signing here");
    const key = getSigningKey(workspace, "ledger-row");
    // No database transaction around it: inside one, a connected channel hears nothing (connectorPublication.ts).
    return withControlFileLock({ root: join(workspace, ".amc"), name: "check-incidents", operation: () => {
      const now = changes(rows, active(workspace, about));
      return { opened: now.failed.flatMap((row) => open(workspace, row, about)), closed: close(workspace, now.over, key, about), notWritten: null };
    } });
  } catch {
    return refused(vaultStatus(workspace).unlocked ? "it could not read or write the store of the records" : "the vault is locked");
  }
}

const titleOf = (check: string, titles: CauseSet["titles"]): string => titles[check] ?? `A check failed: ${check.replaceAll("-", " ")}.`;

function open(workspace: string, { check, detail }: CheckResult, { agent, prefix, titles, next }: CauseSet): string[] {
  const title = titleOf(check, titles), finding = oneLineText(detail, 512).replace(/[.\s]+$/, "");
  const ids = recordActionIncidents(workspace, [agent], { title, description: `${title}${finding ? ` ${finding}.` : ""} ${next}`, triggerId: `${prefix}${check}` });
  for (const id of ids) tellWebhooks(workspace, agent, "INCIDENT_CREATED", `${title} ${next}`, id);
  return ids;
}

function close(workspace: string, over: ReturnType<typeof active>, key: string, about: CauseSet): string[] {
  if (over.length === 0) return [];
  const ledger = openLedger(workspace);
  try {
    const store = createIncidentStore(ledger.db);
    return over.map(({ incidentId, check, state }) => {
      const end: IncidentTransition = { transitionId: `itr_${randomUUID().replaceAll("-", "")}`, incidentId, fromState: state, toState: "RESOLVED",
        reason: about.over, ts: Date.now(), signature: "" };
      store.insertIncidentTransition({ ...end, signature: signHexDigest(incidentTransitionDigest(end), key) });
      tellWebhooks(workspace, about.agent, "INCIDENT_CLOSED", `${titleOf(check, about.titles)} ${end.reason}`, incidentId);
      return incidentId;
    });
  } finally { ledger.close(); }
}

/** For the commands that check: notes the result and ends when a connected channel has its message. It changes no result. */
export async function noteVerification(workspace: string, verified: VerifyAllReport | VerifyResult, flags: TrustFlags): Promise<void> {
  // A run that was told to accept less could close an entry whose cause is still there.
  if (flags.allowUnanchored || flags.allowUnpinned || flags.acceptQuarantined || flags.acceptUnanchoredQuarantine || flags.acceptErasure) return;
  const { notWritten } = noteChecks(workspace, checkResults(verified).map((row) => row.check === RECORDER_KEY ? aboutTheKey(row, flags) : row));
  if (notWritten !== null) process.stderr.write(`${notWritten}\n`);
  await connectorMessagesQueued();
}

/** What a run says about the recorder's key when the person named on the command line what to trust. */
function aboutTheKey(row: CheckResult, { expectMonitor, trustList, trustRoot }: TrustFlags): CheckResult {
  // Another list than the one of this computer could leave out that the key was withdrawn.
  if (trustList !== undefined || trustRoot !== undefined) return { ...row, result: "unknown" };
  return expectMonitor !== undefined && row.result === "unknown" ? { ...row, result: "failed", detail: "It is not the key named with --expect-monitor" } : row;
}
