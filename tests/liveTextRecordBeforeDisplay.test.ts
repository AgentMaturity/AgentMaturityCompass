import { rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { LiveTextPreview, type LiveTextPreviewEvent } from "../src/llm/adapter/liveTextPreview.js";
import type { StreamChunk } from "../src/llm/streamChunk.js";
import { LIVE_TEXT_COMMITTED_AUDIT, liveTextCommittedMeta, liveTextPauseMs } from "../src/session/liveTextCommitRule.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { loopHarness, type LoopHarness } from "./helpers/agentLoopHarness.js";

/**
 * HP-27 record before display: no text reaches the display sink before a signed LIVE_TEXT_COMMITTED row commits to it.
 * The order is read from the real writer (the session's committed rows) at the moment each piece is displayed.
 */
const open: LoopHarness[] = [];
afterEach(() => {
  for (const harness of open.splice(0)) { harness.finish(); rmSync(harness.dir, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

const PIECES = ["A".repeat(1500), "B".repeat(1500), "C".repeat(1500), "D".repeat(10)];
const RAW = PIECES.join("");
const meta = (row: EvidenceEvent) => JSON.parse(row.meta_json) as Record<string, unknown>;
type Commit = { ordinal: number; bytes: number; sha256: string };
const commitsOf = (rows: readonly EvidenceEvent[]): Commit[] => rows
  .filter(row => row.event_type === "audit" && meta(row).auditType === LIVE_TEXT_COMMITTED_AUDIT)
  .flatMap(row => meta(row).blocks as Commit[]);
const settlementsOf = (rows: readonly EvidenceEvent[]) => rows
  .filter(row => row.event_type === "audit" && meta(row).auditType === "LIVE_TEXT_SETTLED").map(meta);

function textReply(): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockKind: "text" },
    ...PIECES.map(text => ({ type: "text-delta" as const, index: 0, text })),
    { type: "block-end", index: 0, block: { kind: "text", text: RAW } },
    { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
    { type: "finish", reason: { kind: "stop" } }
  ];
}

/** A stream that delivers two pieces and then loses its connection. */
function cutReply(): () => AsyncIterable<StreamChunk> {
  return async function* cut() {
    yield { type: "block-start", index: 0, blockKind: "text" };
    yield { type: "text-delta", index: 0, text: PIECES[0]! };
    yield { type: "text-delta", index: 0, text: PIECES[1]! };
    throw new Error("connection reset by peer");
  };
}

async function run(script: StreamChunk[] | (() => AsyncIterable<StreamChunk>), retries = true) {
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", `${process.env.TMPDIR ?? "/tmp"}/amc-live-text-order-checkpoints`);
  const shown: { text: string; committedAtDisplay: Commit[] }[] = [];
  const ends: LiveTextPreviewEvent[] = [];
  let harness: LoopHarness | undefined;
  harness = loopHarness({ scripts: [script], ...(retries ? {} : { retry: { mode: "normal" as const, maxRetries: 0, backoff: { initialDelayMs: 1, maxDelayMs: 1 } } }), onLiveText: event => {
    if (event.kind === "end") { ends.push(event); return; }
    if (event.kind === "thinking") return;
    // Read the writer's committed rows at the very moment the text is displayed.
    shown.push({ text: event.text, committedAtDisplay: commitsOf(harness!.events()) });
  } });
  open.push(harness);
  harness.driver.followup("Say something long.");
  await harness.driver.whenIdle();
  return { harness, shown, ends };
}

describe("live text is committed to the signed record before it is displayed", () => {
  it("never displays text before the LIVE_TEXT_COMMITTED row that covers it", async () => {
    const { harness, shown, ends } = await run(textReply());
    expect(shown.map(item => item.text).join("")).toBe(RAW);
    let displayed = 0;
    for (const item of shown) {
      displayed += Buffer.byteLength(item.text);
      // The newest commitment covers at least what is shown (the preview may hold back a possible credential suffix),
      // and commits to exactly the provider's text up to its length.
      const latest = item.committedAtDisplay.filter(commit => commit.ordinal === 0).at(-1)!;
      expect(latest.bytes).toBeGreaterThanOrEqual(displayed);
      expect(latest.sha256).toBe(sha256Hex(Buffer.from(RAW).subarray(0, latest.bytes)));
    }
    // More than one flush, so the order is checked across commitments, not only at the end.
    expect(commitsOf(harness.events()).map(commit => commit.bytes)).toEqual([1500, 4510]);
    expect(ends).toEqual([expect.objectContaining({ kind: "end", truncated: false })]);
    expect(settlementsOf(harness.events())).toEqual([expect.objectContaining({ verdict: "complete" })]);
  });

  it("an aborted stream settles with what was committed and shows nothing uncommitted", async () => {
    const { harness, shown, ends } = await run(cutReply(), false);
    const displayed = shown.map(item => item.text).join("");
    const commits = commitsOf(harness.events());
    const last = commits.at(-1)!;
    // The first piece was committed and shown; the second waited for its flush when the connection dropped, so it is not shown.
    expect(commits.map(commit => commit.bytes)).toEqual([1500]);
    expect(displayed).toBe(PIECES[0]);
    const [settled] = settlementsOf(harness.events());
    expect(settled).toMatchObject({ verdict: "prefix", blocks: [expect.objectContaining({ ordinal: 0, bytes: last.bytes, sha256: last.sha256 })] });
    // A reader that shows the next request's text instead must know that this one failed.
    expect(ends).toEqual([expect.objectContaining({ kind: "end", truncated: true, failed: true })]);
  });

  it("the verifier's live text check passes a clean stream and fails a signed but doctored commitment", async () => {
    const { harness } = await run(textReply());
    const liveTextErrors = () => verifyLedgerIntegrity(harness.dir).errors.filter(error => error.includes("live text"));
    expect(liveTextErrors()).toEqual([]);
    const header = harness.events().find(row => row.event_type === "request/header")!.id;
    // A key holder appends a commitment that claims less text than was shown, after the request settled.
    const doctored = harness.session.recordProjectedEvidence({ eventType: "audit", payload: "",
      meta: liveTextCommittedMeta(header, [{ ordinal: 0, bytes: 1, sha256: sha256Hex("A") }]) });
    expect(liveTextErrors()).toEqual([`Session history rule invalid: live text row ${doctored.eventId} comes after request ${header} settled its live text`]);
  });
});

describe("a failed commitment displays nothing", () => {
  function preview(record: (meta: Record<string, unknown>) => void) {
    const events: LiveTextPreviewEvent[] = [];
    const log: string[] = [];
    const instance = new LiveTextPreview({ sessionId: "s", headerEventId: "h", secret: null, now: () => 0,
      notify: event => { events.push(event); log.push(`display:${event.kind}`); },
      record: meta => { log.push(`record:${String(meta.auditType)}`); record(meta); return { seq: 1 }; } });
    return { instance, events, log };
  }

  it("shows no text and reports truncation when the first commitment cannot be written", () => {
    const { instance, events, log } = preview(() => { throw new Error("disk full"); });
    instance.push({ type: "block-start", index: 0, blockKind: "text" });
    instance.push({ type: "text-delta", index: 0, text: "secret plans" });
    instance.push({ type: "text-delta", index: 0, text: " more" });
    instance.push({ type: "finish", reason: { kind: "stop" } });
    instance.finish();
    expect(events.filter(event => event.kind === "text")).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ kind: "end", truncated: true })]);
    expect(log).toEqual(["record:LIVE_TEXT_COMMITTED", "display:end"]);
  });

  it("stops at the last commitment that was written when a later one fails", () => {
    let calls = 0;
    const { instance, events, log } = preview(() => { calls += 1; if (calls > 1) throw new Error("disk full"); });
    instance.push({ type: "block-start", index: 0, blockKind: "text" });
    instance.push({ type: "text-delta", index: 0, text: "first" });
    instance.push({ type: "text-delta", index: 0, text: "x".repeat(4096) });
    instance.push({ type: "finish", reason: { kind: "stop" } });
    instance.finish();
    expect(events.filter(event => event.kind === "text").map(event => event.kind === "text" ? event.text : "")).toEqual(["first"]);
    expect(log).toEqual(["record:LIVE_TEXT_COMMITTED", "display:text", "record:LIVE_TEXT_COMMITTED", "display:end"]);
  });
});

