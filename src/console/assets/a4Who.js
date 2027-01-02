// Who may do what on an A4 project, in the words the "What to do now" panel, the start form, the Approvals card and Home
// share, and Home's look for an approval that waits for this person. No imports, so a4View.js and a4Start.js both use it.
// Studio decides every rule; this only says what readiness and the gate records already report.

/** The words while self-approval can meet the gate (readiness.selfApprovalAllowed; src/a4/a4Words.ts SELF_APPROVE). */
export const SELF_APPROVE = "You are the only person who can sign in here, so you approve this one yourself, and it is recorded as self-approved.";

/** The start form's practice choice (docs/A4_FORGE.md, "How many people a walk needs"). `count` is how many other people the signed rules ask for, in a word. */
export const practiceChoice = (count) => "You may approve your own work. Each such approval is recorded and shown as self-approved, and a practice project "
  + "stops being one as soon as a second person can sign in. Alone you can get as far as building the agent in step 2, Build it (Assemble); "
  + `its final approval and every later step need ${count} other people. Do not use it for real work.`;

/**
 * Whether the one person alone approves this gate themselves: the single-user rule is open (readiness.selfApprovalAllowed)
 * and one approval meets the gate. Self-approval counts once, so a gate that needs two (QUORUM_UNREACHABLE) needs new people.
 */
export function selfApproves(readiness, required) {
  const sod = Array.isArray(readiness?.items) ? readiness.items.find((item) => item?.id === "sod") : null;
  return readiness?.selfApprovalAllowed === true && !(Number(required) > 1)
    && !(Array.isArray(sod?.reasonCodes) && sod.reasonCodes.includes("QUORUM_UNREACHABLE"));
}

/** Alone, at a gate one self-approval cannot meet: what the person's own approval does, and what the gate needs instead. */
export const selfCountsOnce = (required) => `You may approve it yourself, recorded as self-approved, but that counts once and this approval needs `
  + `${Number(required)}. Adding a person cancels this request and ends self-approval, so it then needs ${Number(required)} people other than you.`;

/** The Approvals card's line on who may not approve the gate shown; `names` are the excluded people, already escaped. */
export function exclusionLine(readiness, row, names) {
  if (selfApproves(readiness, row.required)) return `<p>${SELF_APPROVE}</p>`;
  if (readiness?.selfApprovalAllowed === true) return `<p>${selfCountsOnce(row.required)}</p>`;
  return `<p>Cannot approve (separation of duties); may still deny: ${names.join(", ")}</p>`;
}

/**
 * Studio's role check answers 403 with no A4 code to anyone else, which the page cannot tell from a lost acknowledgement,
 * so the create form and the home card are offered only to OPERATOR or OWNER in a workspace Studio reports writable.
 */
export const isOwner = (who) => Array.isArray(who?.roles) && who.roles.includes("OWNER");
// A release remains live through Tune and Reopen. The trial route still permits
// only an unreleased draft or a specifically approved local example.
export const activeDraft = project => project?.stage === "aspire" && !project.hold && !project.approvedExample && !project.deployedReleaseId;
export const activeProject = project => !project?.hold && ["aspire", "assemble", "adapt", "activate"].includes(project?.stage);
// Moving past Aspire closes the draft editor. A recorded release also closes
// it after reopening, even when the project has returned to Aspire.
export const historyOnly = project => activeProject(project) && Boolean(project.deployedReleaseId ||
  (project.stage !== "aspire" && !project.approvedExample));
export const canCreate = (who, options) => Array.isArray(who?.roles) && who.roles.some((role) => role === "OPERATOR" || role === "OWNER")
  && options?.workspace?.readOnly === false;

/**
 * Engine requests (a stage's second request) this tab recorded a decision on, per username: readiness names no engine
 * decisions, and a second one is refused (distinct_approvers). Kept in sessionStorage so a reload in the same tab
 * remembers; Studio still refuses any repeat. The panel and the effect card both read it.
 */
