import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/utils/hash.js";
import {
  alpha,
  beta,
  comparisonFixture,
  ids,
} from "./helpers/nativeComparisonFixture.js";
import { registerDecisionPacketCommands } from "../src/experiments/decisionPacketCli.js";
import { compareDecisionPackets } from "../src/experiments/nativeDecisionComparison.js";

const keys = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
let root: string;
let packet: ReturnType<typeof comparisonFixture>["packet"];
let manifest: ReturnType<typeof comparisonFixture>["manifest"];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-gate-comparison-"));
  writeFileSync(join(root, "key.pem"), keys.publicKey);
  ({ packet, manifest } = comparisonFixture(root, keys.privateKey));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
it("applies every declared repetition with explicit missing values and renders the same evidence through the CLI", async () => {
  const path = manifest(
    [
      packet(1, alpha, 1),
      packet(2, alpha, 800, { negative: true }),
      packet(3, alpha, 900, { missing: true }),
    ],
    [packet(4, beta, 100, { negative: true }), null]
  );
  const program = new Command();
  registerDecisionPacketCommands(program);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const argv = ["packet", "compare", path, "--key", join(root, "key.pem")];
    await program.parseAsync(argv, { from: "user" });
    const result = JSON.parse(log.mock.lastCall![0]);
    expect(result.arms[0]).toMatchObject({
      expectedCaseAttempts: 6,
      passed: 3,
      failed: 2,
      unavailable: 1,
      determinatePairs: 5,
      gatePaired: 6,
      durationMs: { measured: 6, p50: 800, p95: 900 },
      costUsd: {
        reportedCases: 4,
        reportedSubtotal: 0,
        unknownCases: 2,
        reportedPerSuccess: null,
      },
      disagreeingCaseIds: ids,
      valuePoints: { pairedCases: 2, completeCaseAttempts: 5 },
    });
    expect(result.arms[1]).toMatchObject({
      expectedAttempts: 2,
      verifiedAttempts: 1,
      passed: 0,
      failed: 2,
      unavailable: 2,
      measuredSuccessRate: 0,
      costUsd: { reportedPerSuccess: null },
    });
    await program.parseAsync([...argv, "--html"], { from: "user" });
    const html = log.mock.lastCall![0];
    expect(html).toContain("P50 800, P95 900");
    expect(html).toContain("&lt;case &amp; trace&gt;");
    expect(html).not.toContain("<case & trace>");
    expect(html).toContain("Missing packet");
    expect(html).toContain("empty model response");
  } finally {
    log.mockRestore();
  }
});
it("keeps sparse pairs insufficient and refuses repeated attempts, foreign scope, digest changes and untrusted signatures", () => {
  const one = packet(1, alpha, 20, { noProof: true });
  let path = manifest([one, null]);
  const arm = compareDecisionPackets(path, keys.publicKey).arms[0]!;
  expect(arm).toMatchObject({
    passed: 0,
    unavailable: 4,
    measuredSuccessRate: null,
    valuePoints: {
      pairedCases: 0,
      interval: { status: "insufficient", interval: null },
    },
  });
  path = manifest([one, one]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /Repeated/
  );
  path = manifest([one, packet(2, alpha, 20, { scope: "other" })]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /scope differs/
  );
  path = manifest([{ ...one, sha256: sha256Hex("bad") }, null]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /declared digest/
  );
  path = manifest([one, null]);
  const other = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "pem" })
    .toString();
  expect(() => compareDecisionPackets(path, other)).toThrow(
    /trusted key mismatch/
  );
});
