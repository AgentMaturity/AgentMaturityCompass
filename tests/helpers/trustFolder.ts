import { ensureSigningKeys } from "../../src/crypto/keys.js";
import { recordFolderConsent } from "../../src/security/workspaceTrust.js";

/**
 * HP-19: a test folder whose own files (instruction files, skills, hooks, project MCP) should load, as a person who ran
 * `amc trust workspace` there would have it. Makes the folder's keys (as a first run does), then records the consent.
 */
export function trustFolderForTest(workspace: string): void {
  ensureSigningKeys(workspace);
  if (!recordFolderConsent(workspace, "command")) throw new Error("test fixture: folder trust could not be recorded");
}
