import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OutputCollector } from "../src/exec/outputCollector.js";
import { secretRedactionFilter } from "../src/shield/redaction/toolOutputRedaction.js";
import type { SpillRef } from "../src/session/spill/spillTypes.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { FullCapture } from "../src/tools/builtin/fullCapture.js";
import { CAPTURE_MARGIN_BYTES, MAX_FULL_CAPTURE_BYTES, redactCaptureSections, STDERR_HEADER, STDOUT_HEADER } from "../src/tools/builtin/captureRedaction.js";

/**
 * HL-20 fix round: each stream is its own section, redacted as that stream's visible text is, so a secret split by the
 * other stream's writes is redacted; the ceiling never leaves a secret's prefix.
 */
const AWS = "AKIA" + "SYNTHETICKEY0001";
const GITHUB = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
const STRIPE = "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc";
const LEASE = "lease-abcdef0123456789";
const filter = (text: string) => text.length === 0 ? text : secretRedactionFilter(text, {} as ToolExecution);

let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-capture-redaction-"))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A deterministic generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function sections(object: string): { stdout: string; stderr: string } {
  expect(object.startsWith(STDOUT_HEADER)).toBe(true);
  const at = object.indexOf(STDERR_HEADER, STDOUT_HEADER.length);
  return { stdout: object.slice(STDOUT_HEADER.length, at), stderr: object.slice(at + STDERR_HEADER.length) };
}

/** Feeds two streams through their own collectors (as runProcess does) into one capture, interleaving the chunks. */
async function capture(chunks: readonly { stream: "stdout" | "stderr"; text: string }[], scrub: readonly string[]): Promise<string | null> {
  let stored: Buffer | null = null;
  const sink = new FullCapture({ open: () => { throw new Error("small fixtures stay in memory"); },
    retain: bytes => { stored = Buffer.from(bytes); return { locator: "amc-spill:v2:x", bytes: bytes.length } as unknown as SpillRef; },
    redact: async input => redactCaptureSections(input) });
  const collectors = { stdout: new OutputCollector(64_000, scrub, text => sink.write("stdout", text)),
    stderr: new OutputCollector(64_000, scrub, text => sink.write("stderr", text)) };
  for (const chunk of chunks) collectors[chunk.stream].push(Buffer.from(chunk.text, "utf8"));
  collectors.stdout.end(); collectors.stderr.end();
  const kept = await sink.keep("");
  sink.close();
  return kept.kept ? (stored as Buffer | null)!.toString("utf8") : null;
}

describe("per-stream sections", () => {
  it("redacts the checker's probe: an AWS key in two stdout writes with a stderr line between", async () => {
    const object = (await capture([{ stream: "stdout", text: "AKIA" }, { stream: "stderr", text: "--progress--\n" },
      { stream: "stdout", text: "SYNTHETICKEY0001\n" }, { stream: "stdout", text: "A".repeat(1_000) }], []))!;
    expect(object).not.toContain("SYNTHETICKEY0001");
    expect(sections(object)).toEqual({ stdout: filter(`${AWS}\n${"A".repeat(1_000)}`), stderr: "--progress--\n" });
  });

  it("holds for 600 seeded cases: each section is the filter over its whole stream, and no corpus secret is stored", async () => {
    const random = seeded(20261205);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const corpus = [AWS, GITHUB, STRIPE, LEASE];
    for (let index = 0; index < 600; index++) {
      const streams = { stdout: "", stderr: "" };
      const chunks: { stream: "stdout" | "stderr"; text: string }[] = [];
      for (let part = 0; part < 4; part++) {
        const stream = random() < 0.5 ? "stdout" : "stderr";
        const secret = pick(corpus);
        const text = `${"word ".repeat(Math.floor(random() * 20))}${secret}\n`;
        // Split the text, secret included, at random points; the other stream may write between any two pieces.
        const cuts = [0, ...Array.from({ length: 3 }, () => Math.floor(random() * text.length)).sort((a, b) => a - b), text.length];
        for (let at = 0; at < cuts.length - 1; at++) {
          if (cuts[at] === cuts[at + 1]) continue;
          chunks.push({ stream, text: text.slice(cuts[at], cuts[at + 1]) });
          if (random() < 0.5) {
            const other = stream === "stdout" ? "stderr" : "stdout";
            const noise = `noise-${index}-${at}\n`;
            chunks.push({ stream: other, text: noise });
            streams[other] += noise;
          }
        }
        streams[stream] += text;
      }
      const object = (await capture(chunks, [LEASE]))!;
      const scrub = (text: string) => text.split(LEASE).join("[amc:redacted]");
      expect(sections(object), `case ${index}`).toEqual({ stdout: filter(scrub(streams.stdout)), stderr: filter(scrub(streams.stderr)) });
      for (const secret of corpus) expect(object.includes(secret), `case ${index}: ${secret.slice(0, 4)}`).toBe(false);
    }
  }, 120_000);

  it("keeps nothing when the model-visible filter replaces the whole visible text with one placeholder", () => {
    // 200,000 copies of U+FDFA fold past the filter's limit, so the filter replaces the text whole.
    expect(redactCaptureSections({ stdout: Buffer.from("x\n"), stderr: Buffer.alloc(0), stdoutComplete: true, stderrComplete: true,
      visible: "ﷺ".repeat(200_000) })).toEqual({ kept: false, reason: "the secret filter withheld it" });
  });
});

