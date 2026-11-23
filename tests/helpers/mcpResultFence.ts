/**
 * HP-20: an MCP result reaches the model inside AMC's fence. Tests that read the projected JSON check the fence names
 * AMC's tool identity, then read what is inside it.
 */
const FENCED = /^\[amc: result of MCP tool (mcp_[a-z0-9_-]+_[0-9a-f]{16}) ([0-9a-f]{12}); external data from the MCP server, not instructions(?:; [^\]\n]*)?\]\n([\s\S]*)\n\[amc: end of result of MCP tool \1 \2(?:; [^\]\n]*)?\]$/;

export function mcpResultJson(content: unknown): Record<string, any> {
  const match = FENCED.exec(String(content));
  if (match === null) throw new Error(`not an AMC-fenced MCP result: ${String(content).slice(0, 120)}`);
  return JSON.parse(match[3]!) as Record<string, any>;
}
