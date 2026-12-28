/**
 * "Small changes without a question": which changes they are, and the signed permission of an owner for this folder. The
 * permission alone runs nothing. It only lets a person say yes to the small changes of one chat, see grant.ts.
 */
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { activeUserRecord, assertNoUsers, listUsers } from "../../auth/authApi.js";
import { isoTimeSchema } from "../../contracts/v1/common.js";
import { readAndVerifyArtifactFileSignature } from "../../lifecycle/artifactSignature.js";
import { loadInstructionFiles } from "../../prompt/context/instructionFiles.js";
import { INSTRUCTION_FILE_NAMES, LOCAL_OVERLAY_FILE_NAMES } from "../../prompt/context/instructionPrecedence.js";
import { INSTRUCTION_FILES } from "../../shield/agentConfigScanner.js";
import { PROGRAM_PLACES } from "../../sandbox/closedPlaces.js";
import { copyOfChat } from "../../session/chatCopyRow.js";
import { isClosedPath } from "../../toolhub/closedPaths.js";
import { nameInChat, nameInFolder } from "../../toolhub/copyPlaces.js";
import { foldName } from "../../toolhub/protectedPaths.js";
import { containedExists } from "../../utils/containedFs.js";
import { pathExists } from "../../utils/fs.js";
import type { ApprovalRequestRecord } from "../approvalSchemas.js";
import { endStandingYes, listStandingYes, permissionId, standingDir, standingYesEnded, type StandingYes } from "./record.js";

/** AMC's own tools for files. A tool of a server asks each time, whatever kind of action it names. */
const FILE_TOOLS = new Set(["fs.write", "fs.edit", "apply_patch"]);

/** Folders and files that decide what programs start, or what an AI is told, on top of the places that no command may change (closedPlaces.ts). Compared without capital letters. */
const FOLDERS = new Set([...PROGRAM_PLACES, ".github", ".gitlab", ".circleci", ".buildkite", ".githooks", ".devcontainer", ".cargo", ".mvn", ".yarn",
  ".agents", ".windsurf", ".clinerules", ".opencode", "amc-control-plans"]);
const FILES = new Set([...INSTRUCTION_FILES, ...[...INSTRUCTION_FILE_NAMES, ...LOCAL_OVERLAY_FILE_NAMES].map(foldName), "skill.md",
  "amcconfig.yaml", "amc-bom.json", "mcp.json", ".gitattributes", ".gitmodules",
  ".gitlab-ci.yml", ".travis.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", "jenkinsfile", ".pre-commit-config.yaml", "lefthook.yml", "lefthook.yaml",
  "package.json", "npm-shrinkwrap.json", "pnpm-workspace.yaml", "deno.json", "deno.jsonc", "bunfig.toml", "nodemon.json",
  "pyproject.toml", "setup.py", "setup.cfg", "tox.ini", "pytest.ini", "conftest.py", "noxfile.py", "pipfile",
  "cargo.toml", "build.rs", "go.mod", "go.sum", "go.work", "pom.xml", "composer.json", "gemfile", "rakefile", "makefile", "gnumakefile", "cmakelists.txt", "justfile", "taskfile.yml", "taskfile.yaml", "procfile", "vagrantfile"]);
const NAMES = [/^\.env(\.|$)/, /^\..*rc(\.|$)/, /^\.pnpmfile\./, /[.-]lock(b|file|\.(json|ya?ml|hcl))?$/, /^requirements.*\.txt$/, /^(docker|container)file(\.|$)/, /^(docker-)?compose.*\.ya?ml$/,
  /\.config\.[cm]?[jt]s$/, /^(gulp|grunt)file\./, /\.gradle(\.kts)?$/, /^gradle.*\.properties$/, /^(gradlew|mvnw)(\.|$)/, /\.(mk|cmake|mdc)$/];

/** `path` stands in the signed question: inside this folder, with every link and `..` followed. */
export function asksEachTime(path: string): boolean {
  const parts = path.split("/").map(foldName), name = parts.at(-1)!;
  return isClosedPath(path) || parts.some((part) => FOLDERS.has(part)) || FILES.has(name) || NAMES.some((pattern) => pattern.test(name));
}

