/**
 * openSessionEventStore.ts backend selection: the env override, unreadable or unknown markers, the SQLite-to-Postgres
 * repin refusal, the protected-ledger SQLite requirement, and the JSONL single-writer refusal. Temp workspaces only.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSecondSessionWriter, openSessionEventStore, readSessionStoreMarker, repinSqliteToPostgres, resolveSessionStoreBackend,
  SessionStoreSingleWriterError
} from "../src/persistence/openSessionEventStore.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let dir = "";
beforeEach(() => {
  vi.stubEnv("AMC_SESSION_STORE", "");
  dir = mkdtempSync(join(tmpdir(), "amc-store-marker-"));
  mkdirSync(join(dir, ".amc"));
});
afterEach(() => { lockVault(dir); rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const marker = (body: string) => writeFileSync(join(dir, ".amc", "session-store.json"), body);

describe("session store backend selection", () => {
  it("reads no backend from an unreadable or unknown marker, and falls back to the default", () => {
    expect(readSessionStoreMarker(dir)).toBeNull();
    marker("{not json");
    expect(readSessionStoreMarker(dir)).toBeNull();
    marker(JSON.stringify({ backend: "mongodb" }));
    expect(readSessionStoreMarker(dir)).toBeNull();
    expect(resolveSessionStoreBackend(dir)).toBe("sqlite");
    marker(JSON.stringify({ backend: "jsonl" }));
    expect(resolveSessionStoreBackend(dir)).toBe("jsonl");
  });

  it("lets AMC_SESSION_STORE override the marker, ignoring an unknown value", () => {
    marker(JSON.stringify({ backend: "jsonl" }));
    vi.stubEnv("AMC_SESSION_STORE", " SQLite ");
    expect(resolveSessionStoreBackend(dir)).toBe("sqlite");
    vi.stubEnv("AMC_SESSION_STORE", "cassandra");
    expect(resolveSessionStoreBackend(dir)).toBe("jsonl");
  });

  it("repins only a SQLite or unpinned workspace to Postgres", () => {
    repinSqliteToPostgres(dir);
    expect(readSessionStoreMarker(dir)).toBe("postgres");
    marker(JSON.stringify({ backend: "jsonl" }));
    expect(() => repinSqliteToPostgres(dir)).toThrow("workspace session store is jsonl; only a SQLite workspace can migrate to Postgres");
    expect(readSessionStoreMarker(dir)).toBe("jsonl");
  });

  it("refuses a second writer on a JSONL workspace and allows it on SQLite", () => {
    expect(() => assertSecondSessionWriter(dir, "A delegate")).not.toThrow();
    marker(JSON.stringify({ backend: "jsonl" }));
    let caught: unknown;
    try { assertSecondSessionWriter(dir, "A delegate"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(SessionStoreSingleWriterError);
    expect(caught).toMatchObject({ code: "SESSION_STORE_SINGLE_WRITER", name: "SessionStoreSingleWriterError" });
    expect((caught as Error).message).toMatch(/^A delegate needs a second session writer, but this workspace's session store is JSONL/);
  });

  it("refuses a non-SQLite store when the protected ledger is on, without writing a marker", () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "store-marker-vault-fixture");
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    const config = loadOpsPolicy(dir);
    config.opsPolicy.encryption.protectedLedger = true;
    writeFileSync(opsPolicyPath(dir), YAML.stringify(config));
    signOpsPolicy(dir);
    const markerFile = join(dir, ".amc", "session-store.json");
    const read = () => existsSync(markerFile) ? readFileSync(markerFile, "utf8") : null;
    const before = read();
    for (const backend of ["jsonl", "postgres"] as const) {
      expect(() => openSessionEventStore(dir, backend)).toThrow("protected ledger requires the SQLite session store");
    }
    expect(read()).toBe(before);
  });
});
