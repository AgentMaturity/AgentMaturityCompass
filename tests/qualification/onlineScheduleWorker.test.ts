import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { registerEvalOnlineCommands } from "../../src/cli-eval-online-commands.js";
import {
  onlineScheduleStatus,
  prepareOnlineSchedule,
  changeOnlineSchedule,
} from "../../src/eval/onlineProjectionSchedule.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { AGENT, cleanupGovernanceFixtures, governanceFixture, loginAs } from "../governor/governanceFixture.js";

const cwd = process.cwd(),
  originalCode = process.exitCode;
afterEach(() => {
  process.chdir(cwd);
  process.exitCode = originalCode;
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
async function fixture() {
  const { workspace } = governanceFixture(),
    owner = loginAs(workspace, "worker-owner", ["OWNER"]),
    operator = loginAs(workspace, "worker-operator", ["OPERATOR"]);
  await changeProjectTraceGrant(
    workspace,
    {
      action: "issue",
      subjectUserId: operator.userId,
      projectId: "support",
      agentId: AGENT,
      expiresMs: Date.now() + 600_000,
    },
    () => owner.userId
  );
  const untilMs = Date.now() - 5000;
  const spec = {
    schema: "amc.online-evaluation.schedule/v1",
    graceMs: 0,
    maxWindows: 3,
    batch: 1,
    maxAttempts: 2,
    retryDelayMs: 1000,
    firstWindow: {
      schema: "amc.online-evaluation/v1",
      runKey: "worker",
      mode: "window",
      query: {
        agentId: AGENT,
        projectId: "support",
        fromMs: untilMs - 600_000,
        untilMs,
      },
      evaluator: { metric: "span-success" },
      seed: "worker",
      samplePermille: 1000,
      cap: 0,
      trafficClass: "synthetic_example",
    },
  };
  const { id } = await prepareOnlineSchedule(workspace, operator.tokenFile, spec);
  return { workspace, operator, id };
}

it.skipIf(process.getuid?.() === 0)(
  "signals worker rollover only for an explicitly supervised tick budget",
  async () => {
    const { workspace, operator, id } = await fixture();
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

const supervisorPath = process.env.AMC_QUALIFICATION_SUPERVISORD;
it.skipIf(!supervisorPath || process.getuid?.() === 0)(
  "resumes after tick rollover, a crash and supervisor shutdown, then leaves cancellation terminal",
  async () => {
    const { workspace, operator, id } = await fixture(),
      dir = join(workspace, "worker-fixture");
    mkdirSync(dir, { mode: 0o700 });
    // The real CLI source is the worker under test; the wrapper only supplies this checkout's Node/loader.
    const launcher = join(dir, "amc"),
      quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const launchArgs = [
      process.execPath,
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../../src/cli.ts", import.meta.url)),
    ];
    writeFileSync(launcher, "#!/bin/sh\nexec " + launchArgs.map(quote).join(" ") + ' "$@"\n', { mode: 0o700 });
    const config = fileURLToPath(
      new URL("../../examples/online-evaluation-worker/supervisord.conf", import.meta.url)
    );
    const launch = () =>
      spawn(supervisorPath!, ["-n", "-c", config], {
        env: {
          ...process.env,
          AMC_WORKER_STATE: dir,
          AMC_WORKER_OS_USER: userInfo().username,
          AMC_WORKER_CLI: launcher,
          AMC_WORKER_WORKSPACE: workspace,
          AMC_WORKER_SCHEDULE: id,
          AMC_WORKER_SESSION: operator.tokenFile,
          AMC_WORKER_TICKS: "4",
          AMC_WORKER_POLL_MS: "300",
        },
        stdio: "ignore",
      });
    let child = launch(),
      ended = once(child, "exit");
    const log = () => {
      const path = join(dir, "supervisor.log");
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    };
    const spawned = () =>
      [...log().matchAll(/spawned: 'online-evaluation' with pid (\d+)/g)].map((m) => Number(m[1]));
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 450; i++) {
        if (check()) return;
        if (child.exitCode !== null || child.signalCode) break;
        await delay(100);
      }
      throw new Error(
        "Worker qualification failed: " +
          log().slice(-1200) +
          " " +
          (existsSync(join(dir, "worker-error.log"))
            ? readFileSync(join(dir, "worker-error.log"), "utf8").slice(-1500)
            : "")
      );
    };
    try {
      await until(() => spawned().length === 2 && log().includes("exit status 75"));
      const before = onlineScheduleStatus(workspace, operator.tokenFile, id);
      expect(before.receipts).toHaveLength(1);
      const second = spawned()[1]!;
      process.kill(second, "SIGKILL");
      await until(() => spawned().length >= 3 && log().includes("SIGKILL"));
      child.kill("SIGTERM");
      expect((await ended)[0]).toBe(0);
      const stopped = onlineScheduleStatus(workspace, operator.tokenFile, id);
      expect(stopped).toMatchObject({
        state: "running",
        watermarkMs: before.watermarkMs,
        receipts: before.receipts,
      });
      const previousSpawns = spawned().length;
      child = launch();
      ended = once(child, "exit");
      await until(() => spawned().length > previousSpawns);
      await changeOnlineSchedule(workspace, operator.tokenFile, id, "cancel");
      await until(() => log().includes("exit status 0; expected"));
      const result = onlineScheduleStatus(workspace, operator.tokenFile, id);
      expect(result.receipts).toEqual(before.receipts);
      expect(result).toMatchObject({
        state: "cancelled",
        watermarkMs: before.watermarkMs,
        providerCostUsd: 0,
      });
      const summaries = readFileSync(join(dir, "worker.log"), "utf8");
      expect(summaries).toContain('"stopped": "cancelled"');
      expect(summaries).not.toContain(readFileSync(operator.tokenFile, "utf8").trim());
      const count = spawned().length;
      await delay(1250);
      expect(spawned()).toHaveLength(count);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
      await ended;
    }
  },
  120000
);
