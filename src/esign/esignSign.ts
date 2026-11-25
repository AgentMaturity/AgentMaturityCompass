import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { activeUserRecord, authenticateUser } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { getMode } from "../mode/mode.js";
import { readNativeApprovalSession } from "../setup/nativeApprovalIdentity.js";
import { evaluateTime } from "../time/timeEvidence.js";
import { timestampDigest } from "../time/tsaClient.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { ruleMeanings, applicableEsignRule, floorEsignSelectors } from "./esignEnforce.js";
import { appendEsignatureRow, appendReauthFailure, type ReauthFailureReason } from "./esignLedger.js";
import { readEsignPolicy } from "./esignPolicy.js";
import { ESIGN_LIMITS, esignatureSha256, recordDigestOf, signingStatement } from "./esignRecord.js";
import { esignatureSchema, type EsignAttachment, type EsignRequirement, type EsignSelector, type SignedRecord } from "./esignSchemas.js";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";

const MAX_ATTEMPTS = 3;

export interface EsignIo {
  /** Prints the signing statement; the default writes to stderr. */
  readonly show: (text: string) => void;
  /** The hidden terminal prompt. There is no argument, environment variable or redirected-input path. */
  readonly readPassword: () => Promise<string>;
}

async function promptPassword(): Promise<string> {
  if (process.stdin.isTTY !== true) throw new Error("Signing reads the password only from a terminal.");
  const inquirer = (await import("inquirer")).default;
  const prompt = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
  const answer = await prompt<{ password: string }>([{ type: "password", name: "password", mask: "*", message: "Password to sign:" }]);
  return answer.password;
}

const defaultIo: EsignIo = { show: text => process.stderr.write(`${text}\n`), readPassword: promptPassword };

function personGate(workspace: string): void {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`An electronic signature needs a person at their own interactive terminal, and ${operatorRefusalText(operator)}. Nothing was signed.`);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Electronic signatures require signed evidence; unset AMC_NO_SIGN. Nothing was signed.");
}

/** Allowed meanings, roles and policy reference: the request's fixed requirement, else the policy or floor rule for the kind. */
function signingRule(workspace: string, requirement: EsignRequirement | null, selector: EsignSelector | null) {
  const policy = readEsignPolicy(workspace);
  if (policy.state === "invalid") throw new Error(`The esign policy cannot be read: ${policy.missing}`);
  if (requirement !== null) return { meanings: requirement.meanings, roles: requirement.roles as readonly string[] | null, policy: requirement.policy };
  const verified = policy.state === "verified" ? policy : null;
  const applied = selector === null ? null : applicableEsignRule([selector], policy, floorEsignSelectors());
  const orgMeanings = verified?.policy.meanings?.map(meaning => meaning.id) ?? [];
  return {
    meanings: applied?.rule?.meanings !== undefined ? ruleMeanings(verified?.policy ?? null, applied.rule.meanings)
      : [...ruleMeanings(verified?.policy ?? null, undefined), ...ruleMeanings(verified?.policy ?? null, orgMeanings)],
    roles: applied?.rule?.roles ?? null,
    policy: verified !== null && applied?.rule !== null && applied !== null ? { sequence: verified.sequence, policySha256: verified.policySha256 } : null
  };
}

function failureReason(result: ReturnType<typeof authenticateUser>, userId: string): ReauthFailureReason {
  if (result.ok) return "user-mismatch";
  return result.error === "user revoked" ? "user-revoked" : result.user !== null && result.user.userId !== userId ? "user-mismatch" : "invalid-credentials";
}

/**
 * Design 5.1 steps 2 to 8: person gate, signed-in principal re-read from the signed users file, statement, hidden
 * password re-entry (three tries, each failure an audit row), optional TSA token, then the ESIGNATURE ledger row.
 * The password is never stored, logged or recorded; what was verified is.
 */
