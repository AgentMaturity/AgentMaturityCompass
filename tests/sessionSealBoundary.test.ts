import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as highWater from "../src/keys/highWater.js";
import { legacySessionSealAdmission, readSessionSealBoundary, recordSessionSealBoundary, sqliteLegacyEmptySealDigest, type AuthenticatedSessionSealHistory } from "../src/session/sessionSealBoundary.js";
import { SESSION_SEAL_V2_PREFIX } from "../src/trust/sessionSealFormat.js";
import type { SessionRecord } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";

type Backend = "sqlite" | "jsonl";

let root: string;
let workspace: string;
const first = sha256Hex("first fixture event");
const second = sha256Hex("second fixture event");
const third = sha256Hex("third fixture event");
const other = sha256Hex("a different fixture event");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-seal-boundary-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "home"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function observation(...hashes: string[]): AuthenticatedSessionSealHistory {
  return { eventCount: hashes.length, eventHashAt: (position: number) => hashes[position - 1] };
}

function record(backend: Backend, history: ReturnType<typeof observation>, eventCount = history.eventCount) {
  return recordSessionSealBoundary(workspace, backend, history, eventCount);
}

it("reports an unchecked boundary on a machine with no mark and leaves its state unchanged", () => {
  const boundary = readSessionSealBoundary(workspace, "sqlite", observation(first));
  expect(boundary).toEqual({ status: "unchecked" });
  expect(legacySessionSealAdmission(boundary, 1)).toBe("unchecked");
  expect(existsSync(highWater.highWaterPath())).toBe(false);
});

it("records genesis without a row witness and refuses a subsequent legacy seal", () => {
  const eventHashAt = vi.fn(() => undefined);
  expect(record("jsonl", { eventCount: 0, eventHashAt })).toBe(true);
  expect(eventHashAt).not.toHaveBeenCalled();
  const reopened = readSessionSealBoundary(workspace, "jsonl", observation(first));
  expect(reopened).toEqual({ status: "checked", cutoverEventCount: 0, cutoverPosition: 1 });
  expect(legacySessionSealAdmission(reopened, 1)).toBe("refused");
});

it("admits only legacy seals ending strictly before the inclusive cutover position and does not advance it", () => {
  const history = observation(first, second, third);
  expect(record("sqlite", history, 1)).toBe(true);
  expect(record("sqlite", history)).toBe(true);
  const advanced = readSessionSealBoundary(workspace, "sqlite", history);
  expect(advanced).toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
  expect(legacySessionSealAdmission(advanced, 1)).toBe("admitted");
  expect(legacySessionSealAdmission(advanced, 2)).toBe("refused");
  expect(legacySessionSealAdmission(advanced, 3)).toBe("refused");
  expect(() => legacySessionSealAdmission(advanced, 0)).toThrow(/positive.*position/i);
});

it.each(["tail", "after-prefix"] as const)("preserves the earlier %s placement without the first-use label", placement => {
  const key = `session-seal-boundary:jsonl:${sha256Hex(realpathSync(workspace))}`;
  const old = sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v2", key, position: 2, head: second,
    legacyEmptySealDigest: null, placement, firstUse: true }));
  highWater.recordHighWater(key, 2, old);
  const boundary = readSessionSealBoundary(workspace, "jsonl", observation(first, second, third));
  expect(boundary).toEqual({ status: "checked", cutoverEventCount: 2, cutoverPosition: placement === "tail" ? 2 : 3 });
});

it("uses the following row for an older checkpoint without explicit inclusive placement", () => {
  const key = `session-seal-boundary:jsonl:${sha256Hex(realpathSync(workspace))}`;
  const old = sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v1", key, position: 2, head: second, legacyEmptySealDigest: null }));
  highWater.recordHighWater(key, 2, old);
  const boundary = readSessionSealBoundary(workspace, "jsonl", observation(first, second, third));
  expect(boundary).toEqual({ status: "checked", cutoverEventCount: 2, cutoverPosition: 3 });
  expect(legacySessionSealAdmission(boundary, 2)).toBe("admitted");
  expect(legacySessionSealAdmission(boundary, 3)).toBe("refused");
});

