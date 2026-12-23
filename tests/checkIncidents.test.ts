import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { trustFromFlags, type TrustFlags } from "../src/cli-trust-flags.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { checkResults, noteChecks, noteVerification, openChecks, type CheckResult } from "../src/incidents/checkIncidents.js";
import { createIncidentStore } from "../src/incidents/incidentStore.js";
import { connectorMessagesQueued } from "../src/integrations/connectorPublication.js";
import { openIntegrationQueueDb } from "../src/integrations/integrationQueueDb.js";
import { initIntegrationsConfig, integrationsConfigPath, signIntegrationsConfigAsync } from "../src/integrations/integrationStore.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { LEDGER_UNANCHORED_MESSAGE } from "../src/ledger/ledgerVerification.js";
import { monitoringIncidents } from "../src/lifecycle/monitoringActivity.js";
import { buildBlockerInbox } from "../src/operator/blockerInbox.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault, setVaultSecret } from "../src/vault/vault.js";
import { verifyAll, type VerifyAllReport } from "../src/verify/verifyAll.js";
import { initWorkspace } from "../src/workspace.js";

/** A check of the records that fails opens one entry for its cause, and a check that passes again closes it (src/incidents/checkIncidents.ts). */
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A workspace with three closed sessions, on a computer that noted where the records end. */
function recorded(): string {
  vi.stubEnv("AMC_HOME", tempDir("amc-check-home-"));
  const workspace = tempDir("amc-check-");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace);
  try {
    for (const sessionId of ["one", "two", "three"]) {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "check-fixture", binarySha256: sha256Hex("check-fixture") });
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: "{}", inline: true, meta: { note: sessionId } });
      ledger.sealSession(sessionId);
    }
  } finally { ledger.close(); }
  return workspace;
}

/** Changes the store the way an editor of its file could. */
function edit<T>(workspace: string, change: (db: Database.Database) => T): T {
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('evidence_events', 'sessions', 'incidents')").pluck().all() as string[]) db.exec(`DROP TRIGGER "${name}"`);
    return change(db);
  } finally { db.close(); }
}

/** One changed record. Answers how to put it back. */
function changeARecord(workspace: string): () => void {
  const before = edit(workspace, (db) => db.prepare("SELECT id, meta_json FROM evidence_events WHERE session_id = 'two' AND event_type = 'audit'").get()) as { id: string; meta_json: string };
  const write = (meta: string) => edit(workspace, (db) => { db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(meta, before.id); });
  write(before.meta_json.replace("\"two\"", "\"2wo\""));
  return () => write(before.meta_json);
}

/** The last session is gone, as when somebody puts an older copy back. */
function cutShort(workspace: string): () => void {
  const rows = edit(workspace, (db) => {
    const kept = (["sessions", "evidence_events"] as const).map((table) => [table, db.prepare(`SELECT * FROM ${table} WHERE session_id = 'three' ORDER BY rowid`).all() as Record<string, unknown>[]] as const);
    db.pragma("foreign_keys = OFF");
    for (const [table] of kept) db.prepare(`DELETE FROM ${table} WHERE session_id = 'three'`).run();
    return kept;
  });
  return () => edit(workspace, (db) => {
    for (const [table, kept] of rows) for (const row of kept) {
      db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map((name) => `@${name}`).join(", ")})`).run(row);
    }
  });
}

/** A signed file of rules that somebody changed by hand. */
function changeTheRules(workspace: string): () => void {
  const path = join(workspace, ".amc", "action-policy.yaml");
  const before = readFileSync(path, "utf8");
  writeFileSync(path, `${before}# changed by hand\n`);
  return () => writeFileSync(path, before);
}

const flags: TrustFlags = {};
const verify = (workspace: string) => verifyLedgerIntegrity(workspace, { trust: trustFromFlags(flags, ["ledger-row"]), blobKeyOptional: true, sessionQuarantine: true, headAnchor: true });
const note = (workspace: string) => noteChecks(workspace, checkResults(verify(workspace)));

/** Every entry about a check, with its latest state. */
function entries(workspace: string): { title: string; state: string }[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const store = createIncidentStore(ledger.db);
    const rows = store.getIncidentsByAgent("default").filter((row) => row.triggerId.startsWith("record_check:"));
    const states = store.getLatestIncidentStates(rows.map((row) => row.incidentId));
    return rows.sort((a, b) => a.createdTs - b.createdTs).map((row) => ({ title: row.title, state: states.get(row.incidentId) ?? row.state }));
  } finally { ledger.close(); }
}

