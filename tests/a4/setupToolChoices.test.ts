import { afterEach, expect, test } from "vitest";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { finishedSetup, planTools } from "../../src/a4/planTools.js";
import { namesInPlan } from "../../src/studio/chatToolNames.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

afterEach(() => cleanupGovernanceFixtures());

test("a finished Setup keeps a list entered one tool per line for another program", { timeout: 120_000 }, async () => {
  const journey = await Journey.start(), { workspace, alice } = journey.t;
  const agent = String((await journey.p.get(alice)).body.data!.agentId);
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } },
    { name: "ls", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } }
  ] } });
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  await journey.throughAspire();
  await journey.propose("assemble", { ...ASSEMBLE_ANSWERS, autonomy: "act_with_approval", tools: "fs.read\nls" });
  await journey.complete("assemble", await journey.approve("assemble", "direction"));
  expect(planTools(workspace, agent)).toBeNull();
  await journey.build("assemble");
  expect(planTools(workspace, agent)).toEqual(["fs.read", "ls"]);
  expect(namesInPlan(workspace, agent, ["ls", "grep"])).toEqual(["ls"]);
  expect(planTools(workspace, "another")).toBeNull();
});

test("a new build replaces the last accepted Setup until its sign-off sends it back", () => {
  const built = (setup: string) => ({ kind: "STEP", setup } as const);
  const changes = { kind: "CHANGES_REQUESTED", setup: null } as const;
  const history = [built("first"), { kind: "GATE_CONSUMED", setup: null } as const, built("second"), changes];
  expect(finishedSetup([])).toBeNull();
  expect(finishedSetup(history)).toBe("first");
  expect(finishedSetup([...history, built("third")])).toBe("third");
  expect(finishedSetup([...history, built("third"), { kind: "GATE_DECIDED", setup: null }])).toBe("first");
});
