/**
 * More care after strange text, in AMC's own chats: once a chat got something from the web, from another program or from another folder, a
 * command that runs without a question by a signed rule asks again. Read from the signed rows of the chat, so it holds
 * after a new start, and it never goes back within a chat. It does not judge the text: it only knows that one came in.
 * Claude Code and Gemini CLI have the same care in untrustedInputGuard.ts.
 */
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { WEB_AUDIT } from "../llm/web/webLimits.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../types.js";

export const AFTER_WEB = "This chat read something from the web, from another program or from another folder before, so AMC asks you.";

/** The tools whose answer comes from AMC or this folder. One more folder that an owner opened is not this folder. What a web tool, a command or a helper brought in has rows of its own. */
const OWN = new Set([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(({ name }) => name).filter((name) => !name.startsWith("acp_delegate") && name !== FOLDER_TOOL).concat("run_code"));
const sessionsNamed = (meta: Record<string, unknown>): string[] => [meta["childSessionId"], (meta["parentSession"] as { sessionId?: unknown } | undefined)?.sessionId]
  .filter((id): id is string => typeof id === "string");

function bringsText(meta: Record<string, unknown>): boolean {
  switch (meta["auditType"]) {
    // AMC reads in another folder also where it only tries things out, as with every tool of its own that only reads.
    case "TOOL_CALL_ALLOWED": case "TOOL_CALL_FAILED": return (meta["effectiveMode"] !== "SIMULATE" || meta["toolName"] === FOLDER_TOOL) && typeof meta["toolName"] === "string" && !OWN.has(meta["toolName"]);
    case "NATIVE_WEB_EGRESS": case "NATIVE_SHELL_EGRESS": return meta["decision"] === "allow";
    case WEB_AUDIT: return (meta["web"] as { status?: unknown } | undefined)?.status !== "unused";
    case "NATIVE_MCP_PROMPT": return true;
    default: return false;
  }
}

/** Whether this chat, a helper of it or the chat that it goes on from got such a text. Rows that AMC cannot read count as yes. */
export function readStrangeText(workspace: string, events: readonly EvidenceEvent[], seen: Set<string> = new Set()): boolean {
  const others: string[] = [];
  try {
    for (const { event_type: type, meta_json: json, session_id: id } of events) {
      seen.add(id);
      if (type !== "audit" && type !== "session/open" && type !== "agent_delegation_started") continue;
      const meta = JSON.parse(json) as Record<string, unknown>;
      if (type === "audit" && bringsText(meta)) return true;
      others.push(...sessionsNamed(meta));
    }
    return others.some((id) => !seen.has(id) && readStrangeText(workspace, readNativeSessionEvents(workspace, id).map((row) => evidenceWithOpenedMetadata(workspace, row)), seen));
  } catch { return true; }
}

/** What the signed list wants after such a text. Without a word in it AMC asks again, and the web sites of commands stay open. */
function signedCare(workspace: string): { readonly asks: boolean; readonly closes: boolean } {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), fence = signatureValid && config !== null ? findToolDefinition(config, "bash")?.nativeSandbox : undefined;
  return { asks: fence?.afterWeb !== "usual", closes: fence?.sitesAfterWeb === "closed" };
}

export interface ChatCare { readonly asksAgain: () => boolean; readonly closesSites: () => boolean }
/** For one chat. `events` gives its rows as they stand now, or null where nobody can read them. */
export function chatCare(workspace: string, events: () => readonly EvidenceEvent[] | null): ChatCare {
  let read = false;
  const strange = (): boolean => {
    if (read) return true;
    const rows = events();
    return read = rows === null || readStrangeText(workspace, rows);
  };
  return { asksAgain: () => signedCare(workspace).asks && strange(), closesSites: () => signedCare(workspace).closes && strange() };
}
