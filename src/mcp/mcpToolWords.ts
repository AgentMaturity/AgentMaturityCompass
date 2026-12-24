import { listScopedMcpConfigs, scopedMcpDirs } from "./mcpScopes.js";
import { nativeMcpToolName } from "./nativeMcpClient.js";

/**
 * What a tool program answered, for a person: its words without AMC's frame for the AI, or null for any other result and
 * for one that holds more than words. What a program gives beside its words stays in view, because the AI got it too.
 * The page has the same in src/console/assets/chat/workFacts.js.
 */
export function mcpResultWords(text: string): string | null {
  const body = /^\[amc: result of MCP tool (\S+ [0-9a-f]+); [^\n]*\]\n([\s\S]*)\n\[amc: end of result of MCP tool \1[^\n]*\]\s*$/.exec(text)?.[2];
  if (body === undefined) return null;
  try {
    const { content, structuredContent: more } = JSON.parse(body) as { content?: unknown; structuredContent?: unknown };
    if (!Array.isArray(content) || content.length === 0 || !content.every(one => one?.type === "text" && typeof one.text === "string")) return null;
    const words = content.map(one => String(one.text)).join("\n"), twice = [words, JSON.stringify(words)].includes(JSON.stringify((more as { result?: unknown } | undefined)?.result ?? more));
    return more === undefined || twice ? words : `${words}\n${JSON.stringify(more, null, 2)}`;
  } catch { return null; }
}

/**
 * "delete_note of notes" for the tool that AMC calls mcp_notes_1a2b…, or null. AMC's name holds a fingerprint of the
 * program's own name for the tool, so only a saved program that really offers it can match.
 */
export function mcpToolWords(workspace: string, toolName: string, amcHome?: string): string | null {
  if (!toolName.startsWith("mcp_")) return null;
  try {
    for (const { id, config } of listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, amcHome)).entries) {
      const grant = config.grants?.find(({ name }) => nativeMcpToolName(id, name) === toolName);
      if (grant) return `${grant.name} of ${id}`;
    }
  } catch { /* AMC's own name stands there then */ }
  return null;
}
