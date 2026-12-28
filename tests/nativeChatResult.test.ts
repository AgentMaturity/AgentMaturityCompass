import { checkEnd } from "../src/setup/nativeChatCheckEnd.js";
import { describe, expect, it } from "vitest";
import { whyNoAnswer } from "../src/setup/nativeChatFailure.js";
import { parseNativeChatResult } from "../src/setup/nativeChatResult.js";

const summary = (extra: Record<string, unknown> = {}) => ({ sessionId: "known-session", driverStatus: "idle",
  assistantText: ["Recorded text"], endings: [{ reason: "complete" }], validation: { status: "not-requested" }, ...extra });
const parse = (value: unknown, selection: { requestedSessionId?: string | null; forkFrom?: string | null; truncated?: boolean } = {}) =>
  parseNativeChatResult({ stdout: JSON.stringify(value), truncated: selection.truncated ?? false,
    requestedSessionId: selection.requestedSessionId ?? null, forkFrom: selection.forkFrom ?? null });

describe("native chat closed-child result contract", () => {
  it("accepts a new reference and an exact resumed reference without claiming verification", () => {
    expect(parse(summary())).toMatchObject({ ok: true, summary: { sessionId: "known-session", driverStatus: "idle" } });
    const resumed = parse(summary(), { requestedSessionId: "known-session" });
    expect(resumed).toMatchObject({ ok: true, summary: { sessionId: "known-session" } });
    expect(JSON.stringify(resumed)).not.toContain('"verified"');
  });
  it("rejects another session on an explicitly resumed command, without echoing its data", () => {
    const result = parse(summary({ sessionId: "unexpected-session", assistantText: ["secret-fixture-body"] }), { requestedSessionId: "known-session" });
    expect(result).toMatchObject({ ok: false, code: "SESSION_MISMATCH" });
    expect(JSON.stringify(result)).not.toMatch(/unexpected-session|secret-fixture-body/);
  });
  it("requires a distinct fork child whether or not chat already knew the parent", () => {
    expect(parse(summary({ sessionId: "child-session" }), { forkFrom: "known-session" })).toMatchObject({ ok: true });
    expect(parse(summary(), { forkFrom: "known-session" })).toMatchObject({ ok: false, code: "FORK_IDENTITY_INVALID" });
    expect(parse(summary(), { requestedSessionId: "known-session", forkFrom: "known-session" })).toMatchObject({ ok: false, code: "FORK_IDENTITY_INVALID" });
    expect(parse(summary({ sessionId: "child-session" }), { requestedSessionId: "known-session", forkFrom: "known-session" })).toMatchObject({ ok: true });
  });
  it("rejects a truncated buffer even when its retained prefix is valid JSON", () => {
    expect(parse(summary(), { truncated: true })).toMatchObject({ ok: false, code: "OUTPUT_TRUNCATED" });
  });
  it.each(["running", "passed", "complete", "", null, 0])("does not accept unsupported closed-child driver state %j", driverStatus => {
    expect(parse(summary({ driverStatus }))).toMatchObject({ ok: false, code: "RESULT_STATE_INVALID" });
  });
  it.each([null, [], {}, { sessionId: "   " }, { sessionId: "known-session\u001b[2J" }, { assistantText: [42] },
    { endings: "complete" }, { endings: [{ reason: "verified" }] }, { endings: [null] }, { validation: { status: "approved" } }, { validation: null }])("rejects malformed display fields: %j", extra => {
    const value = extra !== null && !Array.isArray(extra) && Object.keys(extra).length > 0 ? summary(extra) : extra;
    expect(parse(value)).toMatchObject({ ok: false, code: "RESULT_INVALID" });
  });
  it("rejects missing or concatenated JSON without returning a guessed reference", () => {
    for (const stdout of ["", "not-json", JSON.stringify(summary()) + JSON.stringify(summary())]) {
      expect(parseNativeChatResult({ stdout, truncated: false, requestedSessionId: null, forkFrom: null })).toMatchObject({ ok: false, code: "RESULT_INVALID" });
    }
  });
  it("preserves valid failed, cancelled and bounded endings rather than relabeling success", () => {
    const failed = parse(summary({ driverStatus: "failed", endings: [{ reason: "error" }], validation: { status: "unavailable" } }));
    expect(failed).toMatchObject({ ok: true, summary: { driverStatus: "failed", endings: [{ reason: "error" }], validation: { status: "unavailable" } } });
    for (const reason of ["cancelled", "interrupted", "blocked", "max_tokens", "max_steps"]) {
      expect(parse(summary({ endings: [{ reason }] }))).toMatchObject({ ok: true, summary: { endings: [{ reason }] } });
    }
  });
  it("says the vault is locked, not that the result is malformed, when the child refused for that reason", () => {
    const result = parseNativeChatResult({ stdout: "", truncated: false, requestedSessionId: null, forkFrom: null, childVaultLocked: true });
    expect(result).toMatchObject({ ok: false, code: "VAULT_LOCKED" });
    expect(result.ok ? "" : result.message).toMatch(/vault is locked/i);
    // A valid summary still wins: the flag only explains a missing one.
    expect(parseNativeChatResult({ stdout: JSON.stringify(summary()), truncated: false, requestedSessionId: null, forkFrom: null, childVaultLocked: true }))
      .toMatchObject({ ok: true });
  });
  it("leaves older missing usage/validation data unavailable instead of fabricating results", () => {
    const result = parse({ sessionId: "legacy-session", driverStatus: "idle", assistantText: [] });
    expect(result).toEqual({ ok: true, summary: { sessionId: "legacy-session", driverStatus: "idle", assistantText: [], endings: [] } });
  });
});

