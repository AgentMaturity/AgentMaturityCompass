import type { UserRole } from "../auth/roles.js";
import { isOwnAccountPath, isOwnerPath, OWNER_FOR_PEOPLE_PATHS, SECOND_STEP_PATH, SIGN_IN_RULES_PATH } from "../studio/nativeAdmission.js";

export type ApiAccessClass = "read" | "analyze" | "verify" | "attest" | "approve" | "operate" | "owner";

export interface ApiRolePolicy {
  access: ApiAccessClass;
  roles: UserRole[];
}

const HUMAN_READ_ROLES: UserRole[] = ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"];
const OPERATOR_ROLES: UserRole[] = ["OPERATOR", "OWNER"];
const APPROVER_ROLES: UserRole[] = ["APPROVER", "OWNER"];
const VERIFIER_ROLES: UserRole[] = ["OPERATOR", "AUDITOR", "OWNER"];
const ATTESTER_ROLES: UserRole[] = ["AUDITOR", "OWNER"];
const OWNER_ROLES: UserRole[] = ["OWNER"];
/** P1-57: A4 gate approve, deny and request-changes; the gate's own rolesAllowed decides who may approve. */
const REVIEWER_ROLES: UserRole[] = ["APPROVER", "AUDITOR", "OWNER"];

const SUPPORTED_METHODS = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);

const HUMAN_ANALYZER_PATHS = new Set([
  "/api/v1/proof/check",
  "/api/v1/vault/redact",
  "/api/v1/vault/classify",
  "/api/v1/vault/dlp-scan",
  "/api/v1/vault/zk/verify",
  "/api/v1/enforce/evaluate",
  "/api/v1/policy/simulate",
  "/api/v1/policy/ai-rules/try",
  "/api/v1/policy/ai-rules/bring",
  "/api/v1/policy/scope-templates/compile",
  "/api/v1/policy/action/evidence-logic/compile",
  "/api/v1/evidence/check",
  "/api/v1/governor/check",
  "/api/v1/governor/explain",
  "/api/v1/sandbox/docker-args",
  "/api/v1/shield/replay-corpus/verify",
  "/api/v1/shield/live-drift/verify",
  "/api/v1/shield/judge-calibration/verify",
  "/api/v1/shield/provider-drift/verify",
  "/api/v1/shield/promptfoo-provider-drift/verify",
  "/api/v1/shield/patronus-provider-drift/verify",
  "/api/v1/shield/inspect-provider-drift/verify",
  "/api/v1/shield/tensorzero-provider-drift/verify",
  "/api/v1/shield/helm-provider-drift/verify",
  "/api/v1/shield/scan/skill",
  "/api/v1/shield/detect/injection",
  "/api/v1/shield/sanitize"
]);

const APPROVER_PATHS = new Set([
  "/api/v1/tickets/issue"
]);

const VERIFIER_PATHS = new Set([
  "/api/v1/tickets/verify",
  "/api/v1/governor/policy/verify",
  "/api/v1/ci/policy/verify",
  "/api/v1/passport/trust-token/verify",
  "/api/v1/passport/trust-token/translate"
]);

const ATTESTER_PATHS = new Set([
  "/api/v1/evidence/attest",
  "/api/v1/operator/review-packets",
  "/api/v1/watch/attest",
  "/api/v1/adapters/capability-receipts"
]);

const OWNER_MUTATION_PATHS = new Set([
  "/api/v1/agents/proposals",
  "/api/v1/memory",
  "/api/v1/memory/review",
  "/api/v1/operator/plans/activate",
  "/api/v1/vault/unlock",
  "/api/v1/vault/seal",
  "/api/v1/governor/policy/init",
  "/api/v1/mode",
  "/api/v1/assurance/init",
  "/api/v1/assurance/scheduler/enable",
  "/api/v1/assurance/scheduler/disable",
  "/api/v1/assurance/waiver/revoke",
  "/api/v1/compliance/init",
  "/api/v1/compliance/regulatory/check",
  "/api/v1/watch/profiler/event",
  "/api/v1/waiver/revoke",
  "/api/v1/adapters/init",
  "/api/v1/adapters/configure",
  "/api/v1/adapters/init-project",
  "/api/v1/ci/init",
  "/api/v1/drift/alerts/init",
  "/api/v1/drift/freeze/lift",
  // P2-26: only an OWNER activates or releases the kill switch.
  "/api/v1/runtime/kill-switch",
  "/api/v1/runtime/kill-switch/release",
  "/api/v1/firewall/enable",
  "/api/v1/firewall/migrate-signature",
  "/api/v1/bom/sign",
  "/api/v1/bundle/export"
]);

