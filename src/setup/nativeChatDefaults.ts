import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { lookupModelPrice } from "../product/modelPricing.js";
import { actionPolicyState, executeOnApprovalClasses } from "../tools/guards/actionPolicyGuard.js";
import type { NativeChatOptions } from "./nativeInteractiveSession.js";

/**
 * Chat defaults: the workspace tools when this workspace is ready for them (signed allowlist, firewall, a verifying
 * Action Policy), else the echo demo (stub) or none; the model's own output limit from the catalog, at most
 * CHAT_MAX_TOKENS_CAP, else CHAT_MAX_TOKENS_FALLBACK; and whether the signed Action Policy runs effects on approval.
 */
const CHAT_MAX_TOKENS_FALLBACK = 8192, CHAT_MAX_TOKENS_CAP = 16384;
export function chatDefaults(workspace: string, provider: string, model: string | null):
  { readonly tools: string; readonly maxTokens: string; readonly asksBeforeEffects: boolean } {
  // Workspace tools by default only under a signed Action Policy: "not configured" passes readiness but governs nothing.
  let ready = false;
  try { ready = actionPolicyState(workspace) === "signed" && checkToolsetReadiness(workspace).ready; } catch { ready = false; }
  const catalog = provider === "stub" || model === null ? null : lookupModelPrice(model)?.maxOutputTokens ?? null;
  return {
    tools: ready ? "workspace" : provider === "stub" ? "echo" : "none",
    maxTokens: provider === "stub" ? "512" : String(Math.min(catalog ?? CHAT_MAX_TOKENS_FALLBACK, CHAT_MAX_TOKENS_CAP)),
    asksBeforeEffects: executeOnApprovalClasses(workspace).size > 0
  };
}

/**
 * Tools on by default always come with an approval gate (`default`), and so does `--tools workspace` where the signed
 * policy runs edits on a person's approval. A person's own --approval-mode or --approve-tools (or a preset's) is kept.
 */
export function chatApprovalMode(options: Pick<NativeChatOptions, "tools" | "approvalMode" | "approveTools">,
  defaults: { readonly tools: string; readonly asksBeforeEffects: boolean }): string | undefined {
  if (options.approvalMode !== undefined || options.approveTools !== undefined) return options.approvalMode;
  const tools = options.tools ?? defaults.tools;
  return (options.tools === undefined && tools === "workspace") || (tools === "workspace" && defaults.asksBeforeEffects) ? "default" : undefined;
}