async function connectChannel(workspace: string): Promise<void> {
  initIntegrationsConfig(workspace);
  const path = integrationsConfigPath(workspace);
  const config = YAML.parse(readFileSync(path, "utf8"));
  config.integrations.channels.push({ id: "team-sink", type: "https_json", enabled: true, url: "https://sink.example.com/events",
    secretRef: "vault:integrations/team-sink/credential", linkBaseUrl: "https://amc.example.com" });
  for (const name of ["INCIDENT_CREATED", "INCIDENT_CLOSED"]) config.integrations.routing[name] = ["team-sink"];
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(workspace);
}

async function messages(workspace: string): Promise<string[]> {
  await connectorMessagesQueued();
  const db = openIntegrationQueueDb(workspace);
  try { return db.prepare("SELECT event_name FROM integration_delivery_queue ORDER BY seq").pluck().all() as string[]; } finally { db.close(); }
}

/** The installed command in this folder; the same home, so the same note of where the records end. */
function amc(workspace: string, args: readonly string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], { cwd: workspace, encoding: "utf8", env: { ...process.env, AMC_VAULT_REMEMBER: "0", NO_COLOR: "1", ...env } });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const RECORDS = "A check of the signed records and files failed.";

describe("what one check says about one cause", () => {
  const row = (id: string, status: string, detail = "") => ({ id, status, critical: true, details: detail ? [detail] : [] });
  const report = (checks: ReturnType<typeof row>[], end = "matched") => ({ checks, headAnchor: { checked: true, position: 1, status: end } }) as unknown as VerifyAllReport;
  it.each<[string, VerifyAllReport, CheckResult["result"], string]>([
    ["a row that failed", report([row("transparency-log", "FAIL", "the log was rolled back")]), "failed", "the log was rolled back"],
    ["a row that passed", report([row("transparency-log", "PASS", "entries=3")]), "passed", ""],
    ["a thing that is gone is not repaired", report([row("transparency-log", "SKIP", "missing")]), "unknown", ""],
    ["a thing that was never set up", report([row("prompt-packs", "NOT_CONFIGURED")]), "unknown", ""],
    ["one project of two failed", report([row("a4-projects", "PASS"), row("a4-projects", "FAIL", "chain broken")]), "failed", "chain broken"],
    ["one project of two was not checked", report([row("a4-projects", "PASS"), row("a4-projects", "WARN")]), "unknown", ""],
    ["nobody has pinned the key yet, as in every new workspace", report([row("ledger-trust-root", "FAIL", LEDGER_UNANCHORED_MESSAGE)]), "unknown", ""],
    ["a key that was withdrawn", report([row("ledger-trust-root", "FAIL", "monitor key revoked: stolen")]), "failed", "monitor key revoked: stolen"],
    ["the records fail only because another key signed them", report([row("ledger-hash-chain", "FAIL", "trust root: another key")]), "unknown", ""],
    ["the records pass, and their end was compared", report([row("ledger-hash-chain", "PASS")]), "passed", ""],
    ["the records pass, but this computer does not know where they ended", report([row("ledger-hash-chain", "PASS")], "no-mark"), "unknown", ""],
    ["the records pass, but a person has to say whether they are the same", report([row("ledger-hash-chain", "PASS")], "identity-changed"), "unknown", ""],
    ["the records pass, in a store whose end is never compared", report([row("ledger-hash-chain", "PASS")], "unsupported-backend"), "passed", ""],
  ])("%s", (_name, verified, result, detail) => {
    expect(checkResults(verified)).toEqual([{ check: verified.checks[0]!.id, result, detail }]);
  });
});