export async function makeEsignature(input: {
  workspace: string; sessionTokenFile: string; meaning: string; record: SignedRecord;
  request: ApprovalRequestRecord | null; requirement: EsignRequirement | null; selector: EsignSelector | null; io?: EsignIo;
}): Promise<EsignAttachment> {
  const { workspace } = input;
  const io = input.io ?? defaultIo;
  personGate(workspace);
  const session = readNativeApprovalSession(workspace, input.sessionTokenFile);
  const principal = sessionPrincipal(workspace, input.sessionTokenFile);
  if (principal.roles.includes("AGENT")) throw new Error("An agent account can never sign. Nothing was signed.");
  const user = activeUserRecord(workspace, principal.userId);
  if (user === null) throw new Error("The signed-in user is not active. Nothing was signed.");
  const rule = signingRule(workspace, input.requirement, input.selector);
  const meaning = rule.meanings.find(candidate => candidate.id === input.meaning);
  if (meaning === undefined) throw new Error(`The meaning ${JSON.stringify(input.meaning)} is not allowed here; choose one of: ${rule.meanings.map(m => m.id).join(", ")}.`);
  if (rule.roles !== null && !principal.roles.some(role => rule.roles!.includes(role))) {
    throw new Error(`The signer needs one of the roles ${rule.roles.join(", ")}. Nothing was signed.`);
  }
  let osUser = "";
  try { osUser = userInfo().username; } catch { /* an account without a passwd entry names no OS user */ }
  const draft = {
    schema: "amc.esignature/v1" as const,
    signatureId: `esig_${randomBytes(16).toString("hex")}`,
    record: input.record,
    recordDigest: recordDigestOf(input.record),
    meaning,
    signer: {
      userId: principal.userId, username: principal.username, printedName: principal.username, rolesAtSigning: principal.roles as UserRole[],
      usersFileSha256: sha256Hex(readContained(workspace, ".amc/users.yaml", 4 * 1024 * 1024)),
      provisioning: user.createdBy ? "created-by-principal" as const : "self-provisioned" as const
    },
    policy: rule.policy,
    attestation: "workspace-key" as const,
    workspaceId: workspaceIdFromDirectory(workspace)
  };
  const statement = signingStatement({ record: draft.record, meaning, printedName: draft.signer.printedName, username: draft.signer.username, request: input.request });
  io.show([statement, ...ESIGN_LIMITS].join("\n"));
  let failedAttempts = 0;
  for (;;) {
    const password = await io.readPassword();
    const result = authenticateUser({ workspace, username: principal.username, password });
    if (result.ok && result.user?.userId === principal.userId) break;
    appendReauthFailure(workspace, { userId: principal.userId, reason: password === "" ? "no-password" : failureReason(result, principal.userId),
      attempt: failedAttempts + 1, recordDigest: draft.recordDigest });
    failedAttempts += 1;
    if (failedAttempts >= MAX_ATTEMPTS) throw new Error("The password was not accepted three times; each attempt was recorded. Nothing was signed.");
    io.show("The password was not accepted. Try again.");
  }
  const signedAt = new Date().toISOString();
  const record = esignatureSchema.parse({
    ...draft, signedAt, statementSha256: sha256Hex(statement),
    reauth: { method: "password", identification: "session", sessionDigest16: sha256Hex(session.token).slice(0, 16),
      sessionIssuedTs: session.payload.issuedTs, passwordChangedTs: user.passwordChangedTs ?? null, failedAttempts,
      operator: { tty: true, mode: getMode(workspace), osUser } }
  });
  const stamp = await timestampDigest(workspace, esignatureSha256(record));
  if (stamp.config.required && stamp.grant === null) {
    throw new Error(`time.required is set and no TSA granted a verified token (${stamp.failures.join("; ") || "no TSA answered"}). Nothing was signed.`);
  }
  const time = evaluateTime({ claimedAt: signedAt, upper: stamp.grant?.attested ?? null, toleranceMinutes: stamp.config.toleranceMinutes }).time;
  return { record, chain: appendEsignatureRow(workspace, record, time) };
}
