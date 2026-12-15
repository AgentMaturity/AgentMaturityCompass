import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { verifyPilot } from "../../src/assurance/stationPilot.js";
import { runCheckCode } from "../../src/attest/runManifestVerification.js";
import { sha256Hex } from "../../src/utils/hash.js";

// Unmodified v1 from 02cc63efd, local test workspace and fictional cards. Only the public key travels with it.
const file = resolve("tests/fixtures/station/environment-v1.json");
const key = "0a4644d0b9019b0076bc6fd57a3a8168df7272bf7c1c8dbab2edd4d5cdcf3fd2";
const code = `AMC1-${key}-f1230e80b6473d74b709ad78b4a5ad990f947465b23ee93836618e4715107546`;

test("a v1 file from before checked lists replays both mistakes and withdraws the earlier suggestion", async () => {
  const saved = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  expect(sha256Hex(saved)).toBe("69ae726272db0d5f998e60d40dafd5a69ffb509fa8db43b83bb02530abe95bc3");
  const proof = JSON.parse(saved);
  expect(runCheckCode(key, proof.envelope.payload)).toBe(code);
  expect(await verifyPilot(proof, key)).toMatchObject({
    passed: false, matched: 0, replayed: 2,
    reviewRounds: [
      { forReview: ["Y61"], blocked: 1, held: [{ id: "F11", reason: "missing" }, { id: "M84", reason: "mismatch" }] },
      { forReview: ["F11"], blocked: 1, held: [{ id: "M84", reason: "mismatch" }, { id: "Y61", reason: "withdrawn" }] }
    ]
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the offline checker explains both v1 lists", async () => {
  const { chromium, webkit } = await import("@playwright/test");
  const { checkOfflinePilot } = await import("../helpers/offlinePilot.js");
  const browser = await (process.env.AMC_DRAFT_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
  try {
    await checkOfflinePilot(browser, resolve("dist/console/assets/check-evidence.html"), file, code, 0, {
      "For review after round 1": "Y61",
      "Held after round 1": "F11 · A source is missing. M84 · The codes do not match.",
      "For review after round 2": "F11",
      "Held after round 2": "M84 · The codes do not match. Y61 · Permission was withdrawn."
    });
  } finally { await browser.close(); }
}, 90_000);