describe("a failed check writes one entry, and takes it back", () => {
  it.each([
    ["a changed record", changeARecord],
    ["records that were cut short", cutShort],
    ["a changed file of rules", changeTheRules],
  ])("%s: one entry and one message however often it is checked", async (_name, damage) => {
    const workspace = recorded();
    await connectChannel(workspace);
    expect(note(workspace)).toEqual({ opened: [], closed: [], notWritten: null });

    const repair = damage(workspace);
    for (let run = 0; run < 3; run++) note(workspace);
    expect(entries(workspace)).toEqual([{ title: RECORDS, state: "OPEN" }]);
    expect(await messages(workspace)).toEqual(["INCIDENT_CREATED"]);
    // The entry hides nothing: the check goes on failing.
    expect(verify(workspace).ok).toBe(false);

    repair();
    for (let run = 0; run < 2; run++) note(workspace);
    expect(verify(workspace).ok).toBe(true);
    expect(entries(workspace)).toEqual([{ title: RECORDS, state: "RESOLVED" }]);
    expect(await messages(workspace)).toEqual(["INCIDENT_CREATED", "INCIDENT_CLOSED"]);

    damage(workspace);
    note(workspace);
    expect(entries(workspace)).toEqual([{ title: RECORDS, state: "RESOLVED" }, { title: RECORDS, state: "OPEN" }]);
  }, 90_000);

  it("the check of everything and the check of the records mean the same entry", async () => {
    const workspace = recorded();
    const everything = async () => checkResults(await verifyAll({ workspace, trust: trustFromFlags(flags, ["ledger-row"]), sessionQuarantine: true }));
    expect(noteChecks(workspace, await everything())).toEqual({ opened: [], closed: [], notWritten: null });
    const repair = changeARecord(workspace);
    expect(note(workspace).opened).toHaveLength(1);
    expect(noteChecks(workspace, await everything())).toEqual({ opened: [], closed: [], notWritten: null });

    // Another cause gets its own entry, and one that is only gone afterwards stays.
    const log = join(workspace, ".amc", "transparency", "log.jsonl");
    copyFileSync(log, `${log}.kept`);
    writeFileSync(log, readFileSync(log, "utf8").replace("\"v\":1", "\"v\":2"));
    noteChecks(workspace, await everything());
    expect(openChecks(workspace).map((entry) => entry.check).sort()).toEqual(expect.arrayContaining(["ledger-hash-chain", "transparency-log"]));
    rmSync(log);
    noteChecks(workspace, await everything());
    expect(openChecks(workspace).map((entry) => entry.check)).toContain("transparency-log");

    renameSync(`${log}.kept`, log);
    repair();
    noteChecks(workspace, await everything());
    expect(openChecks(workspace)).toEqual([]);
  }, 90_000);

  it("tells a person what failed and what to do, in the list of things that need a person", () => {
    const workspace = recorded();
    const repair = changeARecord(workspace);
    const { opened } = note(workspace);
    const [entry] = openChecks(workspace);
    expect(entry).toMatchObject({ incidentId: opened[0], check: "ledger-hash-chain" });
    expect(entry!.sentence).toMatch(/^A check of the signed records and files failed\. .+\. Run amc verify all to see what is wrong\.$/);
    const about = () => buildBlockerInbox({ workspace, nowTs: Date.now() }).items.filter((item) => JSON.stringify(item).includes(opened[0]!) || item.id.startsWith("check:"));
    expect(about()).toEqual([expect.objectContaining({ id: "check:ledger-hash-chain", kind: "evidence_untrusted", severity: "mandatory", nextAction: entry!.sentence })]);
    // The report about an agent reads the entry as signed.
    const gaps: Parameters<typeof monitoringIncidents>[1] = [];
    const scope = { workspace, agentId: "default", since: 0, until: Date.now() + 1 } as Parameters<typeof monitoringIncidents>[0];
    expect(monitoringIncidents(scope, gaps).map((incident) => incident.incidentId)).toContain(opened[0]);
    expect(gaps).toEqual([]);
    repair();
    note(workspace);
    expect(about()).toEqual([]);
  }, 60_000);
});