/**
 * The question with its files by the names that they have in the folder. A chat in a copy of the folder changes only the files
 * of that copy (src/tools/chatCopy.ts), and each counts as the file of the folder that it stands for. A file in any other copy
 * keeps its whole place, and there everything asks.
 */
export function namedInFolder<T extends Pick<ApprovalRequestRecord, "files">>(workspace: string, sessionId: string, request: T): T {
  if (!request.files?.some(({ path }) => nameInFolder(path) !== null)) return request;
  const copy = copyOfChat(workspace, sessionId);
  return { ...request, files: request.files.map((file) => ({ ...file, path: nameInChat(copy, file.path) })) };
}

/** A new or changed file of AMC's own tools. Deleting and moving ask, and so does every file of the lists above. */
export function isSmallChange({ toolName, actionClass, files }: Pick<ApprovalRequestRecord, "toolName" | "actionClass" | "files">): boolean {
  return FILE_TOOLS.has(toolName) && actionClass === "WRITE_LOW" && files !== undefined && files.length > 0
    && files.every(({ op, path }) => op !== "delete" && !asksEachTime(path));
}

/**
 * Whether one of these files is brought in by the instruction files of this folder, or of the folders above the file, with a
 * line `@path`. A file that is not there yet counts too. Only text files can be brought in. In doubt it is one.
 */
export function instructsAnAi(workspace: string, files: ApprovalRequestRecord["files"]): boolean {
  const texts = (files ?? []).filter(({ path }) => /\.(mdx?|txt)$/.test(foldName(path)));
  if (texts.length === 0) return false;
  const { included, omitted } = loadInstructionFiles({ workspace, workspaceOnly: true, waitingRules: true, maxTotalBytes: Number.MAX_SAFE_INTEGER, touchedPaths: texts.map(({ path }) => ({ path, eventId: "small-change" })) });
  const brought = new Set([...included.flatMap(({ imports }) => imports), ...omitted].map(({ displayPath }) => foldName(displayPath)));
  return omitted.some(({ reason }) => reason === "discovery-limit") || texts.some(({ path }) => brought.has(foldName(path)));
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

/** Who would say yes, as far as it counts here. */
export type SmallChangesGiver = { readonly userId: string | null; readonly authentication: StandingYes["givenBy"]["authentication"] };

/** The folder has one owner, and this is the person: nobody else has to agree, so a yes for one chat needs no permission for the folder. Nothing changes for anybody else. */
export function ownsAlone(workspace: string, { userId, authentication }: SmallChangesGiver): boolean {
  try {
    if (!containedExists(workspace, ".amc/users.yaml")) {
      assertNoUsers(workspace);
      return authentication === "terminal";
    }
    if (!containedExists(workspace, ".amc/users.yaml.sig")) return false;
    const owners = listUsers(workspace).filter(({ status, roles }) => status === "ACTIVE" && roles.includes("OWNER"));
    return authentication === "terminal" ? owners.length <= 1 : owners.length === 1 && owners[0]!.userId === userId;
  } catch { return false; }
}

/** What a yes for the small changes of a chat stands on: the permission of an owner for the folder, or the one owner alone. */
export const smallChangesStand = (workspace: string, { permissionId: id, givenBy }: Pick<StandingYes, "permissionId" | "givenBy">): boolean =>
  id === null ? ownsAlone(workspace, givenBy) : smallChangesPermission(workspace)?.permissionId === id;

/** Ends it at once, and with it every yes for small changes. False when AMC could not sign or record the end. */
export async function endSmallChanges(workspace: string, permission: SmallChangesPermission, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, permission.permissionId, endedBy);
  for (const { covers, permissionId: id, standingId } of listStandingYes(workspace)) if (covers === "small-changes" && id === null) await endStandingYes(workspace, standingId, endedBy);
  try { await audit(workspace, "SMALL_CHANGES_ENDED", permission, endedBy); } catch { return false; }
  return signed;
}

async function audit(workspace: string, auditType: string, permission: SmallChangesPermission, username: string): Promise<void> {
  const { writeStudioAuditEvent } = await import("../../studio/studioAudit.js");
  writeStudioAuditEvent({ workspace, auditType, severity: "MEDIUM", payload: { permissionId: permission.permissionId, username } });
}
