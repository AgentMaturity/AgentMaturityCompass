import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workspaceScope } from "../../src/keys/highWater.js";
import { resolveAmcHome } from "../../src/credentials/credentialsPaths.js";
import { ensureSigningKeys } from "../../src/crypto/keys.js";
import { recordFolderConsent } from "../../src/security/workspaceTrust.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";


/**
 * HP-19: a test folder whose own files (instruction files, skills, hooks, project MCP) should load, as a person who ran
 * `amc trust workspace` there would have it. No vitest import: child processes load this through the loop harness. Makes the folder's keys (as a first run does), then records the consent.
 */
export function trustFolderForTest(workspace: string): void {
  ensureSigningKeys(workspace);
  // An agent's markers never record trust; this suite may itself run under a coding agent, so they are left out here.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !AGENT_ENV_MARKERS.includes(name)));
  if (!recordFolderConsent(workspace, "command", { env })) throw new Error("test fixture: folder trust could not be recorded");
}

/**
 * A workspace as `amc init` left it before HP-19: initialised here, never noted as unconsented (so rule (b), committed
 * keys plus a verifying signed amc.config.yaml, applies). Removes this folder from the unconsented list initWorkspace wrote.
 */
export function asPreHp19InitForTest(workspace: string): void {
  const path = join(resolveAmcHome(), "state", "folder-trust-unconsented.json");
  if (!existsSync(path)) return;
  const list = JSON.parse(readFileSync(path, "utf8")) as { workspaces: string[] };
  writeFileSync(path, JSON.stringify({ ...list, workspaces: list.workspaces.filter(scope => scope !== workspaceScope(workspace)) }));
}
