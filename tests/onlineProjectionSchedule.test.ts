import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanupGovernanceFixtures,
  governanceFixture,
  loginAs,
  AGENT,
} from "./governor/governanceFixture.js";
import { registerEvalOnlineCommands } from "../src/cli-eval-online-commands.js";
import {
  changeOnlineSchedule,
  onlineScheduleStatus,
  prepareOnlineSchedule,
  startOnlineSchedule,
  tickOnlineSchedule,
} from "../src/eval/onlineProjectionSchedule.js";
import {
  advanceOnlineJob,
  onlineJobStatus,
} from "../src/eval/onlineProjectionEval.js";
import { changeProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";
import {
  ensureLeaseRevocationStore,
  issueLeaseForCli,
} from "../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
function spec(start: number) {
  return {
    schema: "amc.online-evaluation.schedule/v1",
    graceMs: 1000,
    maxWindows: 3,
    batch: 1,
    maxAttempts: 2,
    retryDelayMs: 1000,
    firstWindow: {
      schema: "amc.online-evaluation/v1",
      runKey: "support",
      mode: "window",
      query: {
        agentId: AGENT,
        projectId: "support",
        fromMs: start,
        untilMs: start + 1000,
      },
      evaluator: { metric: "span-success" },
      seed: "fixed",
      samplePermille: 1000,
      cap: 10,
      trafficClass: "synthetic_example",
    },
  };
}
async function withReceiver(
  workspace: string,
  use: (post: (id: number, time: number) => Promise<void>) => Promise<void>
) {
  ensureLeaseRevocationStore(workspace);
  const { token } = issueLeaseForCli({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    agentId: AGENT,
    ttl: "5m",
    scopes: "hook:observe",
    routes: "/hooks/otlp," + projectionLeaseRoute("support"),
    models: "*",
    rpm: 100,
    tpm: 100,
    claimKind: "synthetic_example",
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>((ok, fail) => {
    server.on("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  try {
    await use(async (id, time) => {
      const nanos = String(BigInt(time) * 1000000n);
      const span = {
        traceId: "e".repeat(32),
        spanId: id.toString(16).padStart(16, "0"),
        startTimeUnixNano: nanos,
        endTimeUnixNano: nanos,
        name: "private",
        status: { code: 1 },
      };
      const resp = await fetch(
        "http://127.0.0.1:" +
          (server.address() as { port: number }).port +
          "/v1/traces",
        {
          method: "POST",
          headers: { "x-amc-lease": token, "content-type": "application/json" },
          body: JSON.stringify({
            resourceSpans: [{ scopeSpans: [{ spans: [span] }] }],
          }),
        }
      );
      expect(resp.status).toBe(200);
      await resp.text();
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}
it("runs bounded recurring windows, honors grace by actual receipt, and restores a child after a worker interruption", async () => {
  const { workspace } = governanceFixture();
  process.chdir(workspace);
  const owner = loginAs(workspace, "own", ["OWNER"]),
    op = loginAs(workspace, "eval-op", ["OPERATOR"]);
  const grant = {
    subjectUserId: op.userId,
    agentId: AGENT,
    projectId: "support",
  };
  await changeProjectTraceGrant(
    workspace,
    { action: "issue", ...grant, expiresMs: Date.now() + 300000 },
    () => owner.userId
  );
  const token = op.tokenFile;
  const start = Date.now(),
    clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const raw = spec(start);
  await withReceiver(workspace, async (post) => {
    const preview = await prepareOnlineSchedule(workspace, token, raw, true);
    expect(existsSync(join(workspace, ".amc/eval/online-schedules"))).toBe(
      false
    );
    const { id } = await prepareOnlineSchedule(workspace, token, raw);
    expect(id).toBe(preview.id);
    expect(await prepareOnlineSchedule(workspace, token, raw)).toMatchObject({
      id,
      state: "running",
      watermarkMs: null,
    });
    const path = join(workspace, ".amc/eval/online-schedules", id + ".json");
    const original = readFileSync(path);
    await post(1, start);
    clock.mockReturnValue(start + 1500);
    await post(2, start + 999);
    await post(3, start + 1000);
    expect(await tickOnlineSchedule(workspace, token, id)).toMatchObject({
      activeJob: null,
      receipts: [],
    });
    clock.mockReturnValue(start + 2000);
    await post(4, start + 50);
    const partial = await tickOnlineSchedule(workspace, token, id);
    expect(onlineJobStatus(workspace, token, partial.activeJob!)).toMatchObject(
      {
        eligible: 2,
        sampled: 2,
        processed: 1,
      }
    );
    // Simulate a process exit after the child commit and before the parent checkpoint.
    writeFileSync(path, original);
    await changeOnlineSchedule(workspace, token, id, "pause");
    expect(onlineJobStatus(workspace, token, partial.activeJob!)).toMatchObject(
      { state: "paused", processed: 1 }
    );
    await expect(
      advanceOnlineJob(workspace, token, partial.activeJob!, "resume")
    ).rejects.toThrow("owning schedule");
    await changeOnlineSchedule(workspace, token, id, "resume");
    const childPath = join(
      workspace,
      ".amc/eval/online",
      partial.activeJob + ".json"
    );
    const childBytes = readFileSync(childPath);
    writeFileSync(path, original);
    expect(
      await changeOnlineSchedule(workspace, token, id, "cancel")
    ).toMatchObject({ state: "cancelled", activeJob: partial.activeJob });
    expect(onlineJobStatus(workspace, token, partial.activeJob!)).toMatchObject(
      { state: "cancelled", processed: 1 }
    );
    // Return to the crash checkpoint to exercise ordinary retry and continuation separately.
    writeFileSync(path, original);
    writeFileSync(childPath, "damaged");
    const failed = await tickOnlineSchedule(workspace, token, id);
    expect(failed).toMatchObject({
      consecutiveErrors: 1,
      lastErrorCode: "window-unavailable",
      retryAt: start + 3000,
      watermarkMs: null,
    });
    expect(await tickOnlineSchedule(workspace, token, id)).toEqual(failed);
    clock.mockReturnValue(start + 3000);
    expect(await tickOnlineSchedule(workspace, token, id)).toMatchObject({
      state: "retry-exhausted",
      consecutiveErrors: 2,
    });
    writeFileSync(childPath, childBytes);
    await changeOnlineSchedule(workspace, token, id, "resume");
    writeFileSync(path, original); // child committed, schedule cursor did not
    const reloaded = await tickOnlineSchedule(workspace, token, id);
    expect(reloaded.receipts).toMatchObject([
      {
        id: partial.activeJob,
        eligible: 2,
        scored: 2,
        passed: 2,
        receiptBeforeMs: start + 2000,
      },
    ]);
    expect(reloaded.watermarkMs).toBe(start + 1000);
    // The child also may have finished before the process published the parent cursor.
    writeFileSync(path, original);
    const stopped = await changeOnlineSchedule(workspace, token, id, "cancel");
    expect(stopped).toMatchObject({
      state: "cancelled",
      activeJob: null,
      watermarkMs: reloaded.watermarkMs,
      receipts: reloaded.receipts,
    });
    writeFileSync(path, original);
    await changeOnlineSchedule(workspace, token, id, "pause");
    clock.mockReturnValue(start + 4000);
    expect(
      await startOnlineSchedule(workspace, token, id, {
        maxTicks: 3,
        pollMs: 100,
      })
    ).toMatchObject({
      ticks: 0,
      stopped: "paused",
    });
    await changeOnlineSchedule(workspace, token, id, "resume");
    const def = join(workspace, "schedule.json");
    writeFileSync(def, JSON.stringify(raw));
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const cli = new Command().exitOverride();
    registerEvalOnlineCommands(cli);
    await cli.parseAsync([
      "node",
      "amc",
      "online",
      "schedule",
      "start",
      id,
      "--session",
      token,
      "--max-ticks",
      "4",
      "--poll-ms",
      "100",
    ]);
    const finished = JSON.parse(String(out.mock.calls.at(-1)![0])).schedule;
    expect(finished).toMatchObject({
      state: "complete",
      watermarkMs: start + 3000,
      providerCostUsd: 0,
    });
    expect(
      finished.receipts.map((r: { eligible: number }) => r.eligible)
    ).toEqual([2, 1, 0]);
    expect(
      new Set(finished.receipts.map((r: { id: string }) => r.id)).size
    ).toBe(3);
    expect(await tickOnlineSchedule(workspace, token, id)).toEqual(finished);
    await changeProjectTraceGrant(
      workspace,
      { action: "revoke", ...grant },
      () => owner.userId
    );
    expect(() => onlineScheduleStatus(workspace, token, id)).toThrow("grant");
  });
}, 60000);

it("restricts the creator, retains cancelled schedules, and supports the pinned civil calendar", async () => {
  const { workspace } = governanceFixture();
  const a = loginAs(workspace, "schedule-owner", ["OWNER"]),
    b = loginAs(workspace, "other-owner", ["OWNER"]),
    op = loginAs(workspace, "non-member", ["OPERATOR"]);
  const begin = Date.UTC(2026, 2, 7, 8),
    end = Date.UTC(2026, 2, 8, 7);
  const raw = spec(begin);
  raw.firstWindow.query.untilMs = end;
  const civil = {
    ...raw,
    calendar: {
      kind: "daily",
      hour: 3,
      minute: 0,
      version: 1,
      timeZone: "America/New_York",
      tzdbVersion: process.versions.tz,
      startAt: new Date(end).toISOString(),
      gap: "skip",
      fold: "earlier",
      missed: "skip",
    },
  };
  await expect(
    prepareOnlineSchedule(workspace, op.tokenFile, civil)
  ).rejects.toThrow("grant");
  const { id } = await prepareOnlineSchedule(workspace, a.tokenFile, civil);
  await expect(tickOnlineSchedule(workspace, b.tokenFile, id)).rejects.toThrow(
    "unavailable"
  );
  vi.spyOn(Date, "now").mockReturnValue(Math.max(Date.now(), end + 10000));
  const advanced = await tickOnlineSchedule(workspace, a.tokenFile, id);
  expect(advanced.fromMs).toBe(end);
  expect(advanced.untilMs).toBe(Date.UTC(2026, 2, 9, 7));
  const cancel = await changeOnlineSchedule(
    workspace,
    b.tokenFile,
    id,
    "cancel"
  );
  expect(
    await changeOnlineSchedule(workspace, a.tokenFile, id, "resume")
  ).toEqual(cancel);
  expect(await tickOnlineSchedule(workspace, a.tokenFile, id)).toMatchObject({
    state: "cancelled",
    receipts: advanced.receipts,
  });
}, 60000);
