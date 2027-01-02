import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { ASSISTANTS, give } from "../src/console/assets/connections/give.js";
import { wall } from "../src/console/assets/connections/plug.js";
import { registerMcpCommands } from "../src/mcp/mcpCli.js";

/** The box on the page Connections that gives another assistant AMC's tools. */
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function printed(...args: string[]): Promise<string> {
  const said: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => { said.push(words.join(" ")); });
  const program = new Command().exitOverride();
  registerMcpCommands(program);
  await program.parseAsync(["mcp", "config", ...args], { from: "user" });
  return said.join("\n");
}

it("shows for each assistant the line that amc mcp config knows", async () => {
  const known = JSON.parse(await printed("--json")) as Record<string, { command?: string }>;
  for (const [name, line] of ASSISTANTS) {
    if (!line!.startsWith("amc ")) { expect(known[name!]!.command, name).toBe(line); continue; }
    const text = await printed(...line!.split(" ").slice(3));
    expect(text, name).toContain(`── ${name}`);
    expect(text, name).toContain("\"amc\"");
  }
});

it("stands on the page that connects things, only with Pro, with a button to copy each line", () => {
  vi.stubGlobal("location", { pathname: "/console/connect" });
  const box = String(give()), page = String(wall({ me: {}, keys: {} }, { ai: [], known: [] }));
  expect(page).toContain(box);
  expect(box).toMatch(/^<section class="pro l-give" aria-labelledby="l-give">/);
  expect(box.match(/data-act="amc-copy"/g)).toHaveLength(ASSISTANTS.length);
  expect(box).toContain("One writes a comment in your name.");
});
