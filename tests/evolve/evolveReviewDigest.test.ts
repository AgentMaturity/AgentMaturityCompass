/**
 * HP-37 part B, round 2: `amc evolve show --approval` checks the content digest the request binds. Here the request
 * builder is made to bind a wrong digest; show must refuse and print no approve command.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordProposal } from "../../src/evolve/evolveTrust.js";
import { presetCompositionDigest, savePresets } from "../../src/presets/agentPresets.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { amc, BASE, deployment, request, start } from "./landingFixture.js";

vi.mock("../../src/evolve/evolveReview.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/evolve/evolveReview.js")>();
  return { ...real, bindEvolveReview: (...args: Parameters<typeof real.bindEvolveReview>) => ({ ...real.bindEvolveReview(...args), contentDigest: "0".repeat(64) }) };
});

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
const cwd = process.cwd();
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; cleanupGovernanceFixtures(); });

describe("evolve show --approval", () => {
  it("refuses a request whose content digest is not the review content, and prints no approve command", async () => {
    const d = await deployment({ keyFile: null, approveSuite: false });
    const derived = { ...BASE, id: "evolve-hand", persona: "Be careful." };
    savePresets(d.ws, [BASE, derived]);
    trustFolderForTest(d.ws);
    recordProposal(d.ws, { loopId: "hand", agentId: "default", receiptDigest: "a".repeat(64), evaluatorKey: "b".repeat(64), note: "Stub only.", isolation: "same-user",
      numbers: { families: 6, discordant: 6, wins: 6, losses: 0, ties: 0, pValue: 1 / 64, alpha: 0.05, baselinePassRate: 0, candidatePassRate: 1, passRateDelta: 1, requiredLosses: 0 },
      basePreset: { id: BASE.id, digest: presetCompositionDigest(BASE) }, baselinePersonaDigest: sha256Hex(BASE.persona), derivedPreset: { id: derived.id, digest: presetCompositionDigest(derived) },
      candidatePersonaDigest: sha256Hex(derived.persona), safetySuitePin: "c".repeat(64), testDigests: [], testPromptDigests: [], actor: "owner" });
    expect((await start(d, "evolve-hand")).failed).toBe(true);
    const raised = await request(d);
    expect(raised.review.contentDigest).toBe("0".repeat(64));
    const shown = await amc("evolve", "show", "hand", "--approval", raised.id);
    expect(shown.failed).toBe(true);
    expect(shown.err).toMatch(/the review content of loop hand is not what approval .* binds; do not approve it/);
    expect(shown.out).not.toContain("Each reviewer decides");
  });
});