describe("a webhook or a Slack channel, which hears only what is sent to it", () => {
  const sinks: Server[] = [];
  afterEach(async () => { for (const sink of sinks.splice(0)) await new Promise((closed) => sink.close(closed)); });

  /** Connects a webhook on this computer and answers with the list of what it gets. */
  async function connectWebhook(workspace: string): Promise<{ eventName: string; summary: string }[]> {
    const received: { eventName: string; summary: string }[] = [];
    const sink = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part)).on("end", () => {
        const { eventName, summary } = JSON.parse(Buffer.concat(parts).toString("utf8")) as { eventName: string; summary: string };
        received.push({ eventName, summary });
        response.end("{}");
      });
    });
    sinks.push(sink);
    await new Promise<void>((listening) => sink.listen(0, "127.0.0.1", listening));
    initIntegrationsConfig(workspace);
    setVaultSecret(workspace, "integrations/ops-webhook", "made-up-for-this-test");
    const path = integrationsConfigPath(workspace), config = YAML.parse(readFileSync(path, "utf8"));
    config.integrations.channels = [{ id: "ops-webhook", type: "webhook", url: `http://127.0.0.1:${(sink.address() as AddressInfo).port}/amc`, secretRef: "vault:integrations/ops-webhook", enabled: true }];
    config.integrations.routing = { INCIDENT_CREATED: ["ops-webhook"], INCIDENT_CLOSED: ["ops-webhook"] };
    writeFileSync(path, YAML.stringify(config));
    await signIntegrationsConfigAsync(workspace);
    return received;
  }
  const failed = { eventName: "INCIDENT_CREATED", summary: `${RECORDS} Run amc verify all to see what is wrong.` };

  it("gets one message for a cause, and one when it is over", async () => {
    const workspace = recorded(), received = await connectWebhook(workspace);
    const repair = changeARecord(workspace);
    for (let run = 0; run < 3; run++) await noteVerification(workspace, verify(workspace), {});
    expect(received).toEqual([failed]);
    repair();
    for (let run = 0; run < 2; run++) await noteVerification(workspace, verify(workspace), {});
    expect(received).toEqual([failed, { eventName: "INCIDENT_CLOSED", summary: `${RECORDS} The check passed again.` }]);
  }, 90_000);

  it("the signed note that a message went out does not hide that records are missing", async () => {
    const workspace = recorded(), received = await connectWebhook(workspace);
    cutShort(workspace);
    for (let run = 0; run < 3; run++) await noteVerification(workspace, verify(workspace), {});
    expect(received).toEqual([failed]);
    expect(verify(workspace).ok).toBe(false);
    expect(openChecks(workspace)).toHaveLength(1);
  }, 90_000);
});