describe("flush timing, settlement and bounds of the live preview", () => {
  function preview(secret: string | null = null, earlierRows = 0) {
    const events: LiveTextPreviewEvent[] = [];
    const rows: Record<string, unknown>[] = [];
    let clock = 0;
    const instance = new LiveTextPreview({ sessionId: "s", headerEventId: "h", secret, now: () => clock, notify: event => { events.push(event); },
      record: meta => { rows.push(meta); return { seq: earlierRows + rows.length }; } });
    return { instance, events, rows, advance: (ms: number) => { clock += ms; } };
  }
  const shown = (events: readonly LiveTextPreviewEvent[]) => events.flatMap(event => event.kind === "text" ? [event.text] : []).join("");

  it("flushes again once the flush interval has passed, and only then", () => {
    const f = preview();
    f.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    f.instance.push({ type: "text-delta", index: 0, text: "one " });
    f.advance(100);
    f.instance.push({ type: "text-delta", index: 0, text: "two " });
    expect(shown(f.events)).toBe("one ");
    f.advance(500);
    f.instance.push({ type: "text-delta", index: 0, text: "three" });
    expect(f.events, "one flush shows one piece").toEqual(["one ", "two three"].map(text => expect.objectContaining({ kind: "text", text })));
    expect(f.rows.map(row => (row.blocks as { bytes: number }[])[0]!.bytes)).toEqual([4, 13]);
  });

  it("waits longer in a long session, whose every row is checked again at each reading", () => {
    const signedInAMinute = (earlierRows: number): number => {
      const f = preview(null, earlierRows);
      f.instance.push({ type: "block-start", index: 0, blockKind: "text" });
      for (let ms = 0; ms < 60_000; ms += 20) { f.instance.push({ type: "text-delta", index: 0, text: "word " }); f.advance(20); }
      return f.rows.length;
    };
    expect(signedInAMinute(0)).toBeGreaterThan(110);
    expect(signedInAMinute(2_000)).toBeLessThan(62);
    // The longest chat, 100 answers of ten minutes without a pause, stays below the 16 MiB of row data that Studio reads of one session.
    let rows = 0;
    for (let ms = 0; ms < 100 * 600_000; rows += 1) ms += liveTextPauseMs(rows);
    expect(rows * 650).toBeLessThan(0.8 * 16 * 1024 * 1024);
  });

  it("signs at most one row per flush interval, however fast the text arrives", () => {
    const f = preview();
    f.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    // 40 pieces of 1,000 bytes in two seconds: a fast model.
    for (let piece = 0; piece < 40; piece += 1) { f.instance.push({ type: "text-delta", index: 0, text: "x".repeat(1000) }); f.advance(50); }
    expect(f.rows).toHaveLength(4);
    expect(Buffer.byteLength(shown(f.events))).toBe(31_000);
  });

  it("settles prefix for a partial block and mismatch for text that differs, naming the differing block", () => {
    const f = preview();
    f.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    f.instance.push({ type: "text-delta", index: 0, text: "Hello" });
    f.instance.settled({ outcomeEventId: "o", failed: true, blocks: [{ ordinal: 0, eventId: "b0", status: "partial" }],
      assembly: { blocks: [{ ordinal: 0, block: null, partial: { kind: "text", text: "Hello wor" } }] } } as never);
    expect(f.rows.at(-1)).toMatchObject({ auditType: "LIVE_TEXT_SETTLED", verdict: "prefix", blocks: [{ ordinal: 0, bytes: 5, eventId: "b0" }] });
    const g = preview();
    g.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    g.instance.push({ type: "text-delta", index: 0, text: "Hello" });
    g.instance.settled({ outcomeEventId: "o", failed: false, blocks: [],
      assembly: { blocks: [{ ordinal: 0, block: { kind: "text", text: "Goodbye" }, partial: null }] } } as never);
    expect(g.rows.slice(-2)).toEqual([expect.objectContaining({ verdict: "mismatch", blocks: [expect.objectContaining({ eventId: null })] }),
      expect.objectContaining({ auditType: "LIVE_TEXT_MISMATCH", ordinals: [0] })]);
    g.instance.finish();
    expect(g.events.at(-1)).toMatchObject({ kind: "end", mismatch: true });
    const none = preview();
    none.instance.settled({ outcomeEventId: "o", failed: false, blocks: [], assembly: { blocks: [] } } as never);
    expect(none.rows).toEqual([]);
  });

  it("drops a credential that is part of the redaction word itself, and stops at the display bound", () => {
    const f = preview("red");
    f.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    f.instance.push({ type: "text-delta", index: 0, text: "a red b re" });
    f.instance.push({ type: "text-delta", index: 0, text: "d" });
    f.instance.push({ type: "finish", reason: { kind: "stop" } });
    f.instance.finish();
    expect(shown(f.events)).toBe("a  b ");
    const g = preview();
    g.instance.push({ type: "block-start", index: 0, blockKind: "text" });
    g.instance.push({ type: "text-delta", index: 0, text: "x".repeat(1024 * 1024) });
    g.instance.push({ type: "block-end", index: 0, block: { kind: "text", text: "x" } });
    g.instance.push({ type: "text-delta", index: 0, text: "more" });
    g.instance.push({ type: "finish", reason: { kind: "stop" } });
    g.instance.finish();
    expect(Buffer.byteLength(shown(g.events))).toBe(1024 * 1024);
    expect(g.events.at(-1)).toMatchObject({ kind: "end", truncated: true });
  });
});