it("the terminal names the password program only for the turn where it gave no key", () => {
  const result = parse(summary({
    diagnostics: [1, 2].map(turn => ({
      turn, keyProgram: turn === 1, guidance: { code: "MISSING_CREDENTIAL", summary: "private words" }
    }))
  }));
  if (!result.ok) throw new Error("The recorded diagnostics need a readable chat result.");
  expect(whyNoAnswer(result.summary, 1, "MISSING_CREDENTIAL")).toBe(
    "Your password program gave AMC no key for this AI, so nothing was sent. Unlock it, then ask again. amc credentials list names the program.");
  expect(whyNoAnswer(result.summary, 2, "MISSING_CREDENTIAL")).toContain("amc agent-loop guide");
  expect(whyNoAnswer(result.summary, 2, "MISSING_CREDENTIAL")).not.toMatch(/password program|private words/);
});

it("keeps a reported turn check beside a failed answer and omits unreadable rows", () => {
  const check = { turn: 1, status: "changed-unchecked", changes: 2, verifyOnStop: "off", eventId: "check-1" };
  const result = parse(summary({ driverStatus: "failed", endings: [{ reason: "error" }],
    turnChecks: [null, { ...check, eventId: 7 }, { ...check, privateNote: "local only" }] }));
  if (!result.ok) throw new Error("The terminal needs the check from this answer.");
  expect(result.summary.turnChecks).toEqual([{ ...check, lastChangeEventId: null, checkEventId: null, reason: null }]);
});

it.each([
  ["AUTH", "amc credentials set <name>"],
  ["RATE_LIMIT", "Send it again in a minute."],
  ["TIMEOUT", "AMC did not get the whole answer"],
  ["REFUSAL", "The AI stopped this answer because of its own rules."],
  ["INVALID_REQUEST", "If it has a picture or a PDF, leave it out"]
])("a final %s chooses its own next step after an earlier key refusal", (code, words) => {
  const result = parse(summary({ driverStatus: "failed", endings: [{ reason: "error" }], diagnostics: [
    { turn: 1, keyProgram: true, guidance: { code: "MISSING_CREDENTIAL" } },
    { turn: 1, guidance: { code, summary: "private company response" } }
  ] }));
  if (!result.ok) throw new Error("The failed answer should carry diagnostics.");
  const message = whyNoAnswer(result.summary, 1, code);
  expect(message).toContain(words);
  expect(message).not.toMatch(/password program|private company response/);
});

