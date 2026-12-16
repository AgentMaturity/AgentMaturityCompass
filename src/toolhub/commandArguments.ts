import { z } from "zod";

// Preserve empty and repeated arguments exactly. Omitting a list selects a
// documented default. A malformed list must never select that default.
const argumentsList = z.array(z.string());
export const gitArguments = z.object({ args: argumentsList.default([]) });
export const commitArguments = z.object({ args: argumentsList.optional(), message: z.string().optional() });
export const spawnArguments = z.object({
  binary: z.string().min(1),
  argv: argumentsList.default([]),
  env: z.record(z.string(), z.string()).optional()
});

/** Validate the executable's input independently of optional command policy. */
export function commandArgumentError(tool: string, input: Record<string, unknown>): string | null {
  const schema = tool === "git.commit" ? commitArguments : tool === "git.push" ? gitArguments
    : tool === "process.spawn" ? spawnArguments : null;
  if (!schema) return null;
  const parsed = schema.safeParse(input);
  if (parsed.success) return null;
  switch (parsed.error.issues[0]?.path[0]) {
    case "message": return "message must be a string";
    case "binary": return "binary must be a non-empty string";
    case "env": return "env must map names to strings";
    case "argv": return "argv must be a list of strings";
    case "args": return "args must be a list of strings";
    default: return "Invalid command arguments";
  }
}
