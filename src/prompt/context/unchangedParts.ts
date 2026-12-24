/**
 * A long part of the runtime context stands in a chat once, not at every step. Each snapshot is a message that stays in
 * the chat, so an AGENTS.md of 5 KB would fill it with 5 KB for each step of a long task.
 *
 * One line takes the place of a part that did not change. "Did not change" is read from the rows of the chat: the newest
 * snapshot that the AI still gets holds the part word for word, or names it as unchanged and an older one holds it. In
 * every other case the whole text goes out: a changed file, one that went and came back, a chat that was shortened, a
 * copy of a chat, a helper with rows of its own, a text that was redacted before it was kept, a row that cannot be read.
 *
 * The lines about a person go out with each message as they are. Their text for every AI is named by its random number, never
 * by a mark of the words (./aboutYouContext.ts).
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
import { ABOUT_YOU_CONTEXT, textsIn } from "./aboutYouContext.js";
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

/** The line that stands for a part. It carries a mark of the exact text, so two versions of a part cannot be mixed up. */
export function unchangedLine({ name, text }: AssembledContext): string {
  // Another part is known to the AI by its first words. They can come from a file, so they are cleaned like a path.
  const what = name === WORKSPACE_INSTRUCTIONS_CONTEXT ? "Workspace instructions" : `The part that begins "${cleanLabel(text.slice(0, 80))}"`;
  return `${what}: unchanged, mark ${sha256Hex(name === WORKSPACE_INSTRUCTIONS_CONTEXT ? withoutStep(text) : text).slice(0, 16)}. The whole text stands in an earlier snapshot of this chat and still holds.`;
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

/** Whether a piece between two blank lines is such a line, of any version. */
export const isUnchangedLine = (piece: string): boolean => /^(?:Workspace instructions|The part that begins "[^\n]*"): unchanged, mark [a-f0-9]{16}\. /.test(piece);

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

/** What can stand in the chat once: the text, the line that takes its place, and how two versions are compared. */
interface Repeated { readonly text: string; readonly line: string; readonly same: (text: string) => string }
const repeatedIn = (part: AssembledContext): readonly Repeated[] => (part.name === ABOUT_YOU_CONTEXT ? textsIn(part.text).map(one => ({ ...one, same: String }))
  : [{ text: part.text, line: unchangedLine(part), same: part.name === WORKSPACE_INSTRUCTIONS_CONTEXT ? withoutStep : String }]).filter(({ text }) => text.length > WORTH_IT);

/** The parts as they go out at this step. */
export function withoutRepeats(session: NativeContextSession, parts: readonly AssembledContext[], route?: AskedAi): readonly AssembledContext[] {
  const open = new Set(parts.flatMap(repeatedIn)), unchanged: Repeated[] = [];
  if (open.size === 0) return parts;
  const rows = session.readEvents();
  if (mayForget(rows, route)) return parts;
  for (const snapshot of snapshotsOf(session, rows)) {
    for (const one of open) {
      if (one.same(snapshot).includes(one.same(one.text))) unchanged.push(one);
      else if (snapshot.includes(one.line)) continue;
      open.delete(one);
    }
    if (open.size === 0) break;
  }
  return parts.map(part => ({ ...part, text: unchanged.reduce((text, one) => text.replace(one.text, () => one.line), part.text) }));
}
