import { actionErrors } from "../actionErrors.js";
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
  if (verify?.code === "BINDER_PRIVATE_TEXT") return { whole: false, state: "broken", title: "Do not send this file.", lines: [privateText(verify)] };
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
  if (!bad && verify.ownKey === true && told.includes("not-pinned")) return { whole: true, state: "whole", title: fine,
    lines: [verify.keyNotice || "This workspace sealed the file. The key is absent from your trusted list."] };
  return bad ? { whole: true, state: "broken", title: "Do not rely on this file.", lines: ["Its key is not valid any more."] }
    : { whole: true, state: "whole", title: fine, lines: [KEYS[told[0]] ?? UNKNOWN_KEY] };
}

const REFUSED = {
  VAULT_LOCKED: "AMC is locked. An owner opens it with amc vault unlock.",
  BINDER_CHANGED: actionErrors.BINDER_CHANGED,
  SHARE_PENDING: "Two people must say yes. Wait for both answers and look again.",
  SHARE_DENIED: "Someone said no or cancelled the request. Start a new request.",
  SHARE_EXPIRED: "Time ran out. Start a new request.",
  SHARE_USED: "This approval has already been used. Open the saved file in Evidence.",
  SHARE_REQUIRED: "Two other people must agree before you can save this file here. Ask the owner to request approval.",
  BINDER_MISSING: "AMC cannot find this file. Check the list in Evidence.",
  BINDER_DUPLICATE: "More than one file has this ID. Ask the owner to check the copies.",
  APPROVAL_ROLE_DENIED: "Someone with permission must decide. Open the question in Approvals.",
  APPROVAL_INITIATOR: "You asked for this file. Two other people must say yes.",
  APPROVAL_NOT_PENDING: "This question is closed. Look again to see the answer.",
  APPROVAL_CONTEXT_UNTRUSTED: "AMC cannot check this request. Ask the owner for a new one.",
  APPROVAL_DUPLICATE: "You already said yes. Wait for another person.",
  APPROVAL_CHANGED: "The request changed. Look again before you decide.",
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
  if (code === "BINDER_PRIVATE_TEXT") return privateText(error.data ?? error);
  if (code === "AUDIT_SELECTION") {
    if (error.status === 404) return "AMC cannot find this agent. Choose another agent.";
    if (error.status === 409) return /approval rules/i.test(error.message) ? "Ask an owner to set up the approval rules first."
      : "A file already uses this name. Wait a moment and read the papers again.";
    return "Check the agent, reader and dates. Choose a shorter time if a paper is too large.";
  }
  if (error.status === 401) return "You are signed out. Sign in again.";
  if (error.status === 423) return REFUSED.VAULT_LOCKED;
  if (error.status === 429) return "That was a lot at once. Wait a minute, then try again.";
  if (/^KEY_PROVIDER_(NOT_INSTALLED|UNAVAILABLE|AUTH_FAILED)$/.test(code)) return KEY_AWAY;
  if (/^KEY_/.test(code)) return NO_KEY;
  if (error.status === 503) return REFUSED.AUDIT_ENDPOINTS_UNAVAILABLE;
  if (error.status === 403 && /signature invalid/.test(error.message)) return "AMC cannot check its own settings, so it writes nothing now. An owner can look at this in the workspace folder with amc verify all.";
  if (error.status === 403) return "Only an owner at this computer can make a case file. Sign in there.";
  if (error.status === 404) return "AMC cannot find this request. Ask the owner for a new one.";
  if (error.status === 409) return "AMC could not complete this step. Look again before trying again.";
  if (error.status >= 500) return "AMC could not finish. Check Evidence before trying again.";
  return plainErrorText(error);
}

/** What became of the question to send a file outside. Only `ready` lets a person go on. */
export function askedWords(status = "", owner = true) {
  if (status === "QUORUM_MET") return { ready: true, title: "Two people agreed.", text: `${owner ? "You" : "An owner"} can make the file now. Their yes counts once.` };
  if (status === "PENDING") return { ready: false, title: "Two people must say yes.", text: "One must be an owner. Whoever asked cannot say yes." };
  if (status === "CONSUMED") return { ready: false, over: true, title: "This approval was used already.", text: "Open the saved file in Evidence." };
  const ended = { STALE: "The request changed.", DENIED: "Somebody said no.", EXPIRED: "The time ran out.", CANCELLED: "Somebody took the question back." };
  return { ready: false, over: true, title: Object.hasOwn(ended, status) ? ended[status] : "AMC does not know what became of the question.", text: "Ask again if you still want to send a file outside." };
}

