import { z } from "zod";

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
