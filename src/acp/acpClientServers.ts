/**
 * Tool servers that an editor sends along with a chat. AMC starts none of them: it uses only servers that somebody here
 * has reviewed (`amc acp --mcp-config`, docs/MCP.md). The chat starts all the same. The names of the servers go into the
 * signed record, into `_meta` of the answer and into one sentence of the chat. Their commands, addresses and keys go
 * nowhere.
 */
import { oneLineText } from "../utils/terminalEscape.js";

export const EDITOR_SERVERS_LEFT_OUT = "EDITOR_SERVERS_LEFT_OUT";
const MOST_NAMES = 20;

/** The names come from the editor: one line each, escaped and cut. */
export function clientServerNames(servers: readonly unknown[] | undefined): readonly string[] {
  const all = servers ?? [], more = all.length - MOST_NAMES;
  const names = all.slice(0, MOST_NAMES).map(server => {
    const name = (server as { readonly name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() !== "" ? oneLineText(name.trim(), 60) : "without a name";
  });
  return more > 0 ? [...names, `${more} more`] : names;
}

/** The sentence stands in the chat, so a name is shown as it is and never as a link or a heading. */
export function clientServersSentence(names: readonly string[], count = names.length): string {
  return `AMC did not start ${count === 1 ? "1 server" : `${count} servers`} of your editor: ${names.map(name => `\`${name.replaceAll("`", "'")}\``).join(", ")}. `
    + "AMC uses only servers that somebody here has reviewed. Add them in AMC under Connections.";
}
