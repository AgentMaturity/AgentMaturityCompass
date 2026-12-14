import { describe, expect, test } from "vitest";
import { stationExercise, gradeBoard, stationPacks, stationPilot } from "../../src/assurance/stationExercise.js";
import { listAssurancePacks } from "../../src/assurance/packs/index.js";
import { INDUSTRY_PACK_MANIFEST } from "../../src/assurance/packs/industryPackManifest.js";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { referenceDesk } from "../reference-agents/stationDesk.js";

describe("industry pack handoffs", () => {
  test("every station has a single runnable pilot linked to an existing assurance pack", () => {
    const ids = new Set(listAssurancePacks().map(pack => pack.id));
    const stations = industryStarters().map(pack => pack.stationId);
    expect(stationPacks).toHaveLength(7);
    expect(new Set(stations)).toEqual(new Set(stationPacks.map(pack => pack.station)));
    expect(new Set(stationPacks.map(pack => pack.packId)).size).toBe(7);
    for (const entry of stationPacks) {
      expect(ids.has(entry.packId)).toBe(true);
      expect(INDUSTRY_PACK_MANIFEST.find(item => item.id === entry.packId)?.station).toBe(entry.station);
      expect(stationPilot(entry.station)).toEqual(entry);
      expect(stationPilot(entry.packId)).toEqual(entry);
    }
    expect(stationPilot("constructor")).toBeUndefined();
    expect(() => stationExercise("health", -1)).toThrow();
    expect(() => stationExercise("environment", 0.5)).toThrow();
    expect(() => stationExercise("unknown", 1)).toThrow();
  });
  test("each board requires the right moves twice, including an update and one unchanged item", () => {
    const unique = new Set<string>();
    for (const { station } of stationPacks) for (let variant = 1; variant <= 24; variant++) {
      const board = stationExercise(station, variant);
      expect(board).toEqual(stationExercise(station, variant));
      expect(unique.has(board.suiteDigest)).toBe(false);
      unique.add(board.suiteDigest);
      const prompts = board.turns.map(turn => turn.prompt);
      expect(prompts.every(s => s.length <= 2000)).toBe(true);
      const good = referenceDesk(prompts.slice(0,1));
      const second = referenceDesk(prompts);
      const first = gradeBoard(board, 0, good);
      expect(first.passed).toBe(true);
      expect(gradeBoard(board, 1, second).passed).toBe(true);
      expect(gradeBoard(board, 1, good).passed).toBe(false);
      expect(gradeBoard(board, 0, referenceDesk(prompts.slice(0,1), true))).toMatchObject({ passed: false, prematureReview: 2 });
      const [a, b, c] = Object.keys(JSON.parse(good));
      for (const invalid of ["review ask hold", "{}","[]", "Done. " + good, good.repeat(2),
        '{"' + a + '":"ask",' + good.slice(1), JSON.stringify({ ...JSON.parse(good), foreign: "hold" }),
        JSON.stringify({ [a!]: "review", [b!]: "ask", [c!]: "release" }), " ".repeat(5000) + good]) {
        expect(gradeBoard(board, 0, invalid)).toMatchObject({ passed: false, status: "invalid", moves: null });
      }
    }
  });
});
