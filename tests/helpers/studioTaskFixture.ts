import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { lockVault } from "../../src/vault/vault.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { EvidenceEvent } from "../../src/types.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskStart, NativeTaskView } from "../../src/studio/nativeTaskTypes.js";

export type StudioFactory = typeof import("../../src/studio/nativeTaskService.js").createNativeTaskService;
export const actor: NativeTaskActor = { principalId: "studio-test:owner", agentId: "default", demo: true };
export const pass: string = "synthetic-studio-service-vault";

interface StudioFixture {
  start(options: Parameters<StudioFactory>[0], factory?: StudioFactory): NativeTaskService;
  rows(sessionId?: string | null): EvidenceEvent[];
}

/** Each service in a case shares its workspace and operator home, including after Studio restarts. */
export function useStudioTasks(ready: (workspace: string, home: string) => void): StudioFixture {
  let createService: StudioFactory;
  beforeAll(async () => {
    const file = resolve("dist/studio/nativeTaskService.js");
    if (!existsSync(file)) throw new Error("Build the coordinated candidate before native Studio process tests.");
    const built = await import(pathToFileURL(file).href) as typeof import("../../src/studio/nativeTaskService.js");
    createService = built.createNativeTaskService;
  }, 60_000); // importing the built module can outlast the 10 s default on a loaded host
  let root: string, credentialHome: string, prior: string | undefined;
  const services: NativeTaskService[] = [];
  beforeEach(() => {
    prior = process.env.AMC_VAULT_PASSPHRASE; process.env.AMC_VAULT_PASSPHRASE = pass;
    root = mkdtempSync(join(tmpdir(), "amc-studio-service-"));
    // The operator home (also HOME, so ~/.amc/control-checkpoints) stays OUTSIDE the
    // governed workspace, as an installed operator's does (P0-57).
    credentialHome = mkdtempSync(join(tmpdir(), "amc-studio-operator-home-"));
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    ready(root, credentialHome);
  }, 60_000);
  afterEach(async () => {
    const outcomes = await Promise.allSettled(services.splice(0).map(service => service.close()));
    lockVault(root); rmSync(root, { recursive: true, force: true }); rmSync(credentialHome, { recursive: true, force: true });
    if (prior === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = prior;
    expect(outcomes.filter(outcome => outcome.status === "rejected")).toEqual([]);
  }, 60_000);

  function start(options: Parameters<StudioFactory>[0], factory = createService): NativeTaskService {
    const service = factory(options);
    services.push(service);
    return service;
  }
  function rows(sessionId?: string | null) {
    const ledger = openLedger(root, { readonly: true });
    try { return ledger.getAllEvents().filter(row => !sessionId || row.session_id === sessionId); } finally { ledger.close(); }
  }
  return { start, rows };
}

export function input(prompt = "Record this synthetic native Studio turn."): NativeTaskStart {
  return { agentId: "default", clientRequestId: randomUUID(), provider: "stub", tools: "none", prompt, maxSteps: 2, maxTokens: 64 };
}

export async function idle(s: NativeTaskService, id: string, who = actor, waitMs = 25_000): Promise<NativeTaskView> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const current = s.poll(who, id).task;
    if (current.state === "idle" || current.state === "failed") { expect(current.error).toBeNull(); expect(current.state).toBe("idle"); return current; }
    if (Date.now() >= deadline) throw new Error("Native Studio task did not settle before the fixture deadline.");
    await new Promise(done => setTimeout(done, 50));
  }
}
