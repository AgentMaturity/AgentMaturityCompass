/** One new workspace for a whole test file, copied for each test: making it with all its keys and signed files takes seconds. */
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { at, ownHome } from "./home.js";

/** As `ownHome`, and the project is a workspace. `prepare` changes the one that is copied, for example adds its accounts. */
export function ownWorkspace(prepare: (workspace: string) => void = () => undefined): void {
  let made = "";
  beforeAll(() => {
    made = realpathSync(mkdtempSync(join(tmpdir(), "amc-settings-made-")));
    clearAgentMarkersForTest();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "settings-fixture"); vi.stubEnv("AMC_HOME", join(made, "home"));
    const workspace = join(made, "workspace");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    prepare(workspace);
    vi.unstubAllEnvs();
  }, 60_000);
  ownHome();
  beforeEach(() => { cpSync(join(made, "workspace"), at.project, { recursive: true }); });
  afterAll(() => { rmSync(made, { recursive: true, force: true }); });
}
