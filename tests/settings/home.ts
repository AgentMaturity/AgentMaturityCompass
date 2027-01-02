/** A person with an AMC home and a project of their own, for the tests of AMC's settings. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { canonicalize } from "../../src/utils/json.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { removeLayer } from "../helpers/managedLayer.js";

export const PERSON = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77", SOMEBODY = "9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10";
/** The two folders of the running test. */
export const at = { home: "", project: "" };

/**
 * A test file that calls this has a fresh AMC home and project in each test, and no agent around it. A test of an
 * organisation's values also replaces src/managed/managedPaths.js (tests/helpers/managedLayer.ts).
 */
export function ownHome(): void {
  beforeEach(() => {
    clearAgentMarkersForTest();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "settings-fixture");
    at.home = realpathSync(mkdtempSync(join(tmpdir(), "amc-settings-home-")));
    vi.stubEnv("AMC_HOME", at.home);
    at.project = realpathSync(mkdtempSync(join(tmpdir(), "amc-settings-project-")));
  });
  afterEach(() => {
    removeLayer(); vi.restoreAllMocks(); vi.unstubAllEnvs();
    for (const dir of [at.project, at.home]) rmSync(dir, { recursive: true, force: true });
  });
}

export const file = (person = PERSON): string => join(at.home, "state", "settings", `${person}.json`);
/** The changes in the person's file. */
export const stored = (person = PERSON): unknown => (JSON.parse(readFileSync(file(person), "utf8")) as { values: unknown }).values;
/** A file as another AMC, another program or a person left it. */
export function leave(content: string | Readonly<Record<string, unknown>>, person = PERSON): void {
  mkdirSync(dirname(file(person)), { recursive: true });
  writeFileSync(file(person), typeof content === "string" ? content : canonicalize({ type: "amc.settings", version: 1, values: content }));
}
