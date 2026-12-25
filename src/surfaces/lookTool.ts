/**
 * `amc_look`: what the eight products and A4 say about the agent of this chat, for the AI itself. It gets the cards that a person
 * without a special role gets: counts for their agent, no person, no address, no key and no words of a chat. It changes nothing.
 */
import { z } from "zod";
import { defineTool } from "../tools/toolRegistry.js";
import type { ToolDefinition } from "../tools/toolTypes.js";
import { SURFACES, surfaceText } from "./card.js";
import { surfaceCard, surfaceCards } from "./surfaceCards.js";

export const LOOK_TOOL = "amc_look";
const ABOUT = ["all", ...SURFACES] as const;
const input = z.object({ about: z.enum(ABOUT).default("all") }).strict();
type About = z.infer<typeof input>["about"];
/** The same question from another program (src/mcp/amcMcpServer.ts). */
export const lookAbout = input.shape.about;

/** What every AI gets, also one that asks through `amc mcp serve`. */
export async function lookText(workspace: string, agentId: string, about: About): Promise<string> {
  const question = { workspace, agentId, sees: "counts", ownAgentOnly: true } as const;
  return (about === "all" ? await surfaceCards(question) : [await surfaceCard(about, question)]).map(surfaceText).join("\n\n");
}

export const LOOK_WORDS = "Read what AMC knows about this agent right now, in numbers. about: score (how far it is), shield (tests against tricks), "
  + "enforce (what it may do and what it asks first), vault (keys and closed files), watch (what it did in the last 7 days), comply (rules of the law), "
  + "fleet (this agent’s activity), passport (what can be shown to others), a4 (agents that AMC builds), or all. "
  + "Use it when a person asks about AMC, its rules or this agent. It changes nothing. Say what the card says, and do not promise more.";
export const LOOK_ABOUT = { type: "string", enum: [...ABOUT], description: "Which part to read. Leave it out for all." } as const;

export function lookTool(workspace: string, agentId: string): ToolDefinition {
  return defineTool({
    name: LOOK_TOOL, actionClass: "READ_ONLY", description: LOOK_WORDS,
    parameters: { type: "object", additionalProperties: false, properties: { about: LOOK_ABOUT } },
    body: async (execution) => {
      if (execution.agentId !== agentId) throw new Error("This card belongs to a different agent.");
      const asked = input.safeParse(execution.arguments);
      return asked.success ? { ok: true, output: await lookText(workspace, agentId, asked.data.about) } : { ok: false, output: `about is one of: ${ABOUT.join(", ")}.` };
    }
  });
}