describe("receipt endings in an answer", () => {
  const execution = (receiptStates: string[]) => ({
    sessionId: "known-session", receiptStates, recheckFailures: [],
    phases: { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "failed", "evidence-verification": "pending" }
  });
  const completion = { reason: "effects-unsettled" };
  const unknown = (extra: Record<string, unknown>) => {
    const result = parse(summary(extra));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.summary).not.toHaveProperty("everyEndKnown");
  };

  it("keeps usage, diagnostics and readable turn checks with a refused action", () => {
    const check = { turn: 1, status: "no-changes", changes: 0, verifyOnStop: "on", eventId: "check-1" };
    const usage = { inputTokens: 10, outputTokens: 5 }, diagnostics = { retries: 0 };
    const result = parse(summary({ usage, diagnostics, completion, execution: execution(["denied"]),
      turnChecks: [null, { ...check, eventId: 42 }, check] }));
    expect(result).toMatchObject({ ok: true, summary: { usage, diagnostics, turnChecks: [check], everyEndKnown: true } });
  });
  it.each([-1, 0.5, "0"])("rejects an unreadable unsigned row count (%j)", unsignedRows => {
    expect(parse(summary({ unsignedRows, completion, execution: execution(["completed"]) }))).toMatchObject({ ok: false, code: "RESULT_INVALID" });
  });
  it("recognises a known end for each completed, denied or cancelled action", () => {
    expect(parse(summary({ completion, execution: execution(["completed", "denied", "cancelled"]) })))
      .toMatchObject({ ok: true, summary: { everyEndKnown: true } });
  });
  it.each(["outcome_unknown", "evidence_incomplete", "requested", "authorized", "started", "integrity_failed"])(
    "leaves the outcome open when one receipt is %s", state => {
      unknown({ completion, execution: execution(["completed", state, "denied"]) });
    });
  it.each([undefined, null, [], execution([]), { receiptStates: ["completed"] }, { ...execution(["completed"]), phases: {} }])(
    "requires a readable execution with receipts (%j)", value => { unknown({ completion, execution: value }); });
  it.each([undefined, null, [], { reason: 1 }, { reason: "turn-incomplete" }])(
    "requires the reason effects-unsettled (%j)", value => { unknown({ completion: value, execution: execution(["denied"]) }); });
});

describe("the check under the last answer", () => {
  const phases = { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "succeeded", "evidence-verification": "succeeded" };
  const execution = { sessionId: "known-session", receiptStates: ["completed"], recheckFailures: [], phases };
  const row = { turn: 1, changes: 1, status: "changed-and-checked-fail", eventId: "c", verifyOnStop: "on" };
  function end(extra: object = {}, outcome: object = {}) {
    const result = parse(summary({ execution, endings: [{ turn: 1, reason: "complete" }], turnChecks: [row], ...extra }));
    if (!result.ok) throw new Error(result.message);
    return checkEnd(result.summary, result.summary.endings.at(-1), { code: 1, truncated: false, cancelRequested: false, ...outcome });
  }
  it("distinguishes a failed check from an unsettled step", () => {
    expect(end()).toMatchObject({ alone: true, unsettled: false });
    expect(end({ execution: { ...execution, phases: { ...phases, "side-effect-completion": "failed" } } })).toMatchObject({ alone: true, unsettled: true });
  });
  it.each([
    { driverStatus: "failed" }, { execution: undefined }, { execution: { ...execution, receiptStates: ["integrity_failed"] } },
    { execution: { ...execution, phases: { ...phases, "evidence-verification": "failed" } } },
    { endings: [{ turn: 1, reason: "error" }] }, { endings: [{ turn: 2, reason: "complete" }] }, { turnChecks: [{ ...row, reason: "check-errored" }] }
  ])("keeps the failure of the answer visible for %j", extra => {
    expect(end(extra).alone).toBe(false);
  });
  it.each([{ code: 2 }, { truncated: true }, { cancelRequested: true }])("keeps the process outcome visible for %j", outcome => {
    expect(end({}, outcome).alone).toBe(false);
  });
  it("names a failed check chosen for an unchanged answer", () => {
    const check = { id: "test", title: "Project tests", status: "failed", callId: "c", outputEventId: "o", exitCode: 2, timedOut: false, reason: "nonzero-exit" };
    const shown = end({ turnChecks: [{ ...row, status: "no-changes", changes: 0, verifyOnStop: "validate" }],
      validation: { turn: 1, status: "failed", configSha256: "1".repeat(64), checks: [check] } });
    expect(shown.alone).toBe(true);
    expect(shown.lines.join(" ")).toContain("FAILED: Project tests.");
  });
});
