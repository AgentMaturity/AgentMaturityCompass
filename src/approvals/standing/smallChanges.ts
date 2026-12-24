/**
 * "Small changes without a question": which changes they are, and the signed permission of an owner for this folder. The
 * permission alone runs nothing. It only lets a person say yes to the small changes of one chat, see grant.ts.
 */
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { activeUserRecord } from "../../auth/authApi.js";
import { isoTimeSchema } from "../../contracts/v1/common.js";
import { readAndVerifyArtifactFileSignature } from "../../lifecycle/artifactSignature.js";
import { INSTRUCTION_FILES } from "../../shield/agentConfigScanner.js";
import { foldName } from "../../toolhub/protectedPaths.js";
import { pathExists } from "../../utils/fs.js";
import type { ApprovalRequestRecord } from "../approvalSchemas.js";
import { endStandingYes, permissionId, standingDir, standingYesEnded } from "./record.js";

/** AMC's own tools for files. A tool of a server asks each time, whatever kind of action it names. */
const FILE_TOOLS = new Set(["fs.write", "fs.edit", "apply_patch"]);

/** Folders and files that decide what programs start, or what an AI is told. Compared without capital letters. */
const FOLDERS = new Set([".github", ".gitlab", ".circleci", ".githooks", ".husky", ".vscode", ".idea", ".devcontainer", ".claude", ".codex", ".cursor", ".gemini", "amc-control-plans"]);
const FILES = new Set(["amcconfig.yaml", "amc-bom.json", ".gitlab-ci.yml", "jenkinsfile", ".envrc", ".mcp.json", "mcp.json", ".gitattributes", ".gitmodules", ".npmrc", ".pre-commit-config.yaml", "lefthook.yml",
  "package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml", "deno.json", "pyproject.toml", "setup.py", "setup.cfg", "tox.ini", "conftest.py",
  "cargo.toml", "build.rs", "go.mod", "pom.xml", "gemfile", "rakefile", "makefile", "gnumakefile", "cmakelists.txt", "justfile", "taskfile.yml", "skill.md"]);
const NAMES = [/^\.env(\.|$)/, /^\.yarnrc(\.|$)/, /^\.pnpmfile\./, /^(docker|container)file(\.|$)/, /^(docker-)?compose.*\.ya?ml$/, /\.config\.[cm]?[jt]s$/, /^(build|settings)\.gradle/, /^(gradlew|mvnw)(\.|$)/, /\.mdc$/];

/** `path` stands in the signed question: inside this folder, with every link and `..` followed. */
export function asksEachTime(path: string): boolean {
  const parts = path.split("/").map(foldName), name = parts.at(-1)!;
  return parts.some((part) => FOLDERS.has(part)) || FILES.has(name) || INSTRUCTION_FILES.has(name) || NAMES.some((pattern) => pattern.test(name));
}

/** A new or changed file of AMC's own tools. Deleting and moving ask, and so does every file of the lists above. */
export function isSmallChange({ toolName, actionClass, files }: Pick<ApprovalRequestRecord, "toolName" | "actionClass" | "files">): boolean {
  return FILE_TOOLS.has(toolName) && actionClass === "WRITE_LOW" && files !== undefined && files.length > 0
    && files.every(({ op, path }) => op !== "delete" && !asksEachTime(path));
}

const permissionSchema = z.strictObject({
  schema: z.literal("amc.small-changes-permission/v1"),
  permissionId,
  givenBy: z.strictObject({ userId: z.string().min(1), username: z.string().min(1) }),
  from: isoTimeSchema
});
export type SmallChangesPermission = z.infer<typeof permissionSchema>;

const permissionDir = (workspace: string): string => join(standingDir(workspace), "folder");

function load(workspace: string, id: string): SmallChangesPermission | null {
  try {
    const read = readAndVerifyArtifactFileSignature({ workspace, path: join(permissionDir(workspace), `${permissionId.parse(id)}.json`), artifactKind: "small-changes-permission",
      requireDomainSeparated: true, maxArtifactBytes: 64 * 1024, maxSignatureBytes: 64 * 1024 });
    if (!read.valid || read.artifactBytes === null) return null;
    const permission = permissionSchema.parse(JSON.parse(read.artifactBytes.toString("utf8")));
    return permission.permissionId === id && !standingYesEnded(workspace, id)
      && activeUserRecord(workspace, permission.givenBy.userId)?.roles.includes("OWNER") === true ? permission : null;
  } catch { return null; }
}

/** The permission that holds now, or null. It ends when its owner is no owner any more. */
export function smallChangesPermission(workspace: string): SmallChangesPermission | null {
  const dir = permissionDir(workspace);
  if (!pathExists(dir)) return null;
  for (const name of readdirSync(dir)) {
    const permission = name.endsWith(".json") ? load(workspace, name.slice(0, -5)) : null;
    if (permission !== null) return permission;
  }
  return null;
}

/** An owner allows it for this folder. The caller has checked who that is and that they read what it means. */
export async function allowSmallChanges(workspace: string, userId: string): Promise<SmallChangesPermission> {
  const held = smallChangesPermission(workspace);
  if (held !== null) return held;
  const owner = activeUserRecord(workspace, userId);
  if (owner === null || !owner.roles.includes("OWNER")) throw new Error("Only an owner can allow this.");
  const permission = permissionSchema.parse({ schema: "amc.small-changes-permission/v1", permissionId: `sper_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    givenBy: { userId: owner.userId, username: owner.username }, from: new Date().toISOString() });
  const { publishSignedRecord } = await import("../../governor/boundRecords.js");
  await audit(workspace, "SMALL_CHANGES_ALLOWED", permission, owner.username);
  await publishSignedRecord(workspace, permissionDir(workspace), permission.permissionId, permission, "small-changes-permission");
  return permission;
}

/** Ends it at once, and with it every yes for small changes. False when AMC could not sign or record the end. */
export async function endSmallChanges(workspace: string, permission: SmallChangesPermission, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, permission.permissionId, endedBy);
  try { await audit(workspace, "SMALL_CHANGES_ENDED", permission, endedBy); } catch { return false; }
  return signed;
}

async function audit(workspace: string, auditType: string, permission: SmallChangesPermission, username: string): Promise<void> {
  const { writeStudioAuditEvent } = await import("../../studio/studioAudit.js");
  writeStudioAuditEvent({ workspace, auditType, severity: "MEDIUM", payload: { permissionId: permission.permissionId, username } });
}
