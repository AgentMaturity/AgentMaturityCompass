/** `amc trace list --agent` and `amc trace inspect --type` read the rows they are asked for. */
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerTraceCommands } from "../src/cli-trace-commands.js";
import { openLedger } from "../src/ledger/ledger.js";
import { closeFixtures, newWorkspace, tempRoot } from "./residency/egressFixture.js";

vi.setConfig({ testTimeout: 60_000 });
const cwd = process.cwd();
let workspace: string, printed: string[];

function session(id: string, agents: readonly (string | null)[], eventType: "review" | "metric" = "review"): void {
  const ledger = openLedger(workspace);
  ledger.startSession({ sessionId: id, runtime: "claude", binaryPath: "test", binarySha256: "0".repeat(64) });
  for (const agentId of agents) {
    ledger.appendEvidence({ sessionId: id, runtime: "claude", eventType, payload: "{}", payloadExt: "json", inline: true, meta: agentId === null ? {} : { agentId } });
  }
  ledger.close();
}

async function trace(...args: string[]): Promise<string> {
  printed = [];
  const program = new Command().exitOverride();
  registerTraceCommands(program, () => undefined);
  await program.parseAsync(["node", "amc", "trace", ...args]);
  return printed.join("\n");
}
const ids = (json: string): string[] => (JSON.parse(json) as Array<{ session_id: string }>).map((row) => row.session_id);

beforeEach(() => {
  workspace = newWorkspace(tempRoot(), "workspace");
  process.chdir(workspace);
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { printed.push(args.join(" ")); });
  session("s-alpha", ["alpha"]);
  session("s-beta", ["beta"], "metric");
  session("s-shared", ["alpha", "beta"]);
  session("s-unnamed", [null]);
}, 60_000);
afterEach(async () => { process.chdir(cwd); vi.restoreAllMocks(); await closeFixtures(); });

test("trace list --agent lists the sessions whose records name that agent, and no others", async () => {
  expect(ids(await trace("list", "--agent", "alpha", "--json"))).toEqual(["s-alpha", "s-shared"]);
  expect(ids(await trace("list", "--agent", "beta", "--json"))).toEqual(["s-beta", "s-shared"]);
  expect(ids(await trace("list", "--agent", "nobody", "--json"))).toEqual([]);
  expect(ids(await trace("list", "--json"))).toEqual(expect.arrayContaining(["s-alpha", "s-beta", "s-shared", "s-unnamed"]));
});

test("trace list prints the agent the records name, not the runtime under the word agent", async () => {
  const text = await trace("list");
  const line = (id: string): string => text.split("\n").find((entry) => entry.includes(id)) ?? "";
  expect(line("s-alpha")).toContain("agent=alpha");
  expect(line("s-shared")).toContain("agent=alpha,beta");
  expect(line("s-unnamed")).toContain("agent=not recorded");
  expect(text).not.toContain("agent=claude");
  expect(await trace("list", "--agent", "nobody")).toContain("Sessions of agent nobody (last 24h): 0");
});

test("trace inspect --type shows the events of that type", async () => {
  const types = (json: string): string[] => [...new Set((JSON.parse(json) as Array<{ event_type: string }>).map((row) => row.event_type))];
  expect(types(await trace("inspect", "--type", "metric", "--json"))).toEqual(["metric"]);
  expect(await trace("inspect", "--type", "tool_action")).toContain("No events found.");
});