const OWNER_MUTATION_PREFIXES = [
  "/api/v1/vault/keys",
  "/api/v1/vault/secret",
  "/api/v1/identity",
  "/api/v1/crypto",
  "/api/v1/gateway",
  "/api/v1/tools",
  "/api/v1/plugins",
  "/api/v1/guardrails",
  "/api/v1/fleet",
  "/api/v1/policy",
  "/api/v1/account/network",
  "/api/v1/ci/policy",
  "/api/v1/enforce/resources",
  "/api/v1/assurance/policy",
  "/api/v1/assurance/cert",
  "/api/v1/passport/trust-token"
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isWorkOrderVerification(pathname: string): boolean {
  return /^\/api\/v1\/workorders\/[^/]+\/verify$/.test(pathname);
}

/** P1-17: an oversight record is signed with the auditor key in the reviewer's name. */
function isIncidentOversight(pathname: string): boolean {
  return /^\/api\/v1\/incidents\/[^/]+\/oversight$/.test(pathname);
}

/** P2-23: a governed agent's lifecycle transition is OWNER only. */
const LIFECYCLE_TRANSITION = /^\/api\/v1\/lifecycle\/agents\/[^/]+\/transition$/;

function isPassportRevocation(pathname: string): boolean {
  return /^\/api\/v1\/passport\/[^/]+\/revoke$/.test(pathname);
}

// P1-60: an engine request named on the project (an effect gate, an outcome_unknown resolution) is decided from the A4 card too.
const A4_APPROVAL = /^\/api\/v1\/a4\/projects\/[^/]+\/(gates|approvals)\/[^/]+\/(approve|deny)$/;
const A4_REVIEW = /^\/api\/v1\/a4\/projects\/[^/]+\/(?:gates\/[^/]+\/request-changes|trial\/handoff\/(?:open|decide|inbox))$/;
const A4_MEMBER = /^\/api\/v1\/a4\/projects\/[^/]+\/(comments|presence)$/;
// `retire` is not here: the creator of a never-proposed draft may retire it (retireProject enforces owner-or-creator).
// Aspire's build signs an agent config, a target profile and an Enforce manifest (what `agent add`, `target set` and the
// OWNER-only fleet and enforce mutations write), so it takes OWNER like they do (P1-59). Assemble's build signs the
// workspace presets file and starts native build sessions; its external path writes a scaffold, mints a connect lease
// and imports traces (P1-60). Adapt's build signs the compiled plan (CONTROL_PLAN) and re-signs the Enforce manifest, its
// review signs the control results (CONTROL_RESULT, the auditor key) and its probe runs on what Build wrote (P1-61).
const A4_OWNER = /^\/api\/v1\/a4\/projects\/[^/]+\/(hold|resume|reopen|tune|members|gate-policy|acknowledge|releases(\/.*)?|stages\/[^/]+\/effects\/[^/]+\/(open|retry)|stages\/(adapt|activate)\/complete|stages\/(aspire|assemble|adapt)\/build|stages\/adapt\/(review|probe|storage)|stages\/assemble\/(scaffold|connect|import))$/;

/** P1-57: an A4 gate decision takes the approve class with APPROVER, AUDITOR or OWNER (APPROVER_PATHS holds exact paths only). */
export function isA4ApprovalPath(pathname: string): boolean {
  return pathname === "/api/v1/a4/catalog-refresh" || A4_APPROVAL.test(pathname);
}

/** P1-57: request-changes on an A4 gate: APPROVER, AUDITOR or OWNER. */
export function isA4ReviewPath(pathname: string): boolean {
  return A4_REVIEW.test(pathname);
}

/** P1-57: comments and presence take the read roles; the A4 router requires project membership. */
export function isA4MemberPath(pathname: string): boolean {
  return A4_MEMBER.test(pathname);
}

/** P1-57: A4 owner actions (hold, members, gate policy, effects, adapt/activate completion, releases); P1-59: Aspire build. */
export function isA4OwnerPath(pathname: string): boolean {
  return pathname === "/api/v1/a4/connections/watch" || pathname === "/api/v1/a4/connections/channels" || A4_OWNER.test(pathname);
}

export function resolveApiRolePolicy(pathname: string, rawMethod: string): ApiRolePolicy {
  const method = rawMethod.trim().toUpperCase();

  if (!SUPPORTED_METHODS.has(method)) {
    return { access: "owner", roles: [...OWNER_ROLES] };
  }

  // Skills, and bringing things from another program: the answers name folders of this computer and hold the text of its files.
  if (isOwnerPath(pathname) || pathname === SIGN_IN_RULES_PATH || pathname === `${SECOND_STEP_PATH}/off` || OWNER_FOR_PEOPLE_PATHS.includes(pathname) || matchesPrefix(pathname, "/api/v1/a4/examples")) {
    return { access: "owner", roles: [...OWNER_ROLES] };
  }
  if (/^\/api\/v1\/native-tasks\/(files|[^/]+\/(draft|next|output|background))$/.test(pathname)) return { access: "operate", roles: [...OPERATOR_ROLES] };
  if (matchesPrefix(pathname, "/api/v1/chats") || matchesPrefix(pathname, "/api/v1/program-chats") || matchesPrefix(pathname, "/api/v1/changes") || matchesPrefix(pathname, "/api/v1/copies") || matchesPrefix(pathname, "/api/v1/folders")) return { access: "operate", roles: [...OPERATOR_ROLES] };

  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    if (pathname === "/api/v1/passports/file" || pathname === "/api/v1/mcp/servers" || matchesPrefix(pathname, "/api/v1/account/network") || pathname.startsWith("/api/v1/vault/secret/")) {
      return { access: "owner", roles: [...OWNER_ROLES] };
    }
    if (["/api/v1/leaves/went", "/api/v1/signing-keys", "/api/v1/days-summary"].includes(pathname)) return { access: "attest", roles: [...ATTESTER_ROLES] };
    if (pathname === "/api/v1/config/logs") {
      return { access: "verify", roles: [...VERIFIER_ROLES] };
    }
    // Who changed the rules when: personal data, so it goes to owners and auditors.
    if (pathname === "/api/v1/policy/ai-rules/earlier") return { access: "attest", roles: [...ATTESTER_ROLES] };
    // Sentences out of the files of the folder, for the person who can make rules of them.
    if (pathname === "/api/v1/policy/ai-rules/sentences" || pathname === "/api/v1/policy/ai-rules/checks") return { access: "owner", roles: [...OWNER_ROLES] };
    // P2-22: reviewer timing is personal data (owner only); a review packet goes to auditors and owners.
    if (pathname === "/api/v1/operator/review-timing/export") {
      return { access: "owner", roles: [...OWNER_ROLES] };
    }
    if (/^\/api\/v1\/operator\/review-packets\/[^/]+\/download$/.test(pathname)) {
      return { access: "attest", roles: [...ATTESTER_ROLES] };
    }
    // UX-05: a session export carries every row's signed metadata, which can hold content (a Gemini part's call arguments
    // and reply text). It goes to the roles a review packet goes to; any reader may still list sessions.
    if (/^\/api\/v1\/evidence\/sessions\/[^/]+\/export$/.test(pathname)) {
      return { access: "attest", roles: [...ATTESTER_ROLES] };
    }
    // HP-47: a validation package carries the evidence references of every control; it goes where a session export goes.
    if (/^\/api\/v1\/console\/validation\/packages\/[^/]+$/.test(pathname)) {
      return { access: "attest", roles: [...ATTESTER_ROLES] };
    }
    // HP-47: a rewind plan names the files a session changed and reads them now; the roles that verify, not every reader.
    if (/^\/api\/v1\/console\/rewind\//.test(pathname)) {
      return { access: "verify", roles: [...VERIFIER_ROLES] };
    }
    // This check starts the tools it looks for, so it belongs to the roles that operate.
    if (pathname === "/api/v1/adapters/detect") {
      return { access: "operate", roles: [...OPERATOR_ROLES] };
    }
    return { access: "read", roles: [...HUMAN_READ_ROLES] };
  }

  if (method === "POST" && HUMAN_ANALYZER_PATHS.has(pathname)) {
    return { access: "analyze", roles: [...HUMAN_READ_ROLES] };
  }

  // Everybody who can sign in reads and changes what AMC keeps about themselves, their own settings and their own password. The routers open no other person's file.
  if (matchesPrefix(pathname, "/api/v1/about-you") || matchesPrefix(pathname, "/api/v1/settings") || isOwnAccountPath(pathname)) {
    return { access: "read", roles: [...HUMAN_READ_ROLES] };
  }

  // Ending a yes only makes AMC ask again. The router finds nothing that this person has no part in.
  if (method === "POST" && matchesPrefix(pathname, "/api/v1/approvals/standing")) return { access: "read", roles: [...HUMAN_READ_ROLES] };

  // P2-22: every human reviewer records their own (opt-in) review timing.
  if (method === "POST" && (isA4MemberPath(pathname) || pathname === "/api/v1/operator/review-timing/events")) {
    return { access: "read", roles: [...HUMAN_READ_ROLES] };
  }

  if (method === "POST" && APPROVER_PATHS.has(pathname)) {
    return { access: "approve", roles: [...APPROVER_ROLES] };
  }

  // An A4 gate's own rolesAllowed (recordDecision) limits AUDITOR to the action classes that admit it, as Studio's engine route.
  if (method === "POST" && (isA4ApprovalPath(pathname) || isA4ReviewPath(pathname))) {
    return { access: "approve", roles: [...REVIEWER_ROLES] };
  }

  if (method === "POST" && (VERIFIER_PATHS.has(pathname) || isWorkOrderVerification(pathname))) {
    return { access: "verify", roles: [...VERIFIER_ROLES] };
  }

  if (method === "POST" && (ATTESTER_PATHS.has(pathname) || isIncidentOversight(pathname))) {
    return { access: "attest", roles: [...ATTESTER_ROLES] };
  }

  if (
    OWNER_MUTATION_PATHS.has(pathname) ||
    isPassportRevocation(pathname) ||
    LIFECYCLE_TRANSITION.test(pathname) ||
    isA4OwnerPath(pathname) ||
    OWNER_MUTATION_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))
  ) {
    return { access: "owner", roles: [...OWNER_ROLES] };
  }

  return { access: "operate", roles: [...OPERATOR_ROLES] };
}
