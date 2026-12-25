import { test, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { deterministicSeed } from "../../src/experiments/stats.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { verifySessionChains } from "../../src/ledger/sessionVerification.js";
import { embedEnvelope, SESSION_GENESIS } from "../../src/session/sessionTypes.js";
import { initWorkspace } from "../../src/workspace.js";
import { lockVault } from "../../src/vault/vault.js";
import { sampleEvent } from "./sampleEvent.js";

test("a generated session chain accepts the original order and detects a broken predecessor or a missing middle record", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-session-property-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace);
  try {
    const make = (seq: number, previous = seq === 0 ? SESSION_GENESIS : "h" + (seq - 1)) => ({
      ...sampleEvent(seq), meta_json: JSON.stringify(embedEnvelope({}, { v: 1, seq, sessionId: "sample",
        prevSessionEventHash: previous, turn: null, step: null, surface: { op: "none" }, synthetic: false }))
    });
    for (let i = 0; i < 32; i++) {
      const n = deterministicSeed(["chain", i]);
      const chain = Array.from({ length: 4 + n % 20 }, (_, j) => make(j));
      const at = 1 + n % (chain.length - 2), clean: string[] = [], broken: string[] = [], missing: string[] = [];
      verifySessionChains(ledger, clean, {}, chain);
      verifySessionChains(ledger, broken, {}, chain.map((event, j) => j === at ? make(j, "other") : event));
      verifySessionChains(ledger, missing, {}, chain.filter((_, j) => j !== at));
      expect(clean).toEqual([]);
      expect(broken.join()).toContain("session chain mismatch");
      expect(missing.join()).toContain("session sequence mismatch");
    }
  } finally {
    ledger.close();
    lockVault(workspace);
    rmSync(workspace, { recursive: true, force: true });
  }
}, 60000);