describe("ways to keep a failed check quiet", () => {
  it("a planted entry, or a planted end of an entry, silences nothing", () => {
    const workspace = recorded();
    changeARecord(workspace);
    const first = note(workspace).opened[0]!;
    // Somebody writes into the file that the entry is closed: the next check opens a new one.
    edit(workspace, (db) => { db.prepare("INSERT INTO incident_transitions (transition_id, incident_id, from_state, to_state, reason, ts, signature) VALUES ('planted', ?, 'OPEN', 'RESOLVED', 'nothing to see', ?, 'none')").run(first, Date.now()); });
    const second = note(workspace).opened;
    expect(second).toHaveLength(1);
    // Somebody writes an entry that AMC did not sign, so that AMC believes the cause is already in the list.
    edit(workspace, (db) => {
      db.prepare("UPDATE incidents SET description = 'nothing to see' WHERE incident_id = ?").run(second[0]);
    });
    expect(note(workspace).opened).toHaveLength(1);
    expect(openChecks(workspace)).toHaveLength(1);
  }, 60_000);

  it("a check that was told to accept less notes nothing", async () => {
    const workspace = recorded();
    const repair = changeARecord(workspace);
    await noteVerification(workspace, verify(workspace), { allowUnanchored: true });
    expect(entries(workspace)).toEqual([]);
    await noteVerification(workspace, verify(workspace), {});
    expect(openChecks(workspace)).toHaveLength(1);
    repair();
    await noteVerification(workspace, verify(workspace), { acceptQuarantined: true });
    expect(openChecks(workspace)).toHaveLength(1);
    await noteVerification(workspace, verify(workspace), {});
    expect(openChecks(workspace)).toEqual([]);
  }, 60_000);

  it("another key than the expected one is a cause of its own, and only the expected key ends it", async () => {
    const workspace = recorded();
    const key = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    const records = (pin: TrustFlags) => verifyLedgerIntegrity(workspace, { trust: trustFromFlags(pin, ["ledger-row"]), sessionQuarantine: true, headAnchor: true,
      ...(pin.expectMonitor ? { expectedMonitorFingerprint: pin.expectMonitor } : {}) });
    const everything = (pin: TrustFlags) => verifyAll({ workspace, trust: trustFromFlags(pin, ["ledger-row"]), sessionQuarantine: true });
    const wrong = { expectMonitor: "0".repeat(64) };
    for (const verified of [records(wrong), await everything(wrong), records(wrong)]) await noteVerification(workspace, verified, wrong);
    expect(openChecks(workspace).map((entry) => entry.check)).toEqual(["ledger-trust-root"]);
    expect(entries(workspace)[0]!.title).toBe("The key that signs the records was not accepted.");
    // A check that expects no key knows nothing about it, and neither does one that was given another list of keys.
    await noteVerification(workspace, records({}), {});
    await noteVerification(workspace, records({ expectMonitor: key }), { expectMonitor: key, trustRoot: ["0".repeat(64)] });
    expect(openChecks(workspace)).toHaveLength(1);
    await noteVerification(workspace, await everything({ expectMonitor: key }), { expectMonitor: key });
    expect(openChecks(workspace)).toEqual([]);

    // The same key, recorded outside the workspace, in the environment of a check on a timer.
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", wrong.expectMonitor);
    await noteVerification(workspace, await everything({}), {});
    await noteVerification(workspace, records({}), {});
    expect(openChecks(workspace).map((entry) => entry.check)).toEqual(["ledger-trust-root"]);
  }, 90_000);

  it("a locked vault writes nothing, asks nothing, and says so", async () => {
    const workspace = recorded();
    changeARecord(workspace);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    lockVault(workspace);
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await noteVerification(workspace, verify(workspace), {});
    expect(said.mock.calls.map(([line]) => line)).toEqual(["AMC could not update the list of problems, because the vault is locked.\n"]);
    expect(entries(workspace)).toEqual([]);
  }, 60_000);

  it("a store that is gone is not made again", () => {
    const workspace = recorded();
    const store = join(workspace, ".amc", "evidence.sqlite");
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${store}${suffix}`, { force: true });
    expect(note(workspace)).toEqual({ opened: [], closed: [], notWritten: "AMC could not update the list of problems, because the store of the records is missing." });
    expect(() => readFileSync(store)).toThrow(/ENOENT/);
  }, 60_000);
});

describe("the commands in a terminal", () => {
  it.each([[["verify"]], [["verify", "all"]], [["evidence", "verify"]], [["session", "verify"]]])("amc %s", async (args) => {
    const workspace = recorded();
    await connectChannel(workspace);
    const repair = changeARecord(workspace);
    const failing = amc(workspace, args);
    expect(failing.status, failing.stderr).toBe(1);
    expect(openChecks(workspace)).toEqual([expect.objectContaining({ check: "ledger-hash-chain" })]);
    // The command ends with an error at once. The message is in the queue all the same.
    expect(await messages(workspace)).toEqual(["INCIDENT_CREATED"]);
    repair();
    amc(workspace, args);
    expect(openChecks(workspace)).toEqual([]);
    expect(await messages(workspace)).toEqual(["INCIDENT_CREATED", "INCIDENT_CLOSED"]);
  }, 90_000);

  it("two checks at the same moment give one entry", async () => {
    const workspace = recorded();
    changeARecord(workspace);
    const check = () => new Promise<number | null>((ended) => {
      spawn(process.execPath, [resolve("dist/cli.js"), "verify"], { cwd: workspace, stdio: "ignore", env: { ...process.env, AMC_VAULT_REMEMBER: "0" } }).on("close", ended);
    });
    expect(await Promise.all([check(), check(), check()])).toEqual([1, 1, 1]);
    expect(entries(workspace)).toEqual([{ title: RECORDS, state: "OPEN" }]);
  }, 90_000);

  it.each([[["init", "--minimal"]], [["init", "--coding"]], [["init", "--regulated"]]])("a new workspace made with amc %s gets no entry", (args) => {
    vi.stubEnv("AMC_HOME", tempDir("amc-check-home-"));
    const workspace = tempDir("amc-check-new-");
    const made = amc(workspace, args, { AMC_BOOTSTRAP_OWNER_USERNAME: "first-owner", AMC_BOOTSTRAP_OWNER_PASSWORD: randomUUID() });
    expect(made.status, made.stderr).toBe(0);
    amc(workspace, ["verify", "all"]);
    expect(entries(workspace)).toEqual([]);
  }, 90_000);
});
