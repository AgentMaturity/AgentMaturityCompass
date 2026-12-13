import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { join } from "node:path";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { providerToolWireName } from "../src/llm/request/providerToolNames.js";
import { readSessionWriter, SESSION_WRITER_META } from "../src/session/sessionOwnership.js";
import { sessionReceipts } from "../src/execution/executionStatus.js";
import { canReplace } from "../src/studio/nativeTaskSupervisor.js";
import type { EvidenceEvent } from "../src/types.js";

test("even a dead local writer retains its fence until the signed lease has elapsed", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await once(child, "close");
  const writer = { state: "active" as const, leaseMs: 1000, pid: child.pid!, version: 2 as const, epoch: 3,
    hostId: (await import("node:os")).hostname(), token: "fixture" };
  const row = (pid: number) => ({ ts: 10_000, meta_json: JSON.stringify({ [SESSION_WRITER_META]: { ...writer, pid, v: 2 } }) } as EvidenceEvent);
  const status = { writer, last: row(writer.pid), sealed: false, started: true, ended: false };
  expect(canReplace(status, 10_999)).toBe(false);
  expect(canReplace(status, 11_000)).toBe(false);
  expect(canReplace(status, 11_001)).toBe(true);
  expect(canReplace({ ...status, last: row(process.pid), writer: { ...writer, pid: process.pid } }, 20000)).toBe(false);
});

function stream(res: ServerResponse, tool: boolean) {
  const call = { index: 0, id: "call_100", type: "function", function: { name: providerToolWireName("fs.write"),
    arguments: JSON.stringify({ path: "workspace/output/list.txt", content: "grapes and lemons" }) } };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const message of [
    { choices: [{ index: 0, delta: { role: "assistant", ...(tool ? { tool_calls: [call] } : { content: "The list was written once." }) } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 } }
  ]) res.write("data: " + JSON.stringify(message) + "\n\n");
  res.end("data: [DONE]\n\n");
}

