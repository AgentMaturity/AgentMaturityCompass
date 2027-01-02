import { helperFailures as failures } from "../llm/aiFailures.js";
import { lstatSync, mkdirSync, opendirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getPublicKeyHistory, getSigningKey, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { acquireControlFileLock, ControlFileLockError } from "../lifecycle/controlFileLock.js";
import { limits, ProgramError } from "../acp/client/helpers.js";
import { mcpExecutablePinSchema } from "../mcp/mcpExecutablePin.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { readEventPayload } from "../session/eventPayload.js";
import { startNativeSessionService } from "../session/nativeSessionService.js";
import { resumeSession, SessionResumeRefused } from "../session/sessionResume.js";
import type { SessionService } from "../session/sessionService.js";
import type { HelperLine } from "../llm/request/helperTextEncoder.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import { taskBodyHash } from "./nativeTaskDescriptors.js";
import type { Person } from "./programAdmission.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const revision = z.number().int().min(1).max(limits.messages);
const descriptor = z
  .strictObject({
    v: z.literal(1),
    taskId: digest,
    principalId: z.string().min(1).max(256),
    agentId: z.string().min(1).max(128),
    helperId: z.literal("codex"),
    pin: mcpExecutablePinSchema.options[0]!,
    version: z.string().min(1).max(80),
    sessionId: z.string().uuid(),
    revision,
    state: z.enum(["running", "stopped", "ready", "closed"]),
    updatedAt: z.number().int().nonnegative(),
    submissions: z
      .array(z.strictObject({ clientRequestId: z.string().uuid(), bodyHash: digest, revision }))
      .min(1)
      .max(limits.messages),
  })
  .refine(
    (d) =>
      d.pin.kind === "files" &&
      !d.pin.script &&
      d.taskId === programId(d.principalId, d.submissions[0]!.clientRequestId) &&
      d.submissions.length === d.revision &&
      d.submissions.every((s, i) => s.revision === i + 1) &&
      new Set(d.submissions.map((s) => s.clientRequestId)).size === d.revision
  );
const envelope = z.strictObject({ descriptor, signature: z.string().max(1024) });
export type ProgramChat = z.infer<typeof descriptor>;
export function programId(principal: string, id: string): string {
  return taskBodyHash(["amc/program-chat/v1", principal, id]);
}
export function missing(): never {
  throw new ProgramError(404, "CHAT_NOT_FOUND", "AMC could not find this chat. Open the chat list again.");
}
export function unavailable(): never {
  throw new ProgramError(409, "HISTORY_UNAVAILABLE", "AMC could not check the record. Start a new chat.");
}
export function busy(): never {
  throw new ProgramError(409, "CHAT_BUSY", "A question is still open. Wait for its answer or stop it.");
}
export function changed(): never {
  throw new ProgramError(409, "CHAT_CHANGED", "The chat changed. Open it again.");
}

function directory(p: Person): string {
  const root = join(p.workspace, ".amc", "program-chats");
  const info = lstatSync(root, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) unavailable();
  return root;
}
export function claim(p: Person, id: string): () => void {
  const root = directory(p);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    return acquireControlFileLock({ root, name: "chat-" + digest.parse(id), queueInRoot: true, timeoutMs: 0 });
  } catch (error) {
    if (error instanceof ControlFileLockError) busy();
    return unavailable();
  }
}
export function read(p: Person, id: string): ProgramChat | null {
  try {
    const file = join(directory(p), digest.parse(id) + ".json");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) unavailable();
    const { descriptor: d, signature } = envelope.parse(JSON.parse(readFileSync(file, "utf8")));
    if (id !== d.taskId || !verifyHexDigestAny(taskBodyHash(d), signature, getPublicKeyHistory(p.workspace, "auditor"))) unavailable();
    return d.principalId === p.principalId && d.agentId === p.agentId ? d : null;
  } catch {
    return unavailable();
  }
}
export function* chats(p: Person): Generator<ProgramChat> {
  const root = directory(p);
  if (!lstatSync(root, { throwIfNoEntry: false })) return;
  const dir = opendirSync(root);
  try {
    for (let file = dir.readSync(); file; file = dir.readSync())
      if (/^[a-f0-9]{64}\.json$/.test(file.name)) {
        const d = read(p, file.name.slice(0, -5));
        if (d) yield d;
      }
  } finally {
    dir.closeSync();
  }
}
export function assertSame(p: Person, d: ProgramChat | null, id: string): void {
  // A different agent's chat is invisible to read(), but still occupies this submission ID.
  if (!d) {
    if (lstatSync(join(directory(p), digest.parse(id) + ".json"), { throwIfNoEntry: false })) changed();
  } else if (taskBodyHash(read(p, id)) !== taskBodyHash(d)) changed();
}
export function save(p: Person, before: ProgramChat | null, next: ProgramChat): ProgramChat {
  const d = descriptor.parse({ ...next, updatedAt: Date.now() });
  const signature = signHexDigest(taskBodyHash(d), getSigningKey(p.workspace, "artifact-seal"));
  const body = JSON.stringify({ descriptor: d, signature });
  if (Buffer.byteLength(body) > 32768) unavailable();
  assertSame(p, before, d.taskId);
  writeFileAtomic(join(directory(p), d.taskId + ".json"), body, 0o600);
  return d;
}

