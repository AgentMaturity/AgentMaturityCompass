/**
 * Which acts need a signature, as House rules shows it, and the one change an owner makes there: one more act. The page
 * takes no signature away and loosens none: a wish names only acts that need none yet, and the signed file stays as it
 * is with the new rules at its end. Everything else needs the terminal (`amc esign policy install`).
 */
import YAML from "yaml";
import { z } from "zod";
import { loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { assertVersionApprovalPerson } from "../approvals/nativeUpdateGrant.js";
import { activeUserRecord, listUsers } from "../auth/authApi.js";
import { WHAT } from "../governor/workingRules.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import type { ActionClass } from "../types.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { applicableEsignRule, floorEsignSelectors, ruleMeanings } from "./esignEnforce.js";
import { ESIGN_POLICY_PATH, MAX_ESIGN_POLICY_BYTES, readEsignPolicy, type EsignPolicyState } from "./esignPolicy.js";
import { EsignPolicyRefusal, installEsignPolicy } from "./esignPolicyAdmin.js";
import { CLOSED_MEANINGS, esignSelectorSchema, hexDigestSchema, type EsignSelector } from "./esignSchemas.js";

interface Act { readonly select: EsignSelector; readonly what: string; /** The kind of action behind the yes. Null: no yes, a paper. */ readonly kind: ActionClass | null }
const NAMED: readonly Act[] = [
  { select: "approval:version", what: "Putting a new version of an agent into use", kind: "SECURITY" },
  { select: "approval:subject-erasure", what: "Erasing what AMC keeps about a person", kind: "WRITE_HIGH" },
  { select: "validation-package", what: "An evidence package for an auditor", kind: null }
];
// Signing any file (`record-digest`) is a choice of the person who does it, so it is no act that waits for a signature.
const ACTS: readonly Act[] = [...(Object.keys(WHAT) as ActionClass[]).map((kind): Act => ({ select: `approval:class:${kind}`, what: WHAT[kind], kind })), ...NAMED];
const selectorsOf = ({ select, kind }: Act): EsignSelector[] => kind === null || select === `approval:class:${kind}` ? [select] : [select, `approval:class:${kind}`];

export interface SignedAct {
  readonly select: EsignSelector; readonly what: string; readonly needs: boolean;
  /** The words one of which stands under the signature, and who may sign. Empty: nothing is asked. Roles null: whoever may say yes. */
  readonly meanings: readonly string[]; readonly roles: readonly string[] | null;
  /** The organisation asks for it, whatever this folder says. */
  readonly organisation: boolean;
  /** It needs one because its kind of action does. */
  readonly byKind: string | null;
}
export interface SignatureRules {
  readonly state: "signed" | "missing" | "not signed"; readonly digest: string | null; readonly setOn: "page" | "terminal" | null;
  readonly meanings: readonly { readonly id: string; readonly label: string }[]; readonly acts: readonly SignedAct[];
}

const allMeanings = (policy: EsignPolicyState): { id: string; label: string }[] => {
  const own = policy.state === "verified" ? policy.policy : null;
  return ruleMeanings(own, [...CLOSED_MEANINGS, ...own?.meanings?.map(({ id }) => id) ?? []]);
};

function signedActs(policy: EsignPolicyState): SignedAct[] {
  const own = policy.state === "verified" ? policy.policy : null, floor = floorEsignSelectors();
  return ACTS.map((act) => {
    const applied = applicableEsignRule(selectorsOf(act), policy, floor);
    return { select: act.select, what: act.what, needs: applied !== null, meanings: applied === null ? [] : ruleMeanings(own, applied.rule?.meanings).map(({ label }) => label),
      roles: applied?.rule?.roles ?? null, organisation: applied?.floor === true, byKind: applied === null || applied.selector === act.select || act.kind === null ? null : WHAT[act.kind] };
  });
}

/** For everybody who reads House rules. When AMC cannot check the rules it shows none, because approvals stop then too. */
export function signatureRules(workspace: string): SignatureRules {
  const nothing = { state: "not signed" as const, digest: null, setOn: null, meanings: [], acts: [] };
  try {
    const policy = readEsignPolicy(workspace);
    if (policy.state === "invalid") return nothing;
    const verified = policy.state === "verified" ? policy : null;
    return { state: verified ? "signed" : "missing", digest: verified?.policySha256 ?? null, setOn: verified?.by ?? null, meanings: allMeanings(policy), acts: signedActs(policy) };
  } catch { return nothing; }
}

/** `expected`: the digest of the rules the owner saw, or null when there were none. No field here can name an act to take out. */
export const signatureWish = z.strictObject({
  add: z.array(esignSelectorSchema).min(1).max(ACTS.length), meanings: z.array(z.string().min(1).max(70)).min(1).max(36),
  expected: hexDigestSchema.nullable(), password: z.string().min(1).max(1_024)
});
export type SignatureWish = z.infer<typeof signatureWish>;
const NOTHING = "Nothing was changed.";

/** Somebody active here has to be able to give the signature. Otherwise the act could never run again. */
function somebodyCouldSign(workspace: string, { kind }: Act): boolean {
  const allowed = kind === null ? null : loadVerifiedApprovalPolicy(workspace).policy?.approvalPolicy.actionClasses[kind]?.rolesAllowed ?? [];
  return listUsers(workspace).some(({ status, roles }) => status === "ACTIVE" && !roles.includes("AGENT") && (allowed === null || roles.some((role) => allowed.includes(role))));
}

/** The whole new file: the signed bytes of today with one more rule for each act. Throws when the wish does not fit what holds now. */
function fileWith(workspace: string, { add, meanings, expected }: SignatureWish): Buffer {
  const policy = readEsignPolicy(workspace);
  if (policy.state === "invalid") throw new StepRefusal(409, "RULES_NOT_TRUSTED", `AMC cannot check the signing rules, so it changes none. Run amc esign policy show in a terminal. ${NOTHING}`);
  if ((policy.state === "verified" ? policy.policySha256 : null) !== expected) throw changedMeanwhile("RULES_CHANGED");
  const known = allMeanings(policy).map(({ id }) => id), acts = signedActs(policy);
  if (meanings.some((id) => !known.includes(id)) || new Set(meanings).size !== meanings.length || new Set(add).size !== add.length) throw new StepRefusal(400, "INPUT_INVALID", `AMC did not understand this request. Open the page again. ${NOTHING}`);
  for (const select of add) {
    const act = ACTS.find((one) => one.select === select);
    if (act === undefined) throw new StepRefusal(400, "INPUT_INVALID", `AMC has no choice for this act here. ${NOTHING}`);
    // A second rule for an act that needs a signature already could ask for less than the first one.
    if (acts.find((one) => one.select === select)!.needs) throw new StepRefusal(409, "SIGNATURE_STANDS", `${act.what}: this needs a signature already. Changing that needs the terminal: amc esign policy install. ${NOTHING}`);
    if (!somebodyCouldSign(workspace, act)) throw new StepRefusal(409, "NOBODY_COULD_SIGN", `${act.what}: Nobody here could sign this. Invite someone first. ${NOTHING}`);
  }
  const rules = add.map((select) => ({ select, meanings: [...meanings] }));
  if (policy.state === "absent") return Buffer.from(YAML.stringify({ schema: "amc.esign-policy/v1", rules, reauthentication: { method: "password" } }));
  const bytes = readContained(workspace, ESIGN_POLICY_PATH, MAX_ESIGN_POLICY_BYTES);
  if (sha256Hex(bytes) !== policy.policySha256) throw changedMeanwhile("RULES_CHANGED");
  const file = YAML.parseDocument(bytes.toString("utf8"));
  for (const rule of rules) file.addIn(["rules"], file.createNode(rule));
  return Buffer.from(file.toString());
}

/** Signs the wish of the owner who signed in at this computer. `stillThere` answers for the session, at every check. */
export async function addSignatures(input: { workspace: string; owner: LocalOwner; wish: SignatureWish; stillThere: () => boolean }): Promise<void> {
  const { workspace, owner, wish, stillThere } = input;
  try { assertVersionApprovalPerson(workspace, "This"); } catch {
    throw new StepRefusal(409, "SIGNING_RULES_REFUSED", `An AI started this AMC, or the folder is in agent mode, so the signing rules stay. Start AMC yourself with amc up. ${NOTHING}`);
  }
  fileWith(workspace, wish); // what stands in the way costs no try of the password
  await owner.confirm(wish.password, { about: "signing rules", nothing: NOTHING });
  try {
    await installEsignPolicy({ workspace, bytes: fileWith(workspace, wish), person: { by: "page", read: () => {
      const user = stillThere() ? activeUserRecord(workspace, owner.userId) : null;
      if (user === null || user.username !== owner.username) throw new EsignPolicyRefusal("You are not signed in as an owner any more.");
      return user;
    } } });
  } catch (error) {
    if (error instanceof StepRefusal || isVaultLockedError(error)) throw error;
    if (error instanceof EsignPolicyRefusal) throw new StepRefusal(409, "SIGNING_RULES_REFUSED", `${error.message} ${NOTHING}`);
    throw new StepRefusal(409, "SIGNING_RULES_STOPPED", "AMC could not finish this. Look at the list again to see what holds now.");
  }
}
