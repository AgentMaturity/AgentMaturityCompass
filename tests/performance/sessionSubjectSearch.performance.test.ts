import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, test, vi } from "vitest";
import { searchSessionSubjects } from "../../src/session/sessionSubjectSearch.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { seedSubjectSearchScale } from "../helpers/subjectSearchScale.js";

const sessions = 5_000;
const rows = 50_000;
const marker = "unique-subject-scale-marker";

test.skipIf(process.env.AMC_SUBJECT_SEARCH_PERF !== "1").each(["sqlite", "jsonl"] as const)(
  "searches 50,000 signed %s events across 5,000 sessions with bounded event rows",
  async backend => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-subject-search-scale-"));
    try {
      for (const name of [...AGENT_ENV_MARKERS, "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) {
        vi.stubEnv(name, undefined);
      }
      vi.stubEnv("AMC_HOME", workspace);
      vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-subject-search-scale-fixture");
      vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
      initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });

      const startedAt = performance.now();
      const eventId = await seedSubjectSearchScale(workspace, backend, sessions, marker);
      const searchStartedAt = performance.now();
      const result = searchSessionSubjects(workspace, [marker], undefined, 120_000);
      console.log(`${backend} fixture ${(searchStartedAt - startedAt).toFixed(0)} ms, search ${(performance.now() - searchStartedAt).toFixed(0)} ms, peak event rows ${result.peakEventRows}`);

      expect(result).toMatchObject({ complete: true, rowsChecked: rows, rowsScanned: rows, sessionsChecked: sessions,
        sessionsScanned: sessions, omissions: [], hits: [{ eventId, sessionId: "scale-session-4999", field: "metadata" }] });
      expect(result.peakEventRows).toBeLessThanOrEqual(128);
    } finally {
      lockVault(workspace);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(workspace, { recursive: true, force: true });
    }
  },
  240_000
);
