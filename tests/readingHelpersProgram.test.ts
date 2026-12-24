/** Helpers from the page's choice to their own record: the real service and the real program of a chat, with AMC's stand-in AI. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { openLedger } from "../src/ledger/ledger.js";
import type { NativeTaskActor, NativeTaskService } from "../src/studio/nativeTaskTypes.js";
import { initWorkspace } from "../src/workspace.js";

let create: typeof import("../src/studio/nativeTaskService.js").createNativeTaskService;
beforeAll(async () => {
  create = (await import(pathToFileURL(resolve("dist/studio/nativeTaskService.js")).href) as typeof import("../src/studio/nativeTaskService.js")).createNativeTaskService;
}, 60_000);
let workspace: string, home: string, service: NativeTaskService;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "studio-helpers-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "studio-helpers-home-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
});
afterEach(async () => {
  await service?.close();
  for (const root of [workspace, home]) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

// The stand-in AI does what the last message tells it, in a helper too.
const call = (tool: string, args: object): string => JSON.stringify({ tool, arguments: args });
const LOOK = call("delegate", { runAs: "looker", goal: call("fs.read", { path: "in.txt" }) });

test("a chat with the switch on sends out a helper that reads; a chat without it cannot", async () => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", startingRules: true });
  const { owner } = initUsersConfig({ workspace, username: "owner", password: randomUUID() });
  initApprovalPolicy(workspace);
  writeFileSync(join(workspace, "in.txt"), "forty boxes of gloves");
  const actor: NativeTaskActor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false, pageChat: true };
  service = create({ workspace, credentialsHome: home, credentialsFile: join(home, ".credentials.yaml"),
    environment: { HOME: home, PATH: process.env.PATH, AMC_TRUST_WORKSPACE: "1", AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });
  const { scope } = await service.configuration(actor);
  const steps = async (settings?: Record<string, boolean | number>): Promise<string> => {
    const { taskId } = await service.start(actor, { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "workspace", toolsDigest: scope.digest!, prompt: LOOK, ...(settings && { settings }) });
    await expect.poll(() => service.poll(actor, taskId).task, { timeout: 30_000, interval: 150 }).toMatchObject({ state: "idle", error: null });
    return JSON.stringify(service.poll(actor, taskId).events.filter(event => event.kind === "tool-update"));
  };
  expect(await steps({ "chat.helpers": true })).toContain("reply of delegate looker");
  const ledger = openLedger(workspace, { readonly: true });
  const readers = new Set(ledger.getAllEvents().filter(row => row.event_type === "tool/result" && row.meta_json.includes("\"OK\"")).map(row => row.session_id));
  ledger.close();
  expect(readers.size).toBe(2); // the chat and its helper, each in its own record
  expect(await steps()).not.toContain("reply of delegate");
}, 120_000);
