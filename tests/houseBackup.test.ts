import { appendFileSync, mkdtempSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { appendTransparencyEntry, transparencyLogPath } from "../src/transparency/logChain.js";

test("backup status still finds the copy behind 600 more entries", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "house-copy-")), token = randomUUID();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token });
  try {
    const backup = appendTransparencyEntry({ workspace, type: "BACKUP_CREATED", agentId: "system",
      artifact: { kind: "policy", id: randomUUID(), sha256: "a".repeat(64) } });
    // Status reads the history, it does not verify the chain. Avoid 600 key operations.
    appendFileSync(transparencyLogPath(workspace), (JSON.stringify({ ...backup, type: "APPROVAL_POLICY_SIGNED" }) + "\n").repeat(600));
    const response = await fetch(api.url + "/ops/backup/status", { headers: { "x-amc-admin-token": token } });
    expect(await response.json()).toMatchObject({ lastBackupTs: backup.ts, backupEventHash: backup.hash });
  } finally { await api.close(); vi.unstubAllEnvs(); }
}, 60000);
