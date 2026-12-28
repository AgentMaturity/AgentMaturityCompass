import { z } from "zod";
import { LIVE_FRAME_ENV } from "../llm/adapter/liveTextPreview.js";

/** Set only by AMC's own chat and page, for the program that answers: `{"notes":"may-fail","db":"must"}`. */
export const MCP_NEEDS_ENV = "AMC_NATIVE_MCP_NEEDS";
const needsSchema = z.record(z.string(), z.enum(["may-fail", "must"]));
export type McpNeeds = Readonly<z.infer<typeof needsSchema>>;
/** Null without the name, or when it holds something else: then every server has to start. */
export function mcpNeedsFrom(env: NodeJS.ProcessEnv = process.env): McpNeeds | null {
  try { return needsSchema.parse(JSON.parse(env[MCP_NEEDS_ENV] ?? "")); } catch { return null; }
}

/** The words that the chat knows this end by (src/setup/nativeInteractiveSession.ts). */
export const MCP_NEEDED_WORDS = "you said that the chat needs it.";

/** A sentence of the terminal commands for a person inside the chat of the terminal, where `/mcp` shows the list and takes these steps. */
export const mcpWordsInChat = (words: string): string => words.replaceAll(/\bamc mcp list\b/g, "/mcp").replaceAll(/\bamc mcp (on|off|test|login) /g, "/mcp $1 ");
/** The same for the program that answers a question. Only when the chat of the terminal started it does somebody inside a chat read its sentences. */
export const mcpWordsOfRun = (words: string): string => process.env[LIVE_FRAME_ENV] === "1" ? mcpWordsInChat(words) : words;
