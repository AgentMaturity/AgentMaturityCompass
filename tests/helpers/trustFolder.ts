import { vi } from "vitest";
import { ensureSigningKeys } from "../../src/crypto/keys.js";
import { recordFolderConsent } from "../../src/security/workspaceTrust.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";

/** An agent's markers (this suite may itself run under a coding agent) never record trust; tests that record clear them. */
export function clearAgentMarkersForTest(): void {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
}

/**
 * HP-19: a test folder whose own files (instruction files, skills, hooks, project MCP) should load, as a person who ran
 * `amc trust workspace` there would have it. Makes the folder's keys (as a first run does), then records the consent.
 */
export function trustFolderForTest(workspace: string): void {
  clearAgentMarkersForTest();
  ensureSigningKeys(workspace);
  if (!recordFolderConsent(workspace, "command")) throw new Error("test fixture: folder trust could not be recorded");
}
