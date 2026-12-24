import { approvalRequestBindingDigest, loadApprovalRequestRecord } from "../../approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../../approvals/approvalSchemas.js";
import { sha256Hex } from "../../utils/hash.js";
import { ReviewedFileChanged, type ToolExecution } from "../toolTypes.js";
import type { ReadBeforeEditLedger } from "./readBeforeEdit.js";
import { parsePatch } from "./applyPatchParse.js";
import { readBeforeWrite, refuseBeforeWrite, writeTarget } from "./fsWritePrimitives.js";
import { insideWorkspaceNoLinks } from "./workspacePath.js";

type Files = NonNullable<ApprovalRequestRecord["files"]>;
type Call = Pick<ToolExecution, "workspace" | "name" | "arguments" | "fileBoundary">;
type Target = { full: string; rel: string };
type Read = (path: string, op?: Files[number]["op"]) => Target & { before: Buffer | null };

function read(call: Call, path: string): Target & { before: Buffer | null } {
  let target: Target;
  try {
    target = call.name === "apply_patch" ? insideWorkspaceNoLinks(call.workspace, path) : writeTarget(call.workspace, path, call.fileBoundary);
  } catch (error) {
    throw refuseBeforeWrite(error instanceof Error ? error.message : String(error));
  }
  return { ...target, before: readBeforeWrite(target.full, path, call.fileBoundary) };
}

const digest = (bytes: Buffer | null): string | null => bytes === null ? null : sha256Hex(bytes);

/** Use the same paths and confined snapshots as the review, after the path and policy guards. */
export function unreadEdit(call: ToolExecution, ledger: ReadBeforeEditLedger): string | null {
  if (!["fs.write", "fs.edit", "apply_patch"].includes(call.name)) return null;
  try {
    let refusal: string | null = null;
    eachFile(call, (path) => {
      if (refusal) return;
      const { full, before } = read(call, path);
      if (before === null) return;
      const current = sha256Hex(before);
      const verdict = ledger.mayEdit(call.agentId, full, current, { current });
      if (!verdict.ok) refusal = verdict.reason;
    });
    return refusal;
  } catch (error) {
    return error instanceof Error ? error.message : "AMC could not check the files to review.";
  }
}

/** The gate calls this only after the path and policy guards have admitted the exact arguments. */
export function fileReview(call: Call): { reviewFiles?: () => Files } {
  if (!["fs.write", "fs.edit", "apply_patch"].includes(call.name)) return {};
  return { reviewFiles: () => {
    const files: Files = [];
    eachFile(call, (path, op) => {
      const { rel, before } = read(call, path);
      files.push({ op: op ?? (before === null ? "create" : "change"), path: rel, beforeSha256: digest(before) });
    });
    return files;
  } };
}

/** Each file that a write names, also for the hooks (src/extensions/hookFiles.ts). It throws when it cannot tell them. */
export function eachFile(call: Call, add: (path: string, op?: Files[number]["op"]) => void): void {
  if (call.name === "apply_patch" && typeof call.arguments.patch === "string") {
    for (const section of parsePatch(call.arguments.patch)) {
      if (section.kind === "update" && section.moveTo !== null) {
        add(section.path, "delete");
        add(section.moveTo, "create");
      } else add(section.path, section.kind === "add" ? "create" : section.kind === "delete" ? "delete" : "change");
    }
  } else if (call.name !== "apply_patch" && typeof call.arguments.path === "string") {
    add(call.arguments.path, call.name === "fs.edit" ? "change" : undefined);
  } else throw refuseBeforeWrite("AMC could not identify the files to review.");
}

/** Reuse the writer's phase-one bytes. The pinned commit checks the same bytes again before publishing. */
export function reviewedRead(execution: ToolExecution): Read {
  const grants = execution.authorization?.record.authority.approvals ?? [];
  if (grants.length === 0) return path => read(execution, path);
  const reviews = grants.map(grant => {
    const request = loadApprovalRequestRecord({ workspace: execution.workspace, agentId: execution.agentId,
      approvalRequestId: grant.approvalRequestId, requireValidSignature: true });
    if (!request.files || approvalRequestBindingDigest(request) !== grant.requestBindingDigest)
      throw refuseBeforeWrite("AMC could not verify the approved files. Ask again.");
    return request.files;
  });
  let index = 0;
  return (path, op) => {
    let actual: ReturnType<Read>;
    try { actual = read(execution, path); }
    catch { throw new ReviewedFileChanged(); }
    const before = digest(actual.before);
    for (const files of reviews) {
      const expected = files[index];
      if (!expected || expected.path !== actual.rel || expected.op !== (op ?? (before === null ? "create" : "change"))
        || before !== expected.beforeSha256) throw new ReviewedFileChanged();
    }
    index++;
    return actual;
  };
}
