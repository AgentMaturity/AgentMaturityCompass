import { rmSync } from "node:fs";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { liveTextPreviewPrinter } from "../src/cli-agent-options.js";
import { createRunEventSink } from "../src/cli/agentLoopOutputOptions.js";
import type { LiveTextPreviewEvent } from "../src/llm/adapter/liveTextPreview.js";
import type { StreamChunk } from "../src/llm/streamChunk.js";
import { LIVE_TEXT_MISMATCH_WORDS, liveTextCommitProblems, liveTextCommittedMeta, liveTextSettledMeta } from "../src/session/liveTextCommitRule.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { EvidenceEvent } from "../src/types.js";
import { loopHarness, textStep, type LoopHarness } from "./helpers/agentLoopHarness.js";

/**
 * HP-27 live text: a reply whose recorded block does not start with the text shown live writes one LIVE_TEXT_MISMATCH
 * row, and the person is told on every surface (`--stream` stderr, stream-json `text_end`, `amc session show`). A complete
 * or prefix settlement writes no mismatch row and says nothing. The mismatch is real here: the adapter's closing block
 * carries other text than its deltas, which the stream protocol does not cross-check.
 */
const open: LoopHarness[] = [];
afterEach(() => {
  for (const harness of open.splice(0)) { harness.finish(); rmSync(harness.dir, { recursive: true, force: true }); }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined;
});

