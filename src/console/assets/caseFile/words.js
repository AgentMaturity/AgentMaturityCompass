// The words of a case file: what lies in it, what the check of its seal says, and why AMC did not make one.
import { clock, count, day } from "../evidence/words.js";
import { plainCode, plainErrorText } from "../plainError.js";

const some = (value) => (Array.isArray(value) ? value : []);
/** A time that AMC does not know comes as 0 or as null. */
const when = (at) => (at > 0 ? `${day(at)}, ${clock(at)}` : "Not known");

/** A section says the same when something is missing and when a check failed. The notes of AMC below it say which. */
const inOrder = (status) => (status === "OK" ? "In order" : "Not shown to be in order");
const TEST = { PASS: "Passed", FAIL: "Failed", INSUFFICIENT_EVIDENCE: "Not enough evidence" };
const CONTROL = { PASS: "Passed", FAIL: "Failed", INSUFFICIENT_EVIDENCE: "Without enough evidence" };

const checked = (names, sections) => {
  const parts = names.map(([key, name]) => ({ name, status: sections?.[key]?.status, notes: some(sections?.[key]?.notes) }));
  return { text: `${parts.filter(({ status }) => status === "OK").length} of ${parts.length} in order`,
    parts: parts.map(({ name, status, notes }) => ({ name, text: inOrder(status), notes })) };
};

/** "ACCESS_CONTROL.LEASE_SCOPING" is "Lease scoping" under the title of its family. An id of another kind stays. */
function controlName(id) {
  if (!/^[A-Z_]+\.[A-Z_]+$/.test(id)) return id;
  const words = id.split(".")[1].toLowerCase().replaceAll("_", " ").replace("ledger chain", "chain of records").replace(/\b(sso|scim|sse)\b/g, (word) => word.toUpperCase());
  return words[0].toUpperCase() + words.slice(1);
}
/** AMC gives reasons as codes or as sentences. A code helps only when a person looks closer. */
const isReasonCode = (reason) => /^[A-Z][A-Z0-9]*_[A-Z0-9_]+(:\S*)?$/.test(reason);

function controls({ families }) {
  const list = some(families);
  const sum = (key) => list.reduce((total, family) => total + (family.statusSummary?.[key] ?? 0), 0);
  const [pass, fail, open] = ["pass", "fail", "insufficient"].map(sum);
  return { title: count(pass + fail + open, "control"), text: `${pass} passed, ${fail} failed, ${open} without enough evidence`,
    parts: list.map((family) => ({ name: family.title ?? family.familyId, text: `${family.statusSummary.pass} passed, ${family.statusSummary.fail} failed, ${family.statusSummary.insufficient} open`,
      notes: some(family.controls).map((control) => `${controlName(control.controlId)}: ${CONTROL[control.status] ?? plainCode(control.status)}. ${some(control.reasons).filter((reason) => !isReasonCode(reason)).join(" ")}`.trim()),
      codes: some(family.controls).map((control) => [control.controlId, ...some(control.reasons).filter(isReasonCode)].join(" ")) })) };
}

function score({ overall, byDimensions, unknownQuestionsCount, notes }) {
  const shown = (value) => (Number.isFinite(value) ? `${value.toFixed(1)} of 5` : "Not measured");
  return { title: "The score", text: shown(overall), parts: [
    { name: "Questions still open", text: String(unknownQuestionsCount ?? "Not known"), notes: some(notes) },
    ...Object.entries(byDimensions ?? {}).map(([name, value]) => ({ name: name.replace("DIM", "Part "), text: shown(value), notes: [] }))] };
}

function attacks({ lastCert, riskAssuranceScore, topFindings, notes }) {
  return { title: "The last attack tests", text: lastCert?.status ? TEST[lastCert.status] ?? plainCode(lastCert.status) : "None recorded", parts: [
    { name: "Points", text: Number.isFinite(riskAssuranceScore) ? `${Math.round(riskAssuranceScore)} of 100` : "Not measured", notes: some(notes) },
    ...some(topFindings).map(({ category, severity }) => ({ name: plainCode(category), text: plainCode(severity), notes: [] }))] };
}

const ROUNDS = [["diagnosticCadence", "Scores"], ["forecastCadence", "Forecasts"], ["assuranceCadence", "Attack tests"], ["benchCadence", "Comparisons"]];
const rounds = (sections) => ({ title: "How often AMC checks", text: "", parts: ROUNDS.map(([key, name]) => {
  const { configuredHours, configuredDays, lastRunTs } = sections?.[key] ?? {};
  const every = configuredHours > 0 ? `Every ${count(configuredHours, "hour")}` : configuredDays > 0 ? `Every ${count(configuredDays, "day")}` : "Not set";
  return { name, text: every, notes: [`Last time: ${when(lastRunTs)}`] };
}) });

function board({ status, counts, notes }) {
  return { title: "The last test board", text: status ? plainCode(status) : "None recorded", parts: [
    ...(counts ? [{ name: count(counts.total, "check"), text: `${counts.pass} passed, ${counts.fail} failed, ${counts.notEvaluated} not run`, notes: [] }] : []),
    ...some(notes).map((name) => ({ name, text: "", notes: [] }))] };
}

const prints = (binder) => ({ title: "The list of fingerprints", text: count(some(binder.proofBindings?.includedEventProofIds).length, "record"), parts: [] });

/** A small file that was made for one request holds only what the request named. */
const restricted = (binder) => [controls(binder.sections.controls),
  { title: "Made for one request", text: binder.disclosure.requestId, parts: [{ name: "The person who signed it says that this was chosen. Look at the approval before you share it.", text: "", notes: [] }] },
  { title: "Files named in it", text: String(some(binder.disclosure.artifacts).length), parts: some(binder.disclosure.artifacts).map(({ sha256 }) => ({ name: sha256, text: "", notes: [] })) },
  prints({ proofBindings: { includedEventProofIds: binder.disclosure.proofIds } })];

