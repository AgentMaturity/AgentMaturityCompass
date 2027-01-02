/**
 * "Yes, for this chat": the signed record of a yes that also covers the same step later in the same chat, for eight hours
 * at most. It holds a fingerprint of the step and never its words, and it names the signed yes that it stands on. A record
 * ends when a file for its end exists. That file counts without a signature too: it only ever takes a yes away, so neither
 * a locked vault nor a broken signature can keep one alive.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { USER_ROLES } from "../../auth/roles.js";
import { isoTimeSchema } from "../../contracts/v1/common.js";
import { readAgentRules } from "../../governor/agentRules.js";
import { readAndVerifyArtifactFileSignature, signArtifactBytesAsync } from "../../lifecycle/artifactSignature.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import { ensureDir, pathExists, writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { amcVersion } from "../../version.js";

export const STANDING_YES_MS = 8 * 60 * 60 * 1000;
const standingId = z.string().regex(/^syes_[a-f0-9]{24}$/);
export const permissionId = z.string().regex(/^sper_[a-f0-9]{24}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

const standingYesSchema = z.strictObject({
  schema: z.literal("amc.standing-yes/v1"),
  standingId,
  sessionId: z.string().min(1),
  agentId: z.string().min(1),
  /** One step word for word, every small change of this chat (smallChanges.ts), or the commands of this chat (commands.ts). */
  covers: z.enum(["step", "small-changes", "commands"]),
  /** The owner's permission for this folder that a yes for small changes stands on. Null: the one owner of the folder gave it, for this chat alone. */
  permissionId: permissionId.nullable(),
  /** Of the question that the person read. */
  toolName: z.string().min(1),
  actionClass: z.string().min(1),
  /** The step in this chat, see stepFingerprint in grant.ts. For small changes and for commands: this chat. */
  stepSha256: digest,
  /** The signed rules and the version of AMC when the yes was given. */
  rulesSha256: digest,
  /** The question that the person read, and the signed yes to it. Both null: small changes that the person allowed before the AI asked, so this record is the yes. */
  approvalRequestId: z.string().min(1).nullable(),
  approvalDecisionId: z.string().min(1).nullable(),
  givenBy: z.strictObject({ userId: z.string().min(1), username: z.string().min(1), roles: z.array(z.enum(USER_ROLES)).min(1),
    authentication: z.enum(["authenticated", "terminal"]) }),
  from: isoTimeSchema,
  until: isoTimeSchema
}).refine(({ covers, approvalRequestId, approvalDecisionId }) => (approvalRequestId === null) === (approvalDecisionId === null) && (approvalRequestId !== null || covers === "small-changes"),
  "Only a yes for small changes stands without a question.");
export type StandingYes = z.infer<typeof standingYesSchema>;

const endSchema = z.strictObject({ schema: z.literal("amc.standing-yes-end/v1"), standingId: z.union([standingId, permissionId]), endedBy: z.string().min(1), endedAt: isoTimeSchema });

export const standingDir = (workspace: string): string => join(workspace, ".amc", "governor", "standing-yes");
const endPath = (workspace: string, id: string): string => join(standingDir(workspace), "ended", `${z.union([standingId, permissionId]).parse(id)}.json`);

export const parseStandingYes = (raw: unknown): StandingYes => standingYesSchema.parse(raw);

/** One record, or null when it is missing, changed, unsigned or not of this form. */
export function loadStandingYes(workspace: string, id: string): StandingYes | null {
  if (!standingId.safeParse(id).success) return null;
  try {
    const read = readAndVerifyArtifactFileSignature({ workspace, path: join(standingDir(workspace), `${id}.json`), artifactKind: "standing-yes",
      requireDomainSeparated: true, maxArtifactBytes: 64 * 1024, maxSignatureBytes: 64 * 1024 });
    if (!read.valid || read.artifactBytes === null) return null;
    const record = standingYesSchema.parse(JSON.parse(read.artifactBytes.toString("utf8")));
    return record.standingId === id ? record : null;
  } catch { return null; }
}

/** Every record whose signature is right, the newest first. Whether one still holds says match.ts. */
export function listStandingYes(workspace: string): StandingYes[] {
  const dir = standingDir(workspace);
  if (!pathExists(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".json")).flatMap((name) => loadStandingYes(workspace, name.slice(0, -5)) ?? [])
    .sort((a, b) => b.from.localeCompare(a.from));
}

export const standingYesEnded = (workspace: string, id: string): boolean => pathExists(endPath(workspace, id));

/** Works at once. False when AMC could not sign the end: the yes is over all the same, and the caller can say so. */
export async function endStandingYes(workspace: string, id: string, endedBy: string): Promise<boolean> {
  const path = endPath(workspace, id);
  if (pathExists(path)) return true;
  const bytes = Buffer.from(`${JSON.stringify(endSchema.parse({ schema: "amc.standing-yes-end/v1", standingId: id, endedBy,
    endedAt: new Date().toISOString() }), null, 2)}\n`, "utf8");
  ensureDir(join(standingDir(workspace), "ended"));
  writeFileAtomic(path, bytes, 0o644);
  try {
    const signature = await signArtifactBytesAsync({ workspace, artifactKind: "standing-yes-end", bytes });
    writeFileAtomic(`${path}.sig`, `${JSON.stringify(signature, null, 2)}\n`, 0o644);
    return true;
  } catch { return false; }
}

const RULE_FILES = ["action-policy.yaml", "approval-policy.yaml", "tools.yaml", "budgets.yaml"] as const;

/** One fingerprint of everything that decides whether a step may run. Any change of it ends every yes for a chat. */
export function rulesFingerprint(workspace: string, agentId: string): string {
  const managed = loadManagedState(), own = readAgentRules(workspace, agentId);
  return sha256Hex(canonicalize({ amcVersion, files: RULE_FILES.map((name) => sha256Hex(readFileSync(join(workspace, ".amc", name)))),
    agent: { state: own.state, digest: own.digest }, organisation: managed.state === "active" ? managed.envelopeSha256 : managed.state }));
}