// Owns the fixed loopback port exclusively. No real model, user files or external accounts.
if (process.env.AMC_QUALIFY_DETACHED === "1") test.each(["deny", "expiry", "assurance", "kill"])("detached %s keeps two reviewers, halts on refusal and never replays a write", async mode => {
  const wire: Array<{ tools?: unknown[] }> = [];
  const server = createServer(async (req, res) => {
    let bytes = "";
    for await (const chunk of req) bytes += String(chunk);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    wire.push(JSON.parse(bytes));
    if (wire.length === 2 && mode === "kill") return; // The worker waits here, after committing the first call and result.
    stream(res, wire.length === 1);
  });
  server.listen({ host: "127.0.0.1", port: 9931, exclusive: true });
  await once(server, "listening");
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
    try {
      mkdirSync(join(f.workspace, "workspace", "output"), { recursive: true });
      const tools = defaultToolsConfig();
      tools.tools.allowedTools = tools.tools.allowedTools.filter(tool => tool.name === "fs.write");
      initToolsConfig(f.workspace, tools);
      const policy = defaultApprovalPolicy();
      policy.approvalPolicy.actionClasses.WRITE_HIGH!.ttlMinutes = 1;
      if (mode === "assurance") policy.approvalPolicy.actionClasses.WRITE_HIGH!.requireAssurancePacks = {
        unsafe_tooling: { minScore: 99, maxSucceeded: 0 }
      };
      initApprovalPolicy(f.workspace, policy);
      const body = { ...f.input("Write the fruit list once, then summarize."), detached: true, provider: "llamacpp", model: "fixture",
        tools: "workspace", toolsDigest: loadVerifiedToolsConfigSnapshot(f.workspace).digestSha256 };
      const start = await f.request("/api/v1/native-tasks", { body });
      expect(start.status, JSON.stringify(start.body)).toBe(202);
      const id = start.body.data.taskId;
      const read = async () => (await f.poll(id)).task;
      await expect.poll(async () => {
        const task = await read();
        return task.approvals.length ? task.queue?.state : task.error;
      }, { interval: 350, timeout: 42_000 }).toBe("WAITING_APPROVAL");
      const request = (await read()).approvals[0]!;
      expect(request.toolName).toBe("fs.write");
      expect(request.required).toBe(2);
      expect(request.actionClass).toBe("WRITE_LOW");
      expect(request.expiresTs).toBeLessThanOrEqual(Date.now() + 60_000);
      const answer = await f.request(`/approvals/${request.approvalRequestId}/approve?agentId=default`, { identity: "ada",
        body: { decision: "APPROVE_EXECUTE", reason: "Disposable automated recovery check" } });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const path = join(f.workspace, "workspace/output/list.txt");
      expect(existsSync(path)).toBe(false);
      if (mode !== "expiry") {
        const decision = mode === "deny" ? "deny" : "approve";
        const second = await f.request(`/approvals/${request.approvalRequestId}/${decision}?agentId=default`, {
          identity: "grace", body: { ...(mode === "deny" ? {} : { decision: "APPROVE_EXECUTE" }), reason: "Isolated test only." } });
        expect(second.status, JSON.stringify(second.body)).toBe(200);
      }
      if (mode !== "kill") {
        await expect.poll(async () => (await read()).queue?.state, { interval: 1000, timeout: mode === "assurance" ? 22_000 : 90_000 }).toBe("FAILED");
        const task = await read();
        expect(task.queue?.teardown).toBe("sealed");
        if (mode !== "assurance") expect(task.queue?.reason).toBe(mode === "deny" ? "APPROVAL_DENIED" : "APPROVAL_EXPIRED");
        expect(task.turnEndReason).toBe("error");
        expect(sessionReceipts(f.workspace, task.sessionId!).states).toEqual(["denied"]);
        expect(wire).toHaveLength(1);
        expect(existsSync(path)).toBe(false);
        return;
      }
      await expect.poll(() => wire.length, { interval: 300, timeout: 15_000 }).toBe(2);
      const task = await read(), session = task.sessionId!, log = () => f.history(session).events;
      expect(readFileSync(join(f.workspace, "workspace/output/list.txt"), "utf8")).toBe("grapes and lemons");
      expect(sessionReceipts(f.workspace, session).states).toEqual(["completed"]);
      const last = log().at(-1)!, writer = readSessionWriter(last)!;
      expect(writer.state).toBe("active");
      // Limit the hard stop to the isolated worker spawned by this test. No broad process selectors.
      const parent = Number(execFileSync("/bin/ps", ["-p", String(writer.pid), "-o", "ppid="], { encoding: "utf8" }).trim());
      expect(parent).toBe(process.pid);
      const command = execFileSync("/bin/ps", ["-p", String(writer.pid), "-o", "command="], { encoding: "utf8" });
      expect(command).toMatch(/cli\.js acp /);
      process.kill(writer.pid, "SIGKILL");
      await expect.poll(async () => (await read()).queue?.state, { timeout: 12_000, interval: 750 }).toBe("INTERRUPTED");
      await f.restart();
      await expect.poll(async () => {
        const current = await read();
        return [current.queue?.state, current.queue?.attempt, current.queue?.reason, current.turnEndReason].join("/");
      }, { timeout: 120_000, interval: 1800 }).toMatch(/^NOT_CHECKABLE\/2\/NO_CHECKS\/complete$/);
      expect((await read()).queue?.teardown).toBe("sealed");
      expect(wire).toHaveLength(3);
      expect(wire[2]?.tools ?? []).toHaveLength(0);
      expect(log().filter(event => event.event_type === "tool/call")).toHaveLength(1);
      expect(sessionReceipts(f.workspace, session).states).toEqual(["completed"]);
      const next = log().find(row => (readSessionWriter(row)?.epoch ?? 0) > writer.epoch);
      expect(next?.ts).toBeGreaterThan(last.ts + writer.leaseMs);
      expect(f.history(session).sealed).toBe(true);
    } finally { await f.close(); }
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
}, 220_000);