const reply = (shown: string, recorded: string): StreamChunk[] => [
  { type: "block-start", index: 0, blockKind: "text" },
  { type: "text-delta", index: 0, text: shown },
  { type: "block-end", index: 0, block: { kind: "text", text: recorded } },
  { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
  { type: "finish", reason: { kind: "stop" } }
];

async function run(script: StreamChunk[]) {
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", `${process.env.TMPDIR ?? "/tmp"}/amc-live-text-checkpoints`);
  const live: LiveTextPreviewEvent[] = [];
  const harness = loopHarness({ scripts: [script], onLiveText: event => live.push(event) });
  open.push(harness);
  harness.driver.followup("Say hello.");
  await harness.driver.whenIdle();
  const audits = (type: string) => harness.events().filter(row => row.event_type === "audit")
    .map(row => JSON.parse(row.meta_json) as Record<string, unknown>).filter(meta => meta.auditType === type);
  return { harness, live, audits };
}

function stderrOf(events: readonly LiveTextPreviewEvent[]): string {
  const lines: string[] = [];
  const write = vi.spyOn(process.stderr, "write").mockImplementation((text: unknown) => { lines.push(String(text)); return true; });
  const print = liveTextPreviewPrinter();
  try { for (const event of events) print(event); } finally { write.mockRestore(); }
  return lines.join("");
}

function textEnd(workspace: string, events: readonly LiveTextPreviewEvent[]): Record<string, unknown> {
  const logged: string[] = [];
  const sink = createRunEventSink({ log: line => logged.push(line), error: () => undefined, fail: () => undefined }, workspace);
  for (const event of events) sink.liveText(event);
  const ends = logged.map(line => JSON.parse(line) as Record<string, unknown>).filter(event => event.type === "text_end");
  expect(ends).toHaveLength(1);
  return ends[0]!;
}

async function sessionShow(harness: LoopHarness, json: boolean): Promise<string[]> {
  const program = new Command().exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  registerSessionCommands(program);
  const out: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((text: unknown) => { out.push(String(text)); });
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(harness.dir);
  try { await program.parseAsync(["node", "amc", "session", "show", harness.sessionId, ...(json ? ["--json"] : [])]); }
  finally { log.mockRestore(); error.mockRestore(); cwd.mockRestore(); }
  return out;
}

const headerOf = (events: readonly EvidenceEvent[]): string => events.find(row => row.event_type === "request/header")!.id;

describe("live text that differs from the signed record", () => {
  it("writes one LIVE_TEXT_MISMATCH row naming the request and the differing block", async () => {
    const { harness, live, audits } = await run(reply("Hello there", "Goodbye now"));
    const header = headerOf(harness.events());
    expect(audits("LIVE_TEXT_SETTLED")).toEqual([expect.objectContaining({ verdict: "mismatch", headerEventId: header })]);
    expect(audits("LIVE_TEXT_MISMATCH")).toEqual([expect.objectContaining({ auditType: "LIVE_TEXT_MISMATCH", version: 1, headerEventId: header, ordinals: [0] })]);
    expect(live.at(-1)).toMatchObject({ kind: "end", mismatch: true, truncated: false, headerEventId: header });
    expect(liveTextCommitProblems(harness.events())).toEqual([]);
  });

  it("tells the person on --stream, in stream-json text_end and in session show", async () => {
    const { harness, live } = await run(reply("Hello there", "Goodbye now"));
    expect(stderrOf(live)).toContain(`${LIVE_TEXT_MISMATCH_WORDS} See: amc session show ${harness.sessionId}\n`);
    expect(textEnd(harness.dir, live)).toMatchObject({ type: "text_end", mismatch: true, notice: LIVE_TEXT_MISMATCH_WORDS, truncated: false });
    const header = headerOf(harness.events());
    const text = await sessionShow(harness, false);
    expect(text.join("\n")).toContain(`Live text of request ${header}: ${LIVE_TEXT_MISMATCH_WORDS}`);
    const json = JSON.parse((await sessionShow(harness, true))[0]!) as { liveTextMismatches?: string[] };
    expect(json.liveTextMismatches).toEqual([`Live text of request ${header}: ${LIVE_TEXT_MISMATCH_WORDS}`]);
  });
});

describe("live text that matches the signed record", () => {
  for (const [verdict, script] of [["complete", textStep("Hello there")], ["prefix", reply("Hello", "Hello there")]] as const) {
    it(`a ${verdict} settlement writes no mismatch row and no notice on any surface`, async () => {
      const { harness, live, audits } = await run(script);
      expect(audits("LIVE_TEXT_SETTLED")).toEqual([expect.objectContaining({ verdict })]);
      expect(audits("LIVE_TEXT_MISMATCH")).toEqual([]);
      expect(liveTextCommitProblems(harness.events())).toEqual([]);
      expect(live.at(-1)).toEqual({ kind: "end", truncated: false, sessionId: harness.sessionId, headerEventId: headerOf(harness.events()), trust: "provisional" });
      expect(stderrOf(live)).not.toContain(LIVE_TEXT_MISMATCH_WORDS);
      const end = textEnd(harness.dir, live);
      expect(end).not.toHaveProperty("mismatch");
      expect(end).not.toHaveProperty("notice");
      expect((await sessionShow(harness, false)).join("\n")).not.toContain(LIVE_TEXT_MISMATCH_WORDS);
      expect(JSON.parse((await sessionShow(harness, true))[0]!)).not.toHaveProperty("liveTextMismatches");
    });
  }
});

describe("the live text commitment rule, checked from the record alone", () => {
  const sha = sha256Hex("Hello");
  const row = (id: string, event_type: string, meta: Record<string, unknown>, extra: Partial<EvidenceEvent> = {}): EvidenceEvent =>
    ({ id, event_type, session_id: "s", meta_json: JSON.stringify(meta), payload_sha256: sha, ...extra }) as EvidenceEvent;
  const header = row("h", "request/header", {});
  const block = row("b", "assistant/block", {});
  const response = row("o", "request/response", { headerEventId: "h" });
  const failure = row("f", "request/failure", { headerEventId: "h" });
  const commit = (id: string, bytes = 5, digest = sha) => row(id, "audit", liveTextCommittedMeta("h", [{ ordinal: 0, bytes, sha256: digest }]));
  const settle = (id: string, verdict: string, outcomeEventId = "o", blocks = [{ ordinal: 0, bytes: 5, sha256: sha, eventId: "b" }]) =>
    row(id, "audit", liveTextSettledMeta({ headerEventId: "h", outcomeEventId, verdict: verdict as "complete", blocks }));

  it("accepts a complete settlement whose block row hashes to the commitment, and prefix and mismatch ones", () => {
    expect(liveTextCommitProblems([header, commit("c1"), block, response, settle("z", "complete")])).toEqual([]);
    expect(liveTextCommitProblems([header, commit("c1"), failure, settle("z", "prefix", "f")])).toEqual([]);
    expect(liveTextCommitProblems([header, commit("c1"), response, settle("z", "mismatch")])).toEqual([]);
    expect(liveTextCommitProblems([row("x", "audit", { auditType: "OTHER" })])).toEqual([]);
  });

  it("names every broken commitment in words", () => {
    expect(liveTextCommitProblems([row("c1", "audit", liveTextCommittedMeta("missing", [{ ordinal: 0, bytes: 5, sha256: sha }]))]))
      .toEqual(["live text row c1 is malformed or names no earlier request of its session"]);
    expect(liveTextCommitProblems([header, row("c1", "audit", liveTextCommittedMeta("h", [{ ordinal: 0, bytes: -1, sha256: "x" }]))]))
      .toEqual(["live text row c1 is malformed or names no earlier request of its session"]);
    expect(liveTextCommitProblems([header, commit("c1", 5), commit("c2", 3)])).toEqual(["live text row c2 shrinks or changes block 0 of request h"]);
    expect(liveTextCommitProblems([header, commit("c1", 5), commit("c2", 5, "0".repeat(64))])).toEqual(["live text row c2 shrinks or changes block 0 of request h"]);
    expect(liveTextCommitProblems([header, commit("c1"), block, response, settle("z", "complete"), commit("c3")]))
      .toEqual(["live text row c3 comes after request h settled its live text"]);
    expect(liveTextCommitProblems([header, commit("c1"), settle("z", "complete", "nowhere")])).toEqual(["live text settlement z does not name its request's outcome"]);
    expect(liveTextCommitProblems([header, commit("c1"), response, settle("z", "complete", "o", [{ ordinal: 0, bytes: 4, sha256: sha, eventId: "b" }])]))
      .toEqual(["live text settlement z does not repeat the last commitment of each block"]);
    expect(liveTextCommitProblems([header, commit("c1"), response, settle("z", "done")])).toEqual(["live text settlement z has an unknown verdict"]);
    expect(liveTextCommitProblems([header, commit("c1"), failure, settle("z", "complete", "f")])).toEqual(["live text settlement z says complete for a failed request"]);
    expect(liveTextCommitProblems([header, commit("c1"), row("b", "assistant/block", {}, { payload_sha256: "0".repeat(64) }), response, settle("z", "complete")]))
      .toEqual(["live text settlement z says complete, but a recorded block differs from the text shown"]);
  });
});
