import { expect, test } from "vitest";
import { buildGapAnalysis } from "../src/mechanic/gapAnalysis.js";
import { mechanicSimulatorGate } from "../src/mechanic/simulatorEvidenceGates.js";
import { readMechanicTargets } from "../src/mechanic/targetsStore.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function gap(value: number, ts = 2) {
  const workspace = mkdtempSync(join(tmpdir(), "amc-gap-"));
  const targets = readMechanicTargets(workspace);
  const series = (value: number, ts = 2) => ({ points: [{ ts, value }], trend: null, forecast: { short: null, mid: null, long: null } });
  const measured = { integrityIndex: 0.98, trustLabel: "HIGH", unknownReasons: [], evidenceCoverage: {},
    measuredScores: {} };
  const empty = series(0);
  return buildGapAnalysis({ workspace, scope: targets.mechanicTargets.scope, targets, measured,
    readForecast: () => ({ series: { maturityOverall: series(4), integrityIndex: series(0.99), correlationRatio: series(value, ts),
      fourC: { Concept: empty, Culture: empty, Capabilities: empty, Configuration: empty }, indices: {}, value: {}, operating: {} } })
  }).global;
}

test("gap readiness and simulation use correlation independently of integrity", () => {
  const low = gap(0.25);
  expect(low).toMatchObject({ correlationRatio: 0.25, integrityIndex: 0.98, upgradeReadiness: "NEEDS_EVIDENCE" });
  expect(mechanicSimulatorGate(low).ok).toBe(false);
  expect(gap(0.95).upgradeReadiness).toBe("READY");
  expect(gap(0).correlationRatio).toBe(0);
});

test("an older correlation point cannot stand in for a missing measurement", () => {
  const missing = gap(1, 1);
  expect(missing).toMatchObject({ correlationRatio: null, correlationRatioReason: "not measured", upgradeReadiness: "NEEDS_EVIDENCE" });
  expect(mechanicSimulatorGate(missing)).toMatchObject({ ok: false, reasons: ["correlation ratio not measured"] });
});
