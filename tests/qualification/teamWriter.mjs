// Run by the team-exchange Vitest check. Each process owns one workspace and one signing key set.
import { randomUUID } from "node:crypto";
import { openLedger, verifyLedgerIntegrity } from "../../dist/ledger/ledger.js";
import { lockVault } from "../../dist/vault/vault.js";

if (!process.send || !process.argv[2]) throw Error("Launch through teamExchange.test.ts");
const workspace = process.argv[2];
const ledger = openLedger(workspace);
const samples = [];
const pages = () => ledger.db.pragma("page_count", { simple: true }) * ledger.db.pragma("page_size", { simple: true });
const count = () => ledger.db.prepare("SELECT count(*) AS n FROM evidence_events").get().n;
try {
  const started = Date.now();
  for (const [name, events, size] of [["brief", 100, 64], ["interactive", 250, 512], ["verbose", 500, 2048]]) {
    const sessionId = randomUUID();
    const before = pages(), prior = count();
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "team-probe", binarySha256: "fixture" });
    for (let index = 0; index < events; index++) {
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: String(index).padEnd(size, "."), inline: true });
    }
    ledger.sealSession(sessionId);
    const rows = count() - prior;
    if (rows < events) throw Error("Missing signed rows");
    samples.push({ name, events, size, rows, bytesPerRow: (pages() - before) / rows });
  }
  const ended = Date.now();
  ledger.close();
  if (!verifyLedgerIntegrity(workspace).ok) throw Error("Ledger verification failed");
  process.send({ started, ended, samples });
} finally { lockVault(workspace); }