export function display(text: string): string {
  const plain = stripVTControlCharacters(text).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|(?![\u200c\u200d])\p{Cf}/gu, "");
  // The two joiners belong to Hindi, Persian and emoji. They go only when a key hides behind them.
  const bare = plain.replace(/[\u200c\u200d]/gu, ""), safe = redactSdkText(bare);
  return safe === bare ? redactSdkText(plain) : safe;
}
interface Event {
  cursor: number;
  turn: number;
  kind: "question" | "answer" | "refusal" | "failure";
  text: string;
  recordId: string;
}
interface History {
  lines: HelperLine[];
  events: Event[];
  reviewDigest: string;
  initialDigest: string;
  head: string;
  systemId: string;
  turns: number;
  sealed: boolean;
}
function identity(d: ProgramChat) {
  return {
    sessionId: d.sessionId,
    agentId: d.agentId,
    harnessVersion: "amc-program-chat-v1",
    compositionDigest: taskBodyHash([d.taskId, d.principalId, d.agentId, d.helperId, d.pin, d.version]),
  };
}
export function history(p: Person, d: ProgramChat): History {
  try {
    const { events: rows } = authenticatedHistory(p.workspace, d.sessionId, d.agentId);
    const open = JSON.parse(rows[0]!.meta_json);
    if (open.compositionDigest !== identity(d).compositionDigest || open.harnessVersion !== identity(d).harnessVersion) unavailable();
    const events: Event[] = [],
      lines: HelperLine[] = [];
    let stops = 0;
    let turn = 0,
      systemId = "",
      reviewDigest = digest.parse(open.policyDigest);
    let pending: { text: string; id: string } | undefined;
    for (const row of rows) {
      const meta = JSON.parse(row.meta_json);
      if (row.event_type === "system/prompt") systemId = row.id;
      if (row.event_type === "turn/start" && ++turn !== meta.turn) unavailable();
      if (row.event_type === "user/message" || row.event_type === "assistant/block") {
        const data = readEventPayload(p.workspace, row, { maxBytes: limits.answer });
        if (data.status !== "ok" || sha256Hex(data.bytes) !== row.payload_sha256) unavailable();
        const text = data.bytes.toString("utf8");
        if (row.event_type === "assistant/block") {
          pending = { text: (pending?.text ?? "") + text, id: row.id };
          continue;
        }
        lines.push({ role: "user", text });
        events.push({ cursor: events.length + 1, turn, kind: "question", text: display(text), recordId: row.id });
      }
      if (row.event_type !== "audit") continue;
      if (meta.auditType === "PROGRAM_REVIEWED") reviewDigest = digest.parse(meta.reviewDigest);
      if (meta.auditType === "PROGRAM_PERMISSION_DENIED")
        events.push({
          cursor: events.length + 1,
          turn,
          kind: "refusal",
          text: "Codex reported an action. AMC rejected the reply. A helper in a chat gets no folder yet.",
          recordId: row.id,
        });
      if (meta.auditType !== "PROGRAM_STOPPED") continue;
      if (++stops !== turn || meta.turn !== turn) unavailable();
      if (meta.reason === "complete") {
        if (!pending || sha256Hex(pending.text) !== meta.answerSha256) unavailable();
        lines.push({ role: "assistant", text: pending.text });
        events.push({ cursor: events.length + 1, turn, kind: "answer", text: display(pending.text), recordId: pending.id });
      } else {
        const text = failures[meta.reason as keyof typeof failures] ?? failures.RECORD_FAILED;
        events.push({ cursor: events.length + 1, turn, kind: "failure", text, recordId: row.id });
      }
      pending = undefined;
    }
    const sealed = rows.at(-1)!.event_type === "session/close";
    if (
      (d.state !== "running" && stops !== turn) ||
      !systemId ||
      turn !== d.revision ||
      sealed !== (d.state === "closed") ||
      events.filter((e) => e.kind === "question").length !== turn ||
      (pending && d.state !== "running")
    )
      unavailable();
    return { lines, events, reviewDigest, initialDigest: open.policyDigest, head: rows.at(-1)!.id, systemId, turns: turn, sealed };
  } catch {
    return unavailable();
  }
}
export function writer(p: Person, d: ProgramChat, reviewDigest: string, existing?: History): SessionService {
  const params = { ...identity(d), policyDigest: existing?.initialDigest ?? reviewDigest };
  if (!existing) return startNativeSessionService(p.workspace, params);
  try {
    const resumed = resumeSession({
      ...params,
      workspace: p.workspace,
      claimant: {
        pid: process.pid,
        hostId: hostname(),
        bootId: randomUUID(),
        startedAt: Math.round(Date.now() - process.uptime() * 1000),
      },
    });
    if (!resumed.report.recovery && resumed.report.observedHeadEventId !== existing.head) {
      resumed.service.releaseWithoutClosing();
      changed();
    }
    return resumed.service;
  } catch (error) {
    if (error instanceof SessionResumeRefused && (error.code === "LIVE_WRITER" || error.code === "UNRECOVERED"))
      throw new ProgramError(409, "HISTORY_UNAVAILABLE", "AMC could not reopen the record yet. Wait a minute and try again.");
    return unavailable();
  }
}
