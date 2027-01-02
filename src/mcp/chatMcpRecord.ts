/** The shapes of a page chat's tool programs: what a request may name, and what the signed record keeps (chatServers.ts). */
import { z } from "zod";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import type { ActionClass } from "../types.js";
import { mcpUseName } from "./mcpUse.js";

/** What the start of a chat may say about them: names, and nothing else. */
export const chatMcpNames = z.array(mcpUseName).min(1).max(16).refine(names => new Set(names).size === names.length, "Name each tool program once.");
/** What the signed record keeps. `as` is the name that the AI, the requests and the steps carry. */
export const chatMcpSchema = z.array(z.strictObject({
  id: mcpUseName, sha256: z.string().regex(/^[a-f0-9]{64}$/), must: z.boolean(),
  tools: z.array(z.strictObject({ name: z.string().regex(/^[\x20-\x7e]{1,128}$/), as: z.string().regex(/^mcp_[a-zA-Z0-9_-]{1,60}$/), kind: z.enum(ACTION_CLASSES as [ActionClass, ...ActionClass[]]) })).min(1).max(128)
})).min(1).max(16);
export type ChatMcp = z.infer<typeof chatMcpSchema>;