const DECIDED_KEY = "amc.a4.decidedEngineRequests";
const decidedHere = (() => {
  try { return new Set(JSON.parse(sessionStorage.getItem(DECIDED_KEY) ?? "[]")); } catch { return new Set(); }
})();
const decidedKey = (username, approvalRequestId) => `${username ?? ""}:${approvalRequestId}`;
export const decidedByMe = (username, approvalRequestId) => decidedHere.has(decidedKey(username, approvalRequestId));
export const rememberDecided = (approvalRequestId, username) => {
  decidedHere.add(decidedKey(username, approvalRequestId));
  try { sessionStorage.setItem(DECIDED_KEY, JSON.stringify([...decidedHere].slice(-200))); } catch { /* storage unavailable: this load still remembers */ }
};

const listOf = (data, key) => (Array.isArray(data) ? data : Array.isArray(data?.[key]) ? data[key] : []);

/** Keep the places needed for outstanding role votes, as recordDecision does. Deny and request changes stay available. */
export function reservedApproval(gate, readiness, me) {
  if (gate?.status !== "PENDING" || !Number.isSafeInteger(gate.required) || !Number.isSafeInteger(gate.approvals)) return "";
  const reviews = listOf(readiness?.items, "items").find(item => item.id === "gate.required_reviews");
  const roles = listOf(reviews?.reasonCodes, "codes").filter(code => String(code).startsWith("role_vote:")).map(code => code.slice(10));
  const needed = [...new Set(roles.filter(role => !listOf(me?.roles, "roles").includes(role)))];
  if (!needed.length || needed.length < gate.required - gate.approvals) return "";
  return needed.length === 1 && needed[0] === "AUDITOR" ? "An auditor must give the last approval."
    : `The remaining approvals need these roles: ${needed.join(", ")}.`;
}

/**
 * The first open project whose gate waits for this person's decision: a PENDING gate Studio lets them decide
 * (readiness.allowed.decide), or a second request on an approved gate (Assemble's and Adapt's effect, Activate's release),
 * that does not exclude them, unless self-approval is open. At most ten projects are read,
 * each through `request` (the page's apiNativeRequest).
 */
export async function approvalWaiting(projects, who, request, api = "/api/v1/a4") {
  for (const project of projects.filter((row) => row.stage !== "retired").slice(0, 10)) {
    const path = `${api}/projects/${encodeURIComponent(project.projectId)}`;
    const reply = await request(`${path}/readiness`).catch(() => null);
    const readiness = reply?.readiness !== null && typeof reply?.readiness === "object" ? reply.readiness : reply;
    // A gate's own approval, or the second request that applies what was built (effect_gate, decided like requestChanges).
    const effect = readiness?.gates?.completion?.status === "QUORUM_MET" && readiness.allowed?.requestChanges?.allowed === true
      && listOf(readiness.items, "items").some((item) => (item.id === "effect_gate" || item.id === "plan_review_opened") && listOf(item.reasonCodes, "codes").includes("APPROVAL_STATUS:PENDING"));
    // Activate's release request, a second request on the approved plan (release_effect), unless this tab already decided it.
    const releaseCodes = listOf(listOf(readiness?.items, "items").find((item) => item.id === "release_effect")?.reasonCodes, "codes");
    const releaseId = String(releaseCodes.find((code) => String(code).startsWith("APPROVAL_REQUEST:")) ?? "").split(":")[1];
    const release = readiness?.gates?.direction?.status === "QUORUM_MET" && readiness.allowed?.requestChanges?.allowed === true
      && releaseCodes.includes("APPROVAL_STATUS:PENDING") && !decidedByMe(who?.username, releaseId);
    const kind = ["direction", "completion"].find((name) => readiness?.gates?.[name]?.status === "PENDING" && readiness.allowed?.decide?.allowed === true
      && !reservedApproval(readiness.gates[name], readiness, who))
      ?? (effect ? "effect" : release ? "release" : null);
    if (!kind) continue;
    const gate = listOf(await request(`${path}/gates`).catch(() => null), "gates")
      .find((row) => row.gateId === readiness.gates[kind === "effect" ? "completion" : kind === "release" ? "direction" : kind].gateId);
    const excluded = Array.isArray(gate?.excludedKeys) && gate.excludedKeys.some((key) => String(key).endsWith(`:${who?.userId}`));
    if (gate && (!excluded || readiness.selfApprovalAllowed === true)) return { project, kind };
  }
  return null;
}
