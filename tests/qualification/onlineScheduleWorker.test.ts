import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { registerEvalOnlineCommands } from "../../src/cli-eval-online-commands.js";
import { changeOnlineSchedule } from "../../src/eval/onlineProjectionSchedule.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { prepareWorkerFixture } from "./onlineScheduleWorkerFixture.js";

const cwd = process.cwd(),
  originalCode = process.exitCode;
afterEach(() => {
  process.chdir(cwd);
  process.exitCode = originalCode;
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});

it.skipIf(process.getuid?.() === 0)(
  "signals worker rollover only for an explicitly supervised tick budget",
  async () => {
    const { workspace, operator, id } = await prepareWorkerFixture();
    process.chdir(workspace);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const run = async (supervised: boolean) => {
      const p = new Command();
      registerEvalOnlineCommands(p.command("eval"));
      const args = [
        "eval",
        "online",
        "schedule",
        "start",
        id,
        "--session",
        operator.tokenFile,
        "--max-ticks",
        "1",
        "--poll-ms",
        "100",
      ];
      if (supervised) args.push("--supervised");
      process.exitCode = 0;
      await p.parseAsync(args, { from: "user" });
      return {
        code: process.exitCode,
        body: JSON.parse(String(log.mock.calls.at(-1)?.[0])),
      };
    };
    expect(await run(false)).toMatchObject({
      code: 0,
      body: { stopped: "tick-budget", schedule: { id, state: "running" } },
    });
    const budget = await run(true);
    expect(budget).toMatchObject({
      code: 75,
      body: { id, stopped: "tick-budget", ticks: 1, providerCostUsd: 0 },
    });
    expect(budget.body).not.toHaveProperty("schedule");
    await changeOnlineSchedule(workspace, operator.tokenFile, id, "cancel");
    expect(await run(true)).toMatchObject({
      code: 0,
      body: { state: "cancelled", stopped: "cancelled", ticks: 0 },
    });
  }
);

it.skipIf(!process.getuid)("refuses a root worker before accessing a schedule or a credential", async () => {
  vi.spyOn(process, "getuid").mockReturnValue(0);
  const app = new Command();
  registerEvalOnlineCommands(app.command("eval"));
  await expect(
    app.parseAsync(["eval", "online", "schedule", "start", "unopened", "--session", "unopened", "--supervised"], {
      from: "user",
    })
  ).rejects.toThrow("dedicated unprivileged account");
});
