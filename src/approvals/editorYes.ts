/**
 * "Let this editor show AMC's questions and send your answer": the signed permission of the person at the terminal, for one
 * editor and one folder. It says no yes. A yes that the editor sends has its own signed question and its own signed
 * answer. That answer says that nobody signed in, and names this permission. So it counts only here, only while the
 * permission holds, and only where the rules leave the step to the one person at this computer.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isoTimeSchema } from "../contracts/v1/common.js";
import { readAndVerifyArtifactFileSignature } from "../lifecycle/artifactSignature.js";
import { approvalRuleForCall } from "../rules/callRule.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { loadApprovalPolicy } from "./approvalPolicyEngine.js";
import { terminalApproverAllowed } from "./approvalQuorum.js";
import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "./approvalSchemas.js";
import { endStandingYes, permissionId, standingDir, standingYesEnded } from "./standing/record.js";

export const EDITOR_NAMES = { zed: "Zed", jetbrains: "JetBrains" } as const;
export type EditorName = keyof typeof EDITOR_NAMES;
export const editorNamed = (typed: string): EditorName | null => Object.hasOwn(EDITOR_NAMES, typed.toLowerCase()) ? typed.toLowerCase() as EditorName : null;

const permissionSchema = z.strictObject({
  schema: z.literal("amc.editor-permission/v1"),
  permissionId,
  editor: z.enum(["zed", "jetbrains"]),
  /** The place of the folder. A copy of the folder somewhere else asks again. */
  folderSha256: z.string().regex(/^[a-f0-9]{64}$/),
  givenBy: z.string().min(1),
  from: isoTimeSchema
});
export type EditorPermission = z.infer<typeof permissionSchema>;

const dirOf = (workspace: string): string => join(standingDir(workspace), "editors");
const placeOf = (workspace: string): string => sha256Hex(realpathSync(workspace));

function load(workspace: string, id: string): EditorPermission | null {
  try {
    const read = readAndVerifyArtifactFileSignature({ workspace, path: join(dirOf(workspace), `${permissionId.parse(id)}.json`), artifactKind: "editor-permission",
      requireDomainSeparated: true, maxArtifactBytes: 64 * 1024, maxSignatureBytes: 64 * 1024 });
    if (!read.valid || read.artifactBytes === null) return null;
    const permission = permissionSchema.parse(JSON.parse(read.artifactBytes.toString("utf8")));
    return permission.permissionId === id && permission.folderSha256 === placeOf(workspace) && !standingYesEnded(workspace, id) ? permission : null;
  } catch { return null; }
}

/** The permissions that hold now, read anew each time, so taking one back works at once. */
export function editorPermissions(workspace: string): EditorPermission[] {
  const dir = dirOf(workspace);
  if (!pathExists(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".json")).flatMap((name) => load(workspace, name.slice(0, -5)) ?? []);
}
export const editorPermission = (workspace: string, editor: EditorName): EditorPermission | null => editorPermissions(workspace).find((one) => one.editor === editor) ?? null;

/** The caller has asked the person at the terminal, and the key of the folder is open. */
export async function allowEditor(workspace: string, editor: EditorName, givenBy: string): Promise<EditorPermission> {
  const permission = permissionSchema.parse({ schema: "amc.editor-permission/v1", permissionId: `sper_${randomUUID().replace(/-/g, "").slice(0, 24)}`, editor,
    folderSha256: placeOf(workspace), givenBy, from: new Date().toISOString() });
  const { publishSignedRecord } = await import("../governor/boundRecords.js");
  await audit(workspace, "EDITOR_QUESTIONS_ALLOWED", permission, givenBy);
  await publishSignedRecord(workspace, dirOf(workspace), permission.permissionId, permission, "editor-permission");
  return permission;
}

/** Ends it at once, also in a chat that is open in the editor. False when AMC could not sign or record the end. */
export async function endEditor(workspace: string, permission: EditorPermission, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, permission.permissionId, endedBy);
  try { await audit(workspace, "EDITOR_QUESTIONS_ENDED", permission, endedBy); } catch { return false; }
  return signed;
}

async function audit(workspace: string, auditType: string, { permissionId: id, editor }: EditorPermission, username: string): Promise<void> {
  const { writeStudioAuditEvent } = await import("../studio/studioAudit.js");
  writeStudioAuditEvent({ workspace, auditType, severity: "MEDIUM", payload: { permissionId: id, editor, username } });
}

/** The rules leave this step to the one person at this computer: the question's own rule, and the signed rule of today. */
export function editorMayAnswer(workspace: string, request: ApprovalRequestRecord): boolean {
  try {
    return request.effectiveMode === "EXECUTE" && terminalApproverAllowed(request) && terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(workspace), request));
  } catch { return false; }
}

/** Whether this answer, or the answer that is about to be written, stands on a permission for an editor that holds now. */
export function answeredInEditor(workspace: string, request: ApprovalRequestRecord,
  row: Pick<ApprovalDecisionRecord, "editor" | "userId" | "authentication" | "requestDigestSha256" | "decision">): boolean {
  if (row.editor === undefined || row.authentication !== "self-asserted" || row.decision !== "APPROVE_EXECUTE"
    || row.requestDigestSha256 !== approvalRequestBindingDigest(request) || !editorMayAnswer(workspace, request)) return false;
  const held = editorPermission(workspace, row.editor.name);
  return held !== null && held.permissionId === row.editor.permission && held.givenBy === row.userId;
}
