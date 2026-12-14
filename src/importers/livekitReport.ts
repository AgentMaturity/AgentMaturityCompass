/** Read only a LiveKit Agents SessionReport.to_dict() export. Never load a recording or a plugin. */
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import jcs from "canonicalize";
import { z } from "zod";
import { normalizeAgentId } from "../fleet/paths.js";
import { readBoundedBytes } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

const maxBytes = 4 * 1024 * 1024;
const maxTurns = 256;
const text = z.string().min(1).max(65_536).refine(value => !!value.trim() && Buffer.from(value).toString() === value);
const message = z.object({ role: z.enum(["user", "assistant"]), content: z.array(text).min(1).max(64),
  interrupted: z.boolean().optional() });
const transcript = z.object({ is_final: z.boolean(), transcript: z.string().max(65_536) });
const model = z.object({ type: z.enum(["stt_usage", "tts_usage", "llm_usage"]), provider: text, model: text });
const event = z.looseObject({ type: z.string().min(1).max(128) });
const report = z.object({
  job_id: text, room_id: z.string(), sdk_version: z.string().regex(/^1\.\d{1,3}\.\d{1,3}$/),
  events: z.array(event).max(10_000), chat_history: z.object({ items: z.array(event).max(1024) }),
  usage: z.array(event).max(128).nullish()
});

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const voiceOrigin = z.strictObject({
  index: z.number().int().min(0).max(1023), role: z.enum(["user", "assistant"]),
  interrupted: z.boolean().nullable(), origin: z.literal("vendor-transcript"),
  recognizer: z.enum(["text-match", "no-exact-match", "not-input"])
});
export const voiceMethod = "amc.voice-livekit/v1";
export const voiceType = "application/vnd.amc.voice-livekit.v1+json";
export const voiceRow = "VOICE_LIVEKIT_V1";
export const voiceSummary = z.strictObject({
  method: z.literal(voiceMethod), agentId: z.string().regex(/^[a-z0-9_-]{1,128}$/), sourceDigest: hash,
  channel: z.literal("voice"), retention: z.literal("hash-only"), tier: z.literal("SELF_REPORTED"),
  deliverySignatureVerified: z.literal(false), score: z.null(),
  sdkVersion: z.string().regex(/^1\.\d{1,3}\.\d{1,3}$/), finalTranscripts: z.number().int().min(1).max(10_000),
  turns: z.number().int().positive().max(maxTurns), origins: z.array(voiceOrigin).min(1).max(maxTurns),
  modelIds: z.array(z.strictObject({ kind: z.enum(["stt","tts","llm"]), modelSha256: hash, providerSha256: hash })).max(128)
});
export type VoiceSummary = z.infer<typeof voiceSummary>;

export function summaryId(summary: VoiceSummary): string { return sha256Hex(jcs(summary)!); }

/** Inspect the whole document before generic retention, including JSONL batches and YAML aliases. */
export function containsLiveKitReport(document: unknown): boolean {
  const pending = [document];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    if ("job_id" in item && "room_id" in item && ("chat_history" in item || "audio_recording_path" in item)) return true;
    for (const child of Object.values(item)) if (child && typeof child === "object") pending.push(child);
  }
  return false;
}

function summarize(raw: Buffer, agentId: string): VoiceSummary {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  assertNoDuplicateJsonKeys(source);
  const value = report.parse(JSON.parse(source));
  const finals = value.events.filter(item => item.type === "user_input_transcribed").map(item => transcript.parse(item))
    .filter(item => item.is_final).map(item => text.parse(item.transcript));
  const occurrences = new Map<string,number>();
  for (const final of finals) occurrences.set(final, (occurrences.get(final) ?? 0) + 1);
  const origins = value.chat_history.items.flatMap((item, index) => {
    if (item.type !== "message" || (item.role !== "user" && item.role !== "assistant")) return [];
    const turn = message.parse(item);
    const content = turn.content.join("\n");
    const remaining = turn.role === "user" ? (occurrences.get(content) ?? 0) : 0;
    if (remaining) occurrences.set(content, remaining - 1);
    return [{ index, role: turn.role, origin: "vendor-transcript", interrupted: turn.interrupted ?? null,
      recognizer: turn.role !== "user" ? "not-input" : remaining ? "text-match" : "no-exact-match" }];
  });
  // Usage is session-level. It cannot identify which model spoke an individual sentence.
  const modelIds = (value.usage ?? []).flatMap(item => {
    if (!["stt_usage", "tts_usage", "llm_usage"].includes(item.type)) return [];
    const entry = model.parse(item);
    return [{ kind: entry.type.slice(0,3), modelSha256: sha256Hex(entry.model), providerSha256: sha256Hex(entry.provider) }];
  });
  if (!origins.some(item => item.role === "user")) throw new Error("Missing user message.");
  return voiceSummary.parse({ method: voiceMethod, channel: "voice", agentId, sourceDigest: sha256Hex(raw),
    sdkVersion: value.sdk_version, deliverySignatureVerified: false, score: null, tier: "SELF_REPORTED",
    retention: "hash-only", modelIds, origins, turns: origins.length, finalTranscripts: finals.length });
}

/** The original, event text, paths, participant identifiers and raw metadata never leave this reader. */
export function readLiveKit(path: string, agentId: string) {
  if (agentId.length > 128 || normalizeAgentId(agentId) !== agentId) throw new Error("Choose an agent ID.");
  let raw: Buffer;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const bytes = fstatSync(fd).isFile() ? readBoundedBytes(fd, maxBytes) : null;
      if (!bytes) throw new Error();
      raw = bytes;
    } finally { closeSync(fd); }
  } catch { throw new Error("Choose a regular LiveKit JSON file up to 4 MiB."); }
  try { return summarize(raw, agentId); }
  catch {
    throw new Error("Use a LiveKit Agents 1.x session report with message history, final speech transcripts and up to 256 text turns.");
  } finally { raw.fill(0); }
}
