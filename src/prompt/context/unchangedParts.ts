/**
 * A long part of the runtime context stands in a chat once, not at every step. Each snapshot is a message that stays in
 * the chat, so an AGENTS.md of 5 KB would fill it with 5 KB for each step of a long task.
 *
 * One line takes the place of a part that did not change. "Did not change" is read from the rows of the chat: the newest
 * snapshot that the AI still gets holds the part word for word, or names it as unchanged and an older one holds it. In
 * every other case the whole text goes out: a changed file, one that went and came back, a chat that was shortened, a
 * copy of a chat, a helper with rows of its own, a text that was redacted before it was kept, a row that cannot be read.
 *
 * What a person told about themselves has rules of its own (./aboutYouContext.ts) and is never touched here.
 */
import type { NativeContextSession } from "../../agent/loopTypes.js";
import { credentialOptionalOrigin } from "../../llm/providers/openaiCompatibleRoutes.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { parseRequestHeaderMeta } from "../../session/requestHeaderMeta.js";
import { foldSurfaceEntries } from "../../session/surfaceProjection.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { cleanLabel } from "../../utils/untrustedFence.js";
import { isContextSnapshot } from "../assembly/interpolate.js";
import type { AssembledContext } from "../assembly/promptTypes.js";
import { ABOUT_YOU_CONTEXT } from "./aboutYouContext.js";
import { WORKSPACE_INSTRUCTIONS_CONTEXT } from "./contextTypes.js";

/** A shorter part costs no more than the line that would stand for it. */
const WORTH_IT = 400;

/** The AI that this step asks. */
export interface AskedAi { readonly providerId: string; readonly model: string }

/**
 * The rules of a folder also name the step that last touched the folder, and that is another one after nearly every tool.
 * Such a note is no new rule. A changed file always shows, because its own sha256 stands in the same line.
 */
const withoutStep = (text: string): string => text.replace(/; touch event "[^"\n]{1,200}"/g, "");
const sameText = ({ name, text }: AssembledContext): string => name === WORKSPACE_INSTRUCTIONS_CONTEXT ? withoutStep(text) : text;

/** The line that stands for a part. It carries a mark of the exact text, so two versions of a part cannot be mixed up. */
function unchangedLine(part: AssembledContext): string {
  const { name, text } = part;
  // Another part is known to the AI by its first words. They can come from a file, so they are cleaned like a path.
  const what = name === WORKSPACE_INSTRUCTIONS_CONTEXT ? "Workspace instructions" : `The part that begins "${cleanLabel(text.slice(0, 80))}"`;
  return `${what}: unchanged, mark ${sha256Hex(sameText(part)).slice(0, 16)}. The whole text stands in an earlier snapshot of this chat and still holds.`;
}

/**
 * Whether the AI of this chat may lose the beginning of a long chat in silence. An AI on this computer cuts what is
 * longer than its window, and AMC does not hear of it, so it gets every part at every step.
 * ponytail: read from the last recorded request. When a stand-in on this computer takes over in the middle of a step,
 * that one request still has the short line; the next step has the whole text.
 */
function mayForget(rows: readonly EvidenceEvent[], route: AskedAi | undefined): boolean {
  const last = rows.filter(row => row.event_type === "request/header").at(-1), header = last === undefined ? null : parseRequestHeaderMeta(last.meta_json);
  // Nothing asked yet, or another AI than the last time: what stands in the chat was never measured against this one.
  if (header === null || (route !== undefined && (route.providerId !== header.providerId || route.model !== header.model))) return true;
  return ["ollama", "ondevice"].includes(header.providerId) || credentialOptionalOrigin(header.physicalRoute?.baseUrl ?? "");
}

/** The snapshots that the AI still gets, newest first, as they were kept. */
function* snapshotsOf(session: NativeContextSession, rows: readonly EvidenceEvent[]): Generator<string> {
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const { role, sourceEventId } of [...foldSurfaceEntries(rows.filter(row => row.session_id === session.sessionId))].reverse()) {
    const row = byId.get(sourceEventId);
    if (role !== "user" || row?.event_type !== "user/message") continue;
    const payload = readEventPayload(session.workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) continue;
    const text = payload.bytes.toString("utf8");
    if (isContextSnapshot(text)) yield text;
  }
}

/** The parts as they go out at this step. */
export function withoutRepeats(session: NativeContextSession, parts: readonly AssembledContext[], route?: AskedAi): readonly AssembledContext[] {
  const long = parts.filter(part => part.name !== ABOUT_YOU_CONTEXT && part.text.length > WORTH_IT);
  if (long.length === 0) return parts;
  const rows = session.readEvents();
  if (mayForget(rows, route)) return parts;
  const open = new Map(long.map(part => [part.name, { part, line: unchangedLine(part) }])), unchanged = new Map<string, string>();
  for (const snapshot of snapshotsOf(session, rows)) {
    for (const [name, { part, line }] of open) {
      if ((part.name === WORKSPACE_INSTRUCTIONS_CONTEXT ? withoutStep(snapshot) : snapshot).includes(sameText(part))) unchanged.set(name, line);
      else if (snapshot.includes(line)) continue;
      open.delete(name);
    }
    if (open.size === 0) break;
  }
  return parts.map(part => ({ ...part, text: unchanged.get(part.name) ?? part.text }));
}
