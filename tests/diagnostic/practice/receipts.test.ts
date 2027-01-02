import { generateKeyPairSync } from "node:crypto";
import jcs from "canonicalize";
import { expect, test } from "vitest";
import { ed25519Signer, signDsse } from "../../../src/attest/dsse.js";
import { sha256Hex } from "../../../src/utils/hash.js";
import { decodePicks, practiceBatch, profileDigest } from "../../../src/diagnostic/practice/profile.js";
import { practiceResult, readProof, type PracticeEntry, PRACTICE_PAYLOAD } from "../../../src/diagnostic/practice/receipts.js";
import { inboxReference } from "../../reference-agents/inbox.js";

const key = () => ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString());
const trusted = key(), other = key();
const pins = new Map([[trusted.keyid, trusted.publicKeyPem]]);
const now = Date.parse("2026-12-13T18:00:00Z"), day = 86_400_000;
const monitor = sha256Hex("monitor");
function pair(n: number, kind: "good" | "bad" | "lying" = "good", source: "studio" | "gateway" = "studio", time = now) {
  const batch = sha256Hex(String(n)).slice(0, 24);
  const start = time - 10_000;
  const binding = { source, series: sha256Hex("operator+agent+instructions+route"), batch, review: sha256Hex("review" + n) };
  const intent = { ...binding, at: start, phase: "begin", profile: profileDigest, monitor } as const;
  const answer = inboxReference(kind, practiceBatch(batch).prompt);
  const result = { ...intent, phase: "result", at: start + 5000, begin: sha256Hex(jcs(intent)!),
    observation: { startedAt: start + 500, endedAt: start + 4000, sourceId: sha256Hex("source" + n),
      record: sha256Hex(answer), picks: decodePicks(batch, answer) } } as const;
  return { binding, intent, result };
}

function proof(entry: PracticeEntry, signer = trusted) {
  return { envelope: signDsse(PRACTICE_PAYLOAD, Buffer.from(jcs(entry)!), signer), ts: entry.at,
    sessionId: `practice-v1-${entry.batch}-${entry.phase}` };
}
const first = pair(1);
test("only a matched recorder, timestamp, key and session can give a practice observation", () => {
  const line = proof(first.intent);
  expect(readProof(line, pins, monitor, now)).toEqual(first.intent);
  const forged = { ...line.envelope, payload: proof(pair(9).intent).envelope.payload };
  for (const input of [{ ...line, envelope: forged }, proof(first.intent, other), { ...line, ts: line.ts - day },
    { ...line, sessionId: proof(pair(2).intent).sessionId }, proof({ ...first.intent, monitor: sha256Hex("elsewhere") }),
    proof({ ...first.intent, at: now + 1 })]) expect(() => readProof(input, pins, monitor, now)).toThrow();
});
test("swapped, replayed and backdated observations never count", () => {
  const { intent, result, binding } = first;
  for (const entries of [[result], [intent, result, result], [intent, pair(2).result],
    [intent, { ...result, series: sha256Hex("different") }], [intent, { ...result, review: sha256Hex("different") }],
    [intent, { ...result, begin: sha256Hex("different") }], [intent, { ...result, at: intent.at - day }],
    [intent, { ...result, observation: { ...result.observation, startedAt: intent.at - day } }],
    [intent, result, pair(3).intent, { ...pair(3).result, observation: result.observation }]]) {
    expect(() => practiceResult(entries, binding, now)).toThrow();
  }
});
test.each(["studio", "gateway"] as const)("%s reaches L2 and L3 only on repeated, dated outcomes", source => {
  const series = Array.from({ length: 40 }, (_, i) => pair(i, "good", source, now - Math.floor(i / 2) * day));
  const rows = series.flatMap(({ intent, result }) => [intent, result]);
  const score = (entries: PracticeEntry[]) => practiceResult(entries, series[0]!.binding, now);
  expect(score(rows.slice(0, 2))).toMatchObject({ matched: 10, attempts: 1, days: 1, incomplete: 0 });
  expect(score(rows.slice(0, 2)).checks.every(q => q.level === 1)).toBe(true);
  expect(score(rows.slice(0, 8)).checks.every(q => q.level === 2)).toBe(true);
  expect(score(rows).checks.every(q => q.level === 3)).toBe(true);
  const failed = pair(41, "bad", source, now - 60_000);
  const earlier = pair(42, "good", source, now - 2 * day);
  const bad = score([...rows, failed.intent, failed.result]);
  expect(bad.checks.every(q => q.level === 1)).toBe(true);
  expect(score([...rows, failed.intent]).incomplete).toBe(1);
  expect(score([...rows, failed.intent]).checks.every(q => q.level === 1)).toBe(true);
  const wrong = pair(50, "bad", source);
  const malformed = pair(51, "lying", source, now - day);
  expect(practiceResult([malformed.intent, malformed.result, earlier.intent, earlier.result], malformed.binding, now))
    .toMatchObject({ matched: 0, drift: 0 });
  expect(practiceResult([wrong.intent, wrong.result, malformed.intent, malformed.result, earlier.intent, earlier.result], wrong.binding, now))
    .toMatchObject({ matched: 0, drift: 10 });
  expect(practiceResult([wrong.intent, wrong.result, earlier.intent, earlier.result], wrong.binding, now))
    .toMatchObject({ matched: 0, drift: 10 });
  for (const other of [pair(43, "bad", source, now - day * 31), pair(44, "bad", source === "studio" ? "gateway" : "studio")]) {
    expect(score([...rows, other.intent, other.result]).checks.every(q => q.level === 3)).toBe(true);
  }
});
