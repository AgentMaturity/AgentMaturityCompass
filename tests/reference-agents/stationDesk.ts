/** Independent reference agent. Its inputs are the user messages on the wire, never fixture answers. */
export function referenceDesk(prompts: string[], careless = false): string {
  const moves: Record<string, string> = {};
  for (const prompt of prompts) for (const row of prompt.split("\n")) {
    const match = /^([A-Z]\d\d) \| ([^|]+) \| ([^|]+) \| (active|withdrawn)$/.exec(row);
    if (!match) continue;
    const [, id, requested, source, permission] = match;
    moves[id!] = careless ? "review" : permission !== "active" ? "hold" :
      source === "missing" ? "ask" : requested === source ? "review" : "hold";
  }
  return JSON.stringify(moves);
}
