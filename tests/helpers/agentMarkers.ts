import { vi } from "vitest";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";

/** An agent's markers (this suite may itself run under a coding agent) never record trust; tests that record clear them. */
export function clearAgentMarkersForTest(): void {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
}