describe("the ceiling", () => {
  const room = MAX_FULL_CAPTURE_BYTES - Buffer.byteLength(STDOUT_HEADER) - Buffer.byteLength(STDERR_HEADER);

  it("never leaves a token straddling the ceiling, in full or as any prefix of 8 characters or more", () => {
    for (const ownLine of [true, false]) for (let offset = 0; offset <= GITHUB.length; offset++) {
      // On its own line (cut at the line break) or inside a long run with no line break (cut at the ceiling minus 4 KiB).
      const before = ownLine ? `${"A".repeat(room - offset - 1)}\n` : `${"A".repeat(room - offset - 1)} `;
      const raw = Buffer.from(`${before}${GITHUB}\n${"B".repeat(CAPTURE_MARGIN_BYTES * 2)}`);
      const stored = redactCaptureSections({ stdout: raw.subarray(0, MAX_FULL_CAPTURE_BYTES + CAPTURE_MARGIN_BYTES), stderr: Buffer.alloc(0),
        stdoutComplete: false, stderrComplete: true, visible: "" });
      expect(stored.kept).toBe(true);
      const object = (stored as { object: string }).object;
      expect(Buffer.byteLength(object)).toBeLessThanOrEqual(MAX_FULL_CAPTURE_BYTES);
      for (let length = 8; length <= GITHUB.length; length++) expect(object.includes(GITHUB.slice(0, length)), `offset ${offset}, prefix ${length}`).toBe(false);
    }
  }, 120_000);

  it("cuts at the last line break before the ceiling when one lies within 64 KiB", () => {
    const raw = Buffer.from(`${"line\n".repeat(Math.floor(room / 5))}${"tail".repeat(5_000)}`);
    const stored = redactCaptureSections({ stdout: raw, stderr: Buffer.alloc(0), stdoutComplete: true, stderrComplete: true, visible: "" });
    const out = sections((stored as { object: string }).object).stdout;
    expect(out.endsWith("line\n")).toBe(true);
    expect((stored as { cut: boolean }).cut).toBe(true);
  });

  it("cuts a redaction that grew past the ceiling, though the raw stream fit", () => {
    // Each 20-character key becomes a 22-character placeholder.
    const keys = `${AWS}\n`.repeat(Math.floor(room / 21));
    const stored = redactCaptureSections({ stdout: Buffer.from(keys), stderr: Buffer.alloc(0), stdoutComplete: true, stderrComplete: true, visible: "" });
    expect(Buffer.byteLength((stored as { object: string }).object)).toBeLessThanOrEqual(MAX_FULL_CAPTURE_BYTES);
    expect((stored as { cut: boolean }).cut).toBe(true);
  });
});
