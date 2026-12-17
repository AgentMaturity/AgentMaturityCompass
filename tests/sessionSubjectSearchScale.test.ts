import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { seedSubjectSearchScale } from "./helpers/subjectSearchScale.js";

test.each(["sqlite", "jsonl"] as const)("searches 5,000 signed %s events without materializing the store", async backend => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-subject-search-default-scale-"));
  const marker = "subject-fixture-unique";
  try {
    for (const name of [...AGENT_ENV_MARKERS, "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AMC_HOME", workspace);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-subject-default-scale-fixture");
    vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
    ensureSigningKeys(workspace);
    const eventId = await seedSubjectSearchScale(workspace, backend, 500, marker);
    const result = searchSessionSubjects(workspace, [marker], undefined, 30_000);
    expect(result).toMatchObject({ complete: true, rowsChecked: 5000, rowsScanned: 5000, sessionsScanned: 500, sessionsChecked: 500,
      omissions: [], hits: [{ eventId, sessionId: "scale-session-499", field: "metadata" }] });
    expect(result.peakEventRows).toBeLessThan(128);
  } finally {
    lockVault(workspace);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, 120_000);
