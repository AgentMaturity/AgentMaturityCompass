import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { notaryInitCli } from "../src/notary/notaryCli.js";
import { loadNotaryConfig, notaryPublicKeyPath, saveNotaryConfig } from "../src/notary/notaryConfigStore.js";
import { tailNotaryLog } from "../src/notary/notaryLog.js";
import { startNotaryServer } from "../src/notary/notaryServer.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { checkNotaryTrust, enableNotaryTrust } from "../src/trust/trustConfig.js";
import { freePort } from "./helpers/nativeContainment.js";
import { storeIdFixture } from "./helpers/storeIdFixture.js";

// Whoever reaches a port may be refused and counted. What the refusals add to a signed record stays small.
const fixture = storeIdFixture(), closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  vi.unstubAllEnvs();
  await fixture.cleanUp();
});

function rowsOf(workspace: string, auditType: string): Array<Record<string, unknown>> {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().map((event) => JSON.parse(event.meta_json) as Record<string, unknown>).filter((meta) => meta.auditType === auditType);
  } finally {
    ledger.close();
  }
}

describe("records written for callers without a credential", () => {
  test("model calls without a lease leave at most ten rows a minute for each address", async () => {
    const f = await fixture.studio();
    for (let index = 0; index < 13; index += 1) {
      const refused = await fetch(`${f.url}/bridge/openai/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "stub", messages: [] }) });
      expect([refused.status, await refused.json()]).toEqual([401, { error: "missing lease token" }]);
    }
    expect(rowsOf(f.workspace, "LEASE_INVALID_OR_MISSING")).toHaveLength(10);
  }, 120_000);

  test("refused pairing codes leave at most ten rows a minute for each address and kind", async () => {
    const f = await fixture.studio(), answers = new Map<number, number>();
    for (let index = 0; index < 53; index += 1) {
      const refused = await fetch(`${f.url}/pair/redeem`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "AMC-0000-0000" }) });
      await refused.arrayBuffer();
      answers.set(refused.status, (answers.get(refused.status) ?? 0) + 1);
    }
    expect([...answers]).toEqual([[400, 40], [429, 13]]);
    expect([rowsOf(f.workspace, "PAIR_REDEEM_FAILED").length, rowsOf(f.workspace, "PAIR_REDEEM_RATE_LIMITED").length]).toEqual([10, 10]);
  }, 120_000);

  test("a burst that stops leaves its count when Studio closes", async () => {
    const f = fixture.workspace(), api = await startStudioApiServer({ workspace: f.workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
    try {
      for (const [path, body] of [["/bridge/openai/v1/chat/completions", { model: "stub", messages: [] }], ["/pair/redeem", { code: "AMC-0000-0000" }]] as const) {
        for (let index = 0; index < 13; index += 1) {
          await (await fetch(`${api.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).arrayBuffer();
        }
      }
    } finally {
      await api.close();
    }
    const calls = rowsOf(f.workspace, "LEASE_INVALID_OR_MISSING"), codes = rowsOf(f.workspace, "PAIR_REDEEM_FAILED");
    expect([calls.length, codes.length]).toEqual([11, 11]);
    expect([String(calls[10]!.reason), codes[10]]).toEqual([expect.stringMatching(/^3 more calls without a valid lease since /), expect.objectContaining({ suppressed: 3 })]);
  }, 120_000);

  test("the notary limits its log route for each address, and answers every check of a workspace that trusts it", async () => {
    const f = fixture.workspace(), notaryDir = mkdtempSync(join(tmpdir(), "amc-notary-limit-"));
    closers.push(() => rmSync(notaryDir, { recursive: true, force: true }));
    vi.stubEnv("AMC_NOTARY_PASSPHRASE", "notary-limit-passphrase");
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET", "notary-limit-auth-secret");
    await notaryInitCli({ notaryDir });
    const config = loadNotaryConfig(notaryDir);
    saveNotaryConfig(notaryDir, { notary: { ...config.notary, bindHost: "127.0.0.1", port: await freePort(), rateLimitPerMinute: 2 } });
    const notary = await startNotaryServer({ notaryDir, workspace: f.workspace });
    closers.push(() => notary.close());
    const status = async (path: string): Promise<number> => {
      const answer = await fetch(`${notary.url}${path}`, { headers: { "x-amc-notary-auth": "0".repeat(64), "x-amc-notary-ts": String(Date.now()) } });
      await answer.arrayBuffer();
      return answer.status;
    };
    expect([await status("/log/tail"), await status("/log/tail"), await status("/log/tail"), await status("/log/tail")]).toEqual([401, 401, 429, 429]);
    expect(tailNotaryLog(notaryDir).filter((entry) => entry.kind === "NOTARY_AUTH_FAILED")).toHaveLength(2);

    await enableNotaryTrust({ workspace: f.workspace, baseUrl: notary.url, pinPubkeyPath: notaryPublicKeyPath(notaryDir), requiredAttestationLevel: "SOFTWARE" });
    for (let index = 0; index < 8; index += 1) expect((await checkNotaryTrust(f.workspace)).reasons).toEqual([]);
    const attested = async () => ((await (await fetch(`${notary.url}/attest/current`)).json()) as { attestation: { attestationId: string; ts: number } }).attestation;
    const together = await Promise.all(Array.from({ length: 30 }, attested)), first = together[0]!;
    expect(new Set(together.map((made) => made.attestationId)).size, "one signature answers many callers").toBeLessThan(30);
    await new Promise((done) => setTimeout(done, 700));
    const later = await attested();
    expect([later.attestationId === first.attestationId, later.ts > first.ts], "a new one is signed soon after").toEqual([false, true]);
  }, 60_000);
});