/**
 * The lines under "In this file". Every line has a title, a text at its end, and parts that stand below when it is open.
 * `codes` are the ids of the controls and the reasons as the server writes them, for Pro.
 * @returns {{ title: string, text: string, parts: { name: string, text: string, notes: string[], codes?: string[] }[] }[]}
 */
export function linesOf(binder) {
  if (binder.v === 2) return restricted(binder);
  const { controls: rules, maturity, governance, modelToolGovernance, assurance, supplyChainIntegrity, recurrence, conformanceRun } = binder.sections;
  return [controls(rules), score(maturity),
    { title: "People, approvals, permissions", ...checked([["identity", "People"], ["approvals", "Approvals"], ["leases", "Permissions"]], governance) },
    { title: "AI connections, limits, answer checks", ...checked([["bridgeEnforcement", "The way to the AI"], ["providerAllowlists", "The list of allowed AI companies"], ["budgets", "Limits"],
      ["truthguard", "Answer checks"]], modelToolGovernance) },
    attacks(assurance),
    { title: "Plugins, releases, backups", ...checked([["plugins", "Plugins"], ["releases", "Releases"], ["backupsRestoreDrills", "Backups"]], supplyChainIntegrity) },
    rounds(recurrence), ...(conformanceRun ? [board(conformanceRun)] : []), prints(binder)];
}

const UNKNOWN_KEY = "This computer does not have the key on its list of trusted keys, so AMC cannot say who sealed it.";
const KEYS = { "not-pinned": UNKNOWN_KEY, "unpinned-allowed": UNKNOWN_KEY,
  "not-yet-valid": "The key of this file is not valid yet. Ask the sender." };

/** What the check of a case file allows AMC to say. `whole`: its contents may be shown. */
export function sealWords(verify, binderId) {
  const integrity = verify?.report?.integrity?.status;
  const issuer = verify?.report?.issuerAdmission;
  if (integrity !== "pass" || verify.binder?.binderId !== binderId) {
    return { whole: false, state: integrity === "pass" || integrity === "fail" ? "broken" : "grey", title: "Do not rely on this file.",
      lines: [integrity === "fail" ? "It was changed after it was sealed, or damaged." : "AMC could not check it.", "AMC does not show what is in it."] };
  }
  const fine = "Nothing changed since it was sealed.";
  if (issuer?.status === "pass" && verify.ok) return { whole: true, state: "whole", title: fine, lines: ["AMC knows the key."] };
  if (issuer?.status === "pass") return { whole: true, state: "whole", title: fine, lines: ["Another check did not pass. Look at the details before you rely on the file."] };
  const told = some(issuer?.signatures).map(({ status }) => status).filter((status) => status !== "admitted" && status !== "pass");
  const bad = told.find((status) => !Object.hasOwn(KEYS, status));
  return bad ? { whole: true, state: "broken", title: "Do not rely on this file.", lines: ["Its key is not valid any more."] }
    : { whole: true, state: "whole", title: fine, lines: [KEYS[told[0]] ?? UNKNOWN_KEY] };
}

const REFUSED = {
  VAULT_LOCKED: "AMC is locked. An owner opens it with the passphrase.",
  AUDIT_ENDPOINTS_UNAVAILABLE: "AMC cannot check its own rules for case files, so it makes none. An owner can look at this in the workspace folder with amc verify all.",
  ADMIN_TOKEN_REFUSED: "Sign in with your own name. Then AMC knows who asks.",
  BINDER_UNVERIFIED: "The kept copy does not fit its seal. Make a new file."
};
const NO_KEY = "AMC may not use its signing key. An owner has to look at the keys.";
const KEY_AWAY = "AMC could not reach the place where its key is kept.";

/** Why AMC did not make the file, in words. The usual "nothing was changed" would be wrong: AMC may have written a line already. */
export function refusal(error) {
  const code = error.code && error.code !== "HTTP_ERROR" ? error.code : String(error.message);
  if (Object.hasOwn(REFUSED, code)) return REFUSED[code];
  if (error.status === 423) return REFUSED.VAULT_LOCKED;
  if (error.status === 429) return "That was a lot at once. Wait a minute, then try again.";
  if (/^KEY_PROVIDER_(NOT_INSTALLED|UNAVAILABLE|AUTH_FAILED)$/.test(code)) return KEY_AWAY;
  if (/^KEY_/.test(code)) return NO_KEY;
  if (error.status === 403 && /^requires role/.test(error.message)) return "Only an owner can do this.";
  if (error.status === 403 && /signature invalid/.test(error.message)) return "AMC cannot check its own settings, so it writes nothing now. An owner can look at this in the workspace folder with amc verify all.";
  if (error.status === 500) return "AMC did not make the file. Perhaps it found a mail address or a file path in it.";
  return plainErrorText(error);
}

/** What became of the question to send a file outside. Only `ready` lets a person go on. */
export function askedWords(status = "", owner = true) {
  if (status === "QUORUM_MET") return { ready: true, title: "Two people agreed.", text: `${owner ? "You" : "An owner"} can make the file now. Their yes counts once.` };
  if (status === "PENDING") return { ready: false, title: "Two people must agree first.", text: "One of them must be an owner, the other an owner or an auditor. Whoever asked cannot say yes." };
  const ended = { DENIED: "Somebody said no.", EXPIRED: "The time ran out.", CONSUMED: "This yes was used already.", CANCELLED: "Somebody took the question back." };
  return { ready: false, over: true, title: Object.hasOwn(ended, status) ? ended[status] : "AMC does not know what became of the question.", text: "Ask again if you still want to send a file outside." };
}