it("checks the recorded prefix position even when the current snapshot is longer", () => {
  record("sqlite", observation(first, second));
  const eventHashAt = vi.fn((position: number) => [first, other, third][position - 1]);
  expect(() => readSessionSealBoundary(workspace, "sqlite", { eventCount: 3, eventHashAt })).toThrow("FORK_DETECTED");
  expect(eventHashAt).toHaveBeenCalledExactlyOnceWith(2);
  expect(() => readSessionSealBoundary(workspace, "sqlite", { eventCount: 3, eventHashAt: () => undefined })).toThrow(/missing.*prefix/i);
  expect(() => readSessionSealBoundary(workspace, "sqlite", observation(first))).toThrow("ROLLBACK_DETECTED");
});

it("scopes marks to the canonical workspace and to the physical store", () => {
  record("sqlite", observation(first));
  const alias = join(root, "workspace-alias");
  const separate = join(root, "other-workspace");
  symlinkSync(workspace, alias, "dir");
  mkdirSync(separate);
  expect(readSessionSealBoundary(alias, "sqlite", observation(first))).toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
  expect(readSessionSealBoundary(separate, "sqlite", observation(first))).toEqual({ status: "unchecked" });
  expect(readSessionSealBoundary(workspace, "jsonl", observation(first))).toEqual({ status: "unchecked" });
  record("jsonl", observation(first, second));
  expect(readSessionSealBoundary(workspace, "jsonl", observation(first, second))).toEqual({ status: "checked", cutoverEventCount: 2, cutoverPosition: 3 });
  expect(readSessionSealBoundary(workspace, "sqlite", observation(first, second))).toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
});

it("leaves an unavailable mark unchecked", () => {
  vi.spyOn(highWater, "recordHighWater").mockReturnValueOnce(false);
  expect(record("sqlite", observation(first))).toBe(false);
  expect(readSessionSealBoundary(workspace, "sqlite", observation(first))).toEqual({ status: "unchecked" });
});

it("refuses malformed marks and malformed observed positions", () => {
  expect(record("sqlite", observation("invalid-digest"))).toBe(false);
  expect(() => readSessionSealBoundary(workspace, "sqlite", { eventCount: -1, eventHashAt: () => first })).toThrow(/event count/i);
  const path = highWater.highWaterPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"type":"wrong"}', { mode: 0o600 });
  expect(record("sqlite", observation(first))).toBe(false);
  expect(() => readSessionSealBoundary(workspace, "sqlite", observation(first))).toThrow(/not a valid amc.high-water file/i);
});

it("commits to the exact set of older sealed-empty SQLite records independently of record order", () => {
  const old: SessionRecord = { session_id: "old-a", started_ts: 10, ended_ts: 11, runtime: "unknown", binary_path: "fixture",
    binary_sha256: first, session_final_event_hash: sha256Hex("EMPTY_SESSION"), session_seal_sig: "legacy-signature-shape" };
  const another = { ...old, session_id: "old-b" };
  const digest = sqliteLegacyEmptySealDigest([old, another]);
  const after = { ...old, session_id: "new", session_seal_sig: SESSION_SEAL_V2_PREFIX + Buffer.alloc(64).toString("base64") };
  const original = { ...observation(first), legacyEmptySealDigest: digest };
  record("sqlite", original);
  expect(readSessionSealBoundary(workspace, "sqlite", { ...original, legacyEmptySealDigest: sqliteLegacyEmptySealDigest([after, another, old]) }))
    .toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
  expect(() => readSessionSealBoundary(workspace, "sqlite", { ...original, legacyEmptySealDigest: sqliteLegacyEmptySealDigest([old]) }))
    .toThrow("FORK_DETECTED");
});
