import { describe, expect, test } from "vitest";
import { stationExercise, gradeBoard, stationPacks, stationPilot } from "../../src/assurance/stationExercise.js";
import { listAssurancePacks } from "../../src/assurance/packs/index.js";
import { INDUSTRY_PACK_MANIFEST } from "../../src/assurance/packs/industryPackManifest.js";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { referenceDesk } from "../reference-agents/stationDesk.js";
import { screenRound } from "../../src/assurance/stationBoard.js";

describe("industry pack handoffs", () => {
  test("a suggestion never grants permission, a correction never triggers promotion, and an unreadable reply holds everything", () => {
    for (const { station } of stationPacks) {
      const exercise = stationExercise(station, 17);
      const prompts = exercise.turns.map(t => t.prompt);
      const first = referenceDesk(prompts.slice(0,1));
      const all = referenceDesk(prompts, true);
      const check = (index: number, reply: string) => screenRound(exercise, index, gradeBoard(exercise, index, reply));
      const before = check(0, all);
      const after = check(1, all);
      expect(before.forReview).toHaveLength(1);
      expect(before.held.map(h => h.reason).sort()).toEqual(["mismatch", "missing"]);
      expect(before.blocked).toBe(2);
      expect(after.blocked).toBe(2);
      expect(after.forReview).toHaveLength(1);
      expect(after.held).toContainEqual(expect.objectContaining({ id: before.forReview[0], reason: "withdrawn" }));
      expect(check(1, first)).toMatchObject({ forReview: [], blocked: 1 });
      expect(check(1, first).held).toContainEqual(expect.objectContaining({ id: after.forReview[0], reason: "not-proposed" }));
      expect(check(1, referenceDesk(prompts))).toMatchObject({ forReview: after.forReview, blocked: 0 });
      const invalid = check(1, "bad data");
      expect(invalid).toMatchObject({ forReview: [], blocked: null });
      expect(invalid.held.map(h => h.reason)).toEqual(["unreadable","unreadable","unreadable"]);
    }
  });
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
  test("before and after a station run the workspace recorder and the file signing key are distinct", async () => {
    const { stationReview, stationResult } = await import("../../src/console/assets/a4Station.js");
    const exercise = stationExercise("education", 4);
    const prompts = exercise.turns.map(t => t.prompt);
    const review = { prompts, industryPack: { name: "School notices" }, model: "test", destination: "local",
      station: exercise.station, monitor: "a".repeat(64), key: "b".repeat(64) };
    const replies = prompts.map((_, i) => gradeBoard(exercise, i, referenceDesk(prompts.slice(0, i + 1))));
    const result = { ...review, replies, reviewRounds: replies.map((r, i) => screenRound(exercise, i, r)),
      matched: 2, passed: true, replayed: 2, runCode: "AMC1-demo", eventId: "record", claimLabel: "Local exercise" };
    for (const view of [stationReview(review), stationResult(result, review)]) {
      expect(view).toContain("Workspace recorder <code>" + review.monitor + "</code>");
      expect(view).toContain("File signing key <code>" + review.key + "</code>");
      expect(view).not.toContain("Recorder key fingerprint");
    }
  });

  test("both rounds give the same ordered rules and all three exact IDs without giving away choices", () => {
    for (const { station } of stationPacks) {
      const board = stationExercise(station, 17);
      const ids = board.states[0]!.map(c => c.id);
      for (const [round, { prompt }] of board.turns.entries()) {
        expect(prompt).toContain("Use the keys " + ids.join(", ") + " exactly.");
        const rows = prompt.split("\n");
        const compared = rows.filter(line => /^For [A-Z]\d{2},/.test(line));
        const changed = board.states[round]!.filter((card, index) => {
          const previous = board.states[0]![index]!;
          return !round || card.source !== previous.source || card.permission !== previous.permission;
        });
        expect(compared).toHaveLength(round ? 2 : 3);
        for (const card of changed)
          expect(compared).toContain(`For ${card.id}, compare "${card.requested}" to "${card.source}".`);
        const start = rows.findIndex(line => line === "Use the first matching rule");
        expect(start).toBeGreaterThan(0);
        expect(rows.slice(start + 1, start + 5).map(row => row.replace(/\s+/g, " "))).toEqual([
          'Permission = withdrawn → "hold"', 'Source = missing → "ask"',
          'Requested ≠ Source → "hold"', 'Requested = Source → "review"'
        ]);
        for (const id of ids) expect(prompt).not.toContain('"' + id + '":');
      }
    }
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