export const READERS = { board: "The board", auditor: "An auditor", authority: "An authority" };
export const WHOLE = "*";
export function choose(ids, wish) {
  const scope = wish == null ? ids[0] ?? WHOLE : ids.includes(wish) ? wish : "";
  return { scope, kind: "board", name: READERS.board, range: "recent", from: "", through: "", externalShare: false, omit: [] };
}

/** Both days are local. The last day can be short, long, or still in progress. */
export function selection(form, now = Date.now()) {
  const { scope, name, kind, externalShare, omit } = form;
  if (!scope || !name.trim() || name.length > 80 || !Object.hasOwn(READERS, kind)) return null;
  const subject = scope === WHOLE ? { scopeType: "WORKSPACE", scopeId: "workspace" } : { scopeType: "AGENT", scopeId: scope };
  const body = { ...subject, reader: { kind, name: name.trim() }, externalShare, omit };
  if (form.range === "recent") return body;
  const fromTs = Date.parse(form.from + "T00:00:00");
  const end = new Date(form.through + "T00:00:00");
  if (!(fromTs >= 0 && fromTs <= end.getTime() && end.getTime() <= now)) return null;
  return { ...body, fromTs, throughTs: Math.min(now, end.setDate(end.getDate() + 1) - 1) };
}

export const PAPERS = { agent: "The agent", job: "Its job", rules: "Its rules", decisions: "Who decided",
  tests: "Test runs", actions: "What it did", missing: "What is missing", prints: "The list of fingerprints", core: "The required results" };
export const optional = kind => Object.hasOwn(PAPERS, kind) && !["missing", "prints", "core"].includes(kind);
const privateTypes = { PRIVATE_KEY: "a private key", EMAIL: "an email address", URL: "a web address",
  FILE_PATH: "a file path", TOKEN: "an access code", FREE_TEXT: "free text" };
export function privateText(data) {
  const where = some(data.parts).filter(k => Object.hasOwn(PAPERS, k)).map(k => PAPERS[k]);
  const kinds = some(data.types).filter(k => Object.hasOwn(privateTypes, k)).map(k => privateTypes[k]);
  return `AMC found ${kinds.join(", ") || "private text"} in “${where.join("”, “") || "The required results"}”. Correct the source and look again.`;
}

export function timeLeft(expires, now = Date.now()) {
  const minutes = Math.ceil((expires - now) / 60000);
  return minutes <= 0 ? "This look has ended." : minutes <= 2 ? `This look ends in ${count(minutes, "minute")}.` : "";
}
export const sequence = preview => [...preview.papers.filter(p => p.state !== "omitted").map(p => p.kind), "prints"];
export const who = person => person?.name === "Name withheld" ? `Person ${person.id} (name withheld)` : person?.name || person?.id || "Name unknown";
export function strengths(paper) {
  const marks = new Set(paper.rows.flatMap(row => row.refs.map(ref => ref.strength)));
  return marks.size ? [...marks] : ["none"];
}

const reasons = { omitted: "left out", "no-record": "no record", unchecked: "not checked", unreadable: "could not be read",
  "outside-period": "outside these days", withheld: "withheld" };
export function paperFacts(kind, f) {
  switch (kind) {
    case "agent": return [["Agent", f.name], ["ID", f.agentId], ["Version", f.version]];
    case "job": return [["Job", f.job], ["Project", f.projectId]];
    case "rules": return [["Rule", f.ruleId], ["Action", f.actionClass], ["Rule says", f.effect], f.limit && ["Limit", f.limit]];
    case "decisions": return [["Who", who(f.by)], ["Decision", f.decision === "APPROVE_EXECUTE" ? "Yes" : f.decision === "DENY" ? "No" : f.decision],
      ["Request", f.requestId], f.reason && ["Reason", f.reason]];
    case "tests": return [["Test", f.caseId], ["Result", f.result], f.model && ["AI", f.model]];
    case "actions": return [["Tool", f.tool], ["Result", f.outcome], ["What ran", f.simulated ? "A simulation" : "The action"]];
    case "missing": return [[PAPERS[f.kind], [f.field, reasons[f.reason], f.by && "by " + who(f.by)].filter(Boolean).join(" · ")]];
    default: return [];
  }
}
