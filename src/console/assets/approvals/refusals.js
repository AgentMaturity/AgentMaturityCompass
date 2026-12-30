import { actionErrors } from "../actionErrors.js";
import { changed } from "./facts.js";

const messages = {
  APPROVAL_UNAVAILABLE: "This review is unavailable. Open Approvals to check for a new request.",
  A4_INTERNAL: "AMC could not finish this review. Reload the project and check its record.",
  UNSIGNED_STORE: "Project signing is disabled. Ask an owner to restore signing.",
  EVALUATED_AGENT: "An agent under evaluation cannot decide. Open this review in Studio.",
  AGENT_MODE: "Agents cannot answer this request. Sign in with your own account.",
  VAULT_LOCKED: "Unlock the vault before opening this version again.",
  SECRET_SCAN_REFUSED: "AMC could not safely store this change. Check it for private information.",
  A4_PUBLICATION_FAILED: "AMC could not publish the project record. Check the project before trying again.",
  KEY_REVOKED: "This signing key was revoked. Ask an owner to check the current key.",
  KEY_PROVIDER_HELD: "Signing is on hold. Ask an owner to check the signing service.",
  KEY_PROVIDER_KEY_REFUSED: "The signing service refused the key. Ask an owner to check it.",
  APPROVAL_DECIDED: "A decision is on record. Open the request to see it.",
  APPROVAL_DENIED: "Someone refused this request. Ask for a new one if the work is still needed.",
  APPROVAL_EXPIRED: "The deadline passed. Ask for a fresh request.",
  APPROVAL_MODE_CONFLICT: "The answer and run mode disagree. Reopen the request and choose one answer.",
  APPROVAL_QUORUM_FAILED: "This answer cannot count. Check who may still say yes.",
  APPROVAL_ROLE_DENIED: "Your role cannot decide this action. Ask a listed reviewer.",
  CHAT_YES_REFUSED: "AMC asks each time before this step. You can still say yes for this once.",
  CANCEL_FORBIDDEN: "Only the requester or an owner can withdraw this request. Ask one of them.",
  COMMAND_UNAVAILABLE: "AMC can no longer confirm this command. Check the work order and ask for a fresh request.",
  PROJECT_PLAN_REVIEW_REQUIRED: "This plan needs a project review. Open Agent projects to check the plan and storage.",
  TERMINAL_REQUIRED: "Open a terminal on this computer and sign in to review this erasure.",
  UPDATE_REQUIRED: "This folder comes from an earlier AMC and needs an update first. Type amc up in the folder, then answer again.",
  SIGNER_REQUIRED: "Sign in with your own workspace account to sign this answer.",
  SIGNING_DISABLED: "Signing is off. Ask an owner to turn it on before you sign.",
  SIGNING_REFUSED: "AMC could not sign this answer. Check the signing requirements and review the statement again.",
  SIGNING_STATEMENT_CHANGED: "The statement changed. Read the new statement before signing.",
  SIGNING_THROTTLED: "There have been too many signing attempts. Wait before entering your password again.",
  SIGNING_TLS_REQUIRED: "Signing needs a private connection. Open AMC on this computer or use HTTPS.",
  APPROVAL_POLICY_MISSING: "The approval rules are missing. Ask an owner to set them up.",
  APPROVAL_POLICY_UNSIGNED: "AMC could not verify the approval rules. Ask an owner to check their signature.",
  GATE_DECIDED: "This review already has a decision. Open the project to see the record.",
  GATE_DENIED: "Someone said no to this version. Ask for a new version.",
  GATE_CONSUMED: "The project already used this approval. Open the project to see the next step.",
  GATE_ROLE_NOT_ALLOWED: "This review needs a different role. Ask a listed reviewer.",
  GATE_POLICY_CHANGED: "The project changed its approval rules. Open the current review.",
  GATE_NOT_OPEN: "No review is open for this step. Check the project for a new request.",
  GATE_PENDING: "More answers are needed. Check who can still decide.",
  A4_ON_HOLD: "The project is on hold. Ask an owner to resume it.",
  A4_HOLD: "Work on this project paused. Open the project to check why.",
  A4_NOT_READY: "This step is blocked. Open the project to see what it still needs.",
  A4_USER_DISABLED: "Your account has no active role. Ask an owner to check your access.",
  READ_ONLY_MODE: "AMC is read-only. Ask an owner to restore write access.",
  RESOURCE_UNREADABLE: "AMC could not read a file this review depends on. Ask an owner to check the project files.",
  APPROVAL_DECISION_REQUIRED: "Choose an answer before recording this decision.",
  APPROVAL_REFUSED: "AMC refused this answer. Reopen the request and check the approval rules.",
  APPROVAL_INVALID: "AMC could not accept this answer. Reload the request and check your choices.",
  APPROVAL_INVALID_JSON: "The answer arrived in an unreadable format. Reload AMC and try again.",
  APPROVAL_NOT_FOUND: "AMC cannot find this request. Open Approvals to find the current one.",
  APPROVAL_DIGEST_REQUIRED: "The reviewed fingerprint is missing. Reopen the full request before signing.",
  APPROVAL_INTERNAL: "AMC could not confirm the answer. Check the decision record before trying again.",
  AUTH_REQUIRED: "Your sign-in ended. Sign in again to answer.",
  INPUT_TOO_LARGE: "The answer is too long. Shorten your reason and try again.",
  WRITE_THROTTLED: "Too many changes arrived at once. Wait a minute and check the record.",
  A4_STEP_ORDER: "The project moved to another step. Open its current version.",
  A4_PROJECT_NOT_FOUND: "AMC cannot find this project. Check Agent projects.",
  A4_GATE_NOT_FOUND: "This review is missing. Open the project to find its current review.",
  A4_GATE_CLOSED: "This review is closed. Open its record to see how it ended.",
  A4_RETIRED: "This project is retired. Choose an active project.",
  A4_NOT_A_MEMBER: "You do not belong to this project. Ask its owner for access.",
  A4_SIGNING_UNAVAILABLE: "AMC cannot sign the project record. Ask an owner to check signing.",
  A4_REVISION_NOT_FOUND: "This version is missing. Open the current project.",
  A4_INTEGRITY_FAILED: "AMC could not verify the project record. Ask an owner to check it.",
  A4_ROUTE_NOT_FOUND: "AMC cannot find this project page. Reopen it from Agent projects.",
  A4_AUTH_REQUIRED: "Sign in to the workspace to review this project.",
  PRINCIPAL_UNRESOLVED: "The plan needs an active local account. Ask an owner to check the account.",
  PRINCIPAL_ROLE_INSUFFICIENT: "Your role cannot take this project step. Ask the project owner who can.",
  IDENTITY_CHECK_LIMITED: "This review needs a verified local account. Sign in on this computer.",
  ADMIN_TOKEN_REFUSED: "An admin token cannot identify a reviewer. Sign in with your own account.",
  INPUT_INVALID: "Check the fields and enter the required information before trying again.",
  QUERY_INVALID: "AMC could not read this link. Reopen the request from Approvals.",
  IDENTITY_FIELD_REFUSED: "AMC takes your name from your sign-in. Reopen this page and try again.",
  TRUST_FIELD_REFUSED: "AMC must check the record itself. Reopen this review from the project.",
  SECRET_IN_INPUT: "The answer may contain a secret. Remove any private keys or passwords.",
  REQUEST_CONFLICT: "This request number was used for another answer. Check the record and start again.",
  LEDGER_BACKEND_INCOMPLETE: "AMC cannot access the full record here. Ask the owner to check storage.",
  NATIVE_HUMAN_AUTH_REQUIRED: "Sign in as a person to review this request.",
  NATIVE_HOST_DENIED: "AMC does not recognise this address. Open the workspace from Studio.",
  NATIVE_ORIGIN_DENIED: "AMC refused the page that sent this answer. Open the request in Studio.",
  NATIVE_INTENT_REQUIRED: "The request is missing its browser confirmation. Reload AMC before answering.",
  NATIVE_ORIGIN_REQUIRED: "AMC could not identify the sending page. Open this request directly in Studio.",
  NATIVE_DEMO_APPROVAL_DENIED: "This is a demo. Sign in to a real workspace to decide.",
  ACCOUNT_NEEDED: "This action needs an account. Sign in or ask an owner to invite you.",
  REQUIRED_REVIEW_PENDING: "A required review is missing. Open the project to see who must review it.",
  NOTARY_UNREACHABLE: "The signing service is unavailable. Ask an owner to check the connection.",
  LEASE_REVOKE_FAILED: "Your no is recorded. Unlock AMC and try again to end the test access.",
  A4_VAULT_LOCKED: "The project needs an unlocked vault. Ask an owner to unlock AMC.",
  MEMORY_HIDDEN_TEXT: actionErrors.MEMORY_HIDDEN_TEXT,
  MEMORY_UNCONFIRMED: "Check the signed record before trying again.",
  APPROVAL_CALL_INCOMPLETE: "AMC could not show all of this call, so it cannot take a yes here. Read it in the terminal, or say no.",
  APPROVAL_CHANGED: changed, MEMORY_CHANGED: changed, A4_GATE_STALE: changed, A4_STALE_HEAD: changed, A4_GATE_SEQ_MISMATCH: changed,
  NATIVE_CSRF_REQUIRED: "Your sign-in changed. Open the request again.", APPROVAL_NOT_PENDING: "This request is no longer waiting.",
  APPROVAL_INITIATOR: "You started this work. Someone else must say yes.", APPROVAL_DUPLICATE: "You already answered.",
  A4_DUPLICATE_DECISION: "You already answered.", SOD_VIOLATION: "Someone else must say yes to this version.",
  RESOURCE_DRIFTED: "A rule or file changed. Ask for a new version.", FREEZE_ACTIVE: "Work is stopped. Answer when it starts again.",
  GATE_EXPIRING: "Less than a minute remains. Ask for a new request.", GATE_EXPIRED: "Time is up. Ask for a new request.",
  NAMES_COVERED: actionErrors.NAMES_COVERED,
  REASON_TOO_LONG: "Write at most 1,000 characters.",
  REASON_LOOKS_SECRET: "This looks like a password or a key. The AI would read it, and AMC would keep it. Write it without that.",
  PASSWORD_REFUSED: "AMC did not accept that password. Try again.", TLS_REQUIRED: "Use HTTPS or open AMC on this computer.",
  OWNER_REQUIRED: "Sign in as an owner on this computer.", NATIVE_READ_ONLY: "AMC is read-only until the list of people is repaired.",
  ESIGN_REQUIRED: "This needs a signature. Open the request again.", APPROVAL_CONTEXT_UNTRUSTED: "The rules changed. Ask for a new request.",
  CATALOG_RECOVERY_ONLY: "AMC was updated. First somebody must check what changed.",
  AMC_RESIDENCY_EGRESS_BLOCKED: "Open Agent projects to see why this project cannot be shown."
};

export function reasonText(reasons) {
  const code = Array.isArray(reasons) && reasons.find(key => Object.hasOwn(messages, key));
  return code ? messages[code] : "";
}

export function refusal(error) {
  const code = error?.code;
  if (code === "CHAT_YES_REFUSED" && error.message) return error.message;
  if (code === "A4_NOT_READY") {
    const detail = reasonText(error.data?.detail?.reasonCodes);
    if (detail) return detail;
  }
  return Object.hasOwn(messages, code) ? messages[code] : "";
}

export function message(error) {
  return refusal(error) || ({
    400: "AMC could not read this answer. Check the request.", 401: "You are signed out. Sign in again.",
    403: "Your role cannot do this. Ask an owner for help.", 404: "AMC does not know this request.",
    409: "AMC could not confirm this. Check the record before trying again.", 413: "Make the reason shorter.",
    423: "AMC is locked. Unlock it, then open the request again.", 429: "Too many requests. Wait a minute and try again."
  })[error?.status] || "AMC did not answer. Check that it is running and read the record before trying again.";
}
