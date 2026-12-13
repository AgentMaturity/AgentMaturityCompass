import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../../src/bundles/bundle.js";
import { initWorkspace } from "../../src/workspace.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { lockVault } from "../../src/vault/vault.js";
import { POSTGRES_MIRROR_TABLES } from "../../src/persistence/postgres/postgresSchema.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";

function tableCoverage() {
  const tables = new Set<string>();
  for (const path of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".ts") || path.includes("persistence/postgres/")) continue;
    const source = readFileSync(join("src", path), "utf8");
    for (const match of source.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?([a-z][a-z_0-9]*)["`\]]?\s*\(/gi)) {
      tables.add(match[1]!.toLowerCase());
    }
  }
  const mirrored = new Set(POSTGRES_MIRROR_TABLES.map(table => table.name));
  return { literalTables: tables.size, mirrorEntries: mirrored.size, missing: [...tables].filter(name => !mirrored.has(name)).sort() };
}

test("the table comparison accounts for the signed ledger and separate module stores", () => {
  const coverage = tableCoverage();
  expect(coverage.literalTables).toBeGreaterThan(coverage.mirrorEntries);
  expect(coverage.missing).not.toContain("evidence_events");
});

type Measurement = { started: number; ended: number; samples: { name: string; rows: number; bytesPerRow: number }[] };

if (process.env.AMC_TEAM_EXCHANGE === "1") test("two isolated writers exchange verifiable bundles and refuse each other's signer", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-team-exchange-")));
  function selectPeer(peer: { home: string; checkpoints: string; pass: string; monitor?: string }) {
    vi.stubEnv("AMC_HOME", peer.home);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", peer.checkpoints);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", peer.pass);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", peer.monitor);
  }
  const workspaces = ["one", "two"].map(name => join(root, name));
  const peers = workspaces.map((workspace) => {
    const identity = { pass: randomUUID(), home: workspace + "-home", checkpoints: workspace + "-checkpoints" };
    selectPeer(identity);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const trust = workspaceKeyTrust(workspace);
    const monitor = pinWorkspaceMonitor(workspace);
    lockVault(workspace);
    return { workspace, trust, ...identity, monitor };
  });
  const children = peers.map(p => fork(resolve("tests/qualification/teamWriter.mjs"), [p.workspace], {
    execArgv: [], env: { ...process.env, AMC_HOME: p.home, AMC_CONTROL_CHECKPOINT_DIR: p.checkpoints,
      AMC_VAULT_PASSPHRASE: p.pass, AMC_EXPECTED_MONITOR_FINGERPRINT: p.monitor }
  }));
  try {
    const samples = await Promise.all(children.map(async child => {
      const messages: Measurement[] = [];
      child.on("message", message => messages.push(message as Measurement));
      const [code] = await once(child, "exit");
      expect(code).toBe(0);
      expect(messages).toHaveLength(1);
      return messages[0]!;
    }));
    expect(Math.max(...samples.map(s => s.started))).toBeLessThan(Math.min(...samples.map(s => s.ended)));
    for (const [index, peer] of peers.entries()) {
      selectPeer(peer);
      const workspace = peer.workspace;
      const run = await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" });
      const outFile = join(peers[1 - index]!.workspace, "received.amcbundle");
      const bundle = exportEvidenceBundle({ workspace, runId: run.runId, outFile });
      expect(bundle.eventCount).toBeGreaterThanOrEqual(300);
      lockVault(peer.workspace);
      selectPeer(peers[1 - index]!);
      const good = await verifyEvidenceBundle(outFile, peer.trust);
      expect(good.errors).toEqual([]);
      expect(good.ok).toBe(true);
      expect((await verifyEvidenceBundle(outFile, peers[1 - index]!.trust)).ok).toBe(false);
    }
    const result = { workload: "three synthetic daily profiles per writer", samples, pinsChecked: 2, wrongPinsRejected: 2, coverage: tableCoverage() };
    if (process.env.AMC_TEAM_REPORT) writeFileSync(process.env.AMC_TEAM_REPORT, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    for (const workspace of workspaces) lockVault(workspace);
    vi.unstubAllEnvs();
  }
}, 240_000);
