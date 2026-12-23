import { approvalRequestBindingDigest, loadApprovalRequestRecord } from "../../approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../../approvals/approvalSchemas.js";
import { sha256Hex } from "../../utils/hash.js";
import type { ToolExecution } from "../toolTypes.js";
import { parsePatch } from "./applyPatchParse.js";
import { readBeforeWrite, refuseBeforeWrite, writeTarget } from "./fsWritePrimitives.js";
import { insideWorkspaceNoLinks } from "./workspacePath.js";

type Files = NonNullable<ApprovalRequestRecord["files"]>;
type Call = Pick<ToolExecution, "workspace" | "name" | "arguments" | "fileBoundary">;
type Target = { full: string; rel: string };
type Read = (path: string, op?: Files[number]["op"]) => Target & { before: Buffer | null };
const changed = "The file changed. Ask again.";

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

/** The gate calls this only after the path and policy guards have admitted the exact arguments. */
export function fileReview(call: Call): { reviewFiles?: () => Files } {
  if (!["fs.write", "fs.edit", "apply_patch"].includes(call.name)) return {};
  return { reviewFiles: () => {
    const files: Files = [];
    const add = (path: string, op?: Files[number]["op"]): void => {
      const { rel, before } = read(call, path);
      files.push({ op: op ?? (before === null ? "create" : "change"), path: rel, beforeSha256: digest(before) });
    };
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
    return files;
  } };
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
    catch { throw refuseBeforeWrite(changed); }
    const before = digest(actual.before);
    for (const files of reviews) {
      const expected = files[index];
      if (!expected || expected.path !== actual.rel || expected.op !== (op ?? (before === null ? "create" : "change"))
        || before !== expected.beforeSha256) throw refuseBeforeWrite(changed);
    }
    index++;
    return actual;
  };
}
