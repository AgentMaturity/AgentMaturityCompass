import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveRequestsFromEvents } from "../src/llm/request/deriveRequest.js";
import { readLoopInboxMeta } from "../src/session/loopEventMeta.js";
import { TurnSteering } from "../src/agent/steering.js";
import { resumeSession } from "../src/session/sessionResume.js";
import type { SessionService } from "../src/session/sessionService.js";
import { DEFAULT_SESSION_LEASE_MS } from "../src/session/sessionOwnership.js";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { DEFAULT_AGENT_LOOP_CONFIG } from "../src/agent/loopTypes.js";
import { DEFAULT_RETRY_RUNTIME } from "../src/agent/requestRetry.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { promptHookRefusal } from "../src/extensions/nativeCommandHooks.js";
import { hookRunRow } from "../src/extensions/nativeCommandHookEvidence.js";
import { FixedCredentials, loopHarness, ok, scriptedAdapter, silentTransport, StubToolSeam, textStep, toolStep, type LoopHarness, type LoopHarnessOptions } from "./helpers/agentLoopHarness.js";

vi.mock("../src/extensions/nativeCommandHooks.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/extensions/nativeCommandHooks.js")>(),
  promptHookRefusal: vi.fn(async () => undefined)
}));

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const owner = { surface: "sdk", principalRef: "client:owner" } as const;
const open: LoopHarness[] = [];
beforeEach(() => { for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  for (const harness of open.splice(0)) {
    harness.finish();
    rmSync(harness.dir, { recursive: true, force: true });
  }
});

async function duringTool(maxStepsPerTurn = 2, options: Partial<LoopHarnessOptions> = {}, toolContext?: string) {
  const started = deferred<void>(), done = deferred<void>();
  const tools = new StubToolSeam({ spin: async () => { started.resolve(); await done.promise; return ok("done", toolContext === undefined ? {} : { additionalContext: [toolContext] }); } });
  const harness = loopHarness({ tools, steeringOwner: owner, config: { maxStepsPerTurn },
    scripts: [toolStep("call-1", "spin", "{}"), textStep("finished")], ...options });
  open.push(harness);
  harness.driver.followup("Start");
  await started.promise;
  return { harness, finishTool: done.resolve, driver: harness.driver };
}

const dispositions = (harness: LoopHarness) => harness.events().flatMap(row => {
  const steering = row.event_type === "loop/inbox" ? readLoopInboxMeta(row.meta_json)?.steering : undefined;
  return steering?.disposition ? [steering.disposition] : [];
});
const requestTurns = (harness: LoopHarness) => harness.events().filter(row => row.event_type === "request/header")
  .map(row => extractEnvelope(row.meta_json)?.turn);
const refusals = (harness: LoopHarness) => harness.events().filter(row => row.event_type === "audit")
  .map(row => ({ row, meta: JSON.parse(row.meta_json) })).filter(({ meta }) => meta.auditType === "NATIVE_STEERING_REFUSED");

function resumedDriver(service: SessionService, systemPromptEventId: string): AgentDriver {
  const registry = new AdapterRegistry();
  registry.register({ providerId: "anthropic", adapter: scriptedAdapter([textStep("Recovered")]), baseUrl: "https://api.anthropic.invalid",
    credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: ["claude-loop-test"] });
  return new AgentDriver({ session: service, llm: new LlmRuntime({ session: service, registry, credentials: new FixedCredentials(), transport: silentTransport }),
    tools: new StubToolSeam({}), route: { providerId: "anthropic", model: "claude-loop-test", params: { max_tokens: 256 } }, systemPromptEventId });
}

function writeEarlySteeringFormat(service: SessionService): void {
  const loop = service.recordLoopEvent.bind(service), user = service.recordUserMessage.bind(service);
  vi.spyOn(service, "recordLoopEvent").mockImplementation(record => {
    if (record.kind !== "inbox" || record.steering === undefined) return loop(record);
    const { projection: _projection, ...steering } = record.steering;
    return loop({ ...record, steering });
  });
  vi.spyOn(service, "recordUserMessage").mockImplementation((text, provenance) => user(text, provenance));
}

async function checkTakeover(harness: LoopHarness, requestId?: string): Promise<void> {
  const { service, report } = resumeSession({ workspace: harness.dir, sessionId: harness.sessionId, agentId: "default", harnessVersion: "3.2.0",
    compositionDigest: "composition-digest", policyDigest: "policy-digest", staleAfterMs: 0,
    takeover: { reason: "fixture writer abandoned after its lease expired" },
    claimant: { pid: 2002, hostId: "steer-takeover", bootId: "new-boot", startedAt: Date.now() } });
  try {
    expect(report.recovery?.verdict).toBe("RECOVERED");
    const resumed = resumedDriver(service, harness.systemPromptEventId);
    expect(dispositions(harness)).toEqual([expect.objectContaining(requestId === undefined
      ? { status: "not-consumed", turn: 1, reason: "interrupted" }
      : { status: "consumed", turn: 1, requestEventId: requestId, repeatGuardReset: null })]);
    resumed.followup("Continue safely");
    await resumed.whenIdle();
    const requests = deriveRequestsFromEvents(harness.dir, harness.events());
    expect(requests.at(-1)?.status).toBe("reconstructed");
    const body = requests.at(-1)?.bytes?.toString("utf8");
    expect(body).toContain("Continue safely");
    expect(body?.includes("Turn one steering")).toBe(requestId !== undefined);
  } finally { service.close({ reason: "completed" }); }
  expect(verifyLedgerIntegrity(harness.dir).errors).toEqual([]);
}

describe("turn-owned steering", () => {
  it("includes text in a reconstructable request on the same turn and records the guard reset", async () => {
    const { harness, finishTool, driver } = await duringTool();
    let result;
    try { result = driver.steerOwned("Use the short listing.", owner); } finally { finishTool(); }
    expect(await result).toMatchObject({ status: "consumed", turn: 1 });
    await driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1, 1]);
    expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "consumed", turn: 1, repeatGuardReset: true })]);
    const requests = deriveRequestsFromEvents(harness.dir, harness.events());
    expect(requests.map(request => request.status)).toEqual(["reconstructed", "reconstructed"]);
    expect(requests.at(-1)?.bytes?.toString("utf8")).toContain("Use the short listing.");
  });

  it("expires when the original turn has no remaining model step", async () => {
    const { harness, finishTool, driver } = await duringTool(1);
    let result;
    try { result = driver.steerOwned("Expired text", owner); } finally { finishTool(); }
    expect(await result).toMatchObject({ status: "not-consumed", turn: 1, reason: "max_steps" });
    await driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1]);
    expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "not-consumed", turn: 1, reason: "max_steps" })]);
    await expect(driver.steerOwned("Idle guidance", owner)).resolves.toMatchObject({ status: "refused" });
    expect(refusals(harness)).toMatchObject([{ meta: { reasonClass: "no-active-turn", surface: "sdk" } }]);
    expect(driver.status).toBe("idle");
  });

  it("keeps the legacy carry into the next turn and records it", async () => {
    const { harness, finishTool, driver } = await duringTool(1);
    try { driver.steer("Legacy text"); } finally { finishTool(); }
    await driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1, 2]);
    expect(dispositions(harness)).toEqual([
      expect.objectContaining({ status: "carried", turn: 2 }),
      expect.objectContaining({ status: "consumed", turn: 2, repeatGuardReset: true })
    ]);
  });

  it("refuses a different owner and oversize text before prompt screening", async () => {
    const { harness, finishTool, driver } = await duringTool();
    const foreign = driver.steerOwned("Unrelated", { ...owner, principalRef: "another-session" });
    const oversized = driver.steerOwned("😀".repeat(4097), owner);
    await Promise.resolve();
    finishTool();
    expect((await Promise.all([foreign, oversized])).map(value => value.status)).toEqual(["refused", "refused"]);
    await driver.whenIdle();
    expect(promptHookRefusal).not.toHaveBeenCalled();
    expect(dispositions(harness)).toEqual([]);
    expect(refusals(harness)).toMatchObject([
      { meta: { reasonClass: "wrong-owner", surface: "sdk" } },
      { meta: { reasonClass: "oversize", surface: "sdk" } }
    ]);
    for (const { row } of refusals(harness)) {
      expect(row.writer_sig).not.toBe("unsigned");
      expect(row.meta_json).not.toMatch(/Unrelated|another-session|😀/);
    }
  });

  it("reserves exactly four steering slots including in-flight prompt hooks", async () => {
    const { harness, finishTool, driver } = await duringTool();
    const screen = deferred<undefined>();
    vi.mocked(promptHookRefusal).mockReturnValue(screen.promise);
    const submissions = ["😀".repeat(4096), "Second", "Third", "Fourth", "Fifth"].map(text => driver.steerOwned(text, owner));
    screen.resolve(undefined);
    await Promise.resolve();
    finishTool();
    expect((await Promise.all(submissions)).map(value => value.status)).toEqual(["consumed", "consumed", "consumed", "consumed", "refused"]);
    expect(promptHookRefusal).toHaveBeenCalledTimes(4);
    expect(dispositions(harness).map(value => value.status)).toEqual(Array(4).fill("consumed"));
    expect(refusals(harness)).toMatchObject([{ meta: { reasonClass: "turn-limit", surface: "sdk" } }]);
  });

  it("keeps legacy cancellation and records the queued steer as dropped", async () => {
    const { harness, finishTool, driver } = await duringTool();
    try {
      driver.steer("To be cancelled");
      driver.cancel({ kind: "user" });
    } finally { finishTool(); }
    await driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1]);
    expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "dropped", turn: 1, reason: "cancelled" })]);
  });

  it("drops a hook refusal and does not count it as a guard reset", async () => {
    const { harness, finishTool, driver } = await duringTool();
    vi.mocked(promptHookRefusal).mockResolvedValue({ kind: "denied", text: "fixture rejected /Users/someone/.amc/hooks.json" });
    const pending = driver.steerOwned("Refused text", owner);
    finishTool();
    await expect(pending).resolves.toMatchObject({ status: "refused", turn: 1, reason: "A prompt hook in this workspace refused the prompt before it was queued. Nothing was sent to the model." });
    // The hook's own words name local paths; the answer reaches remote hosts, so it never carries them.
    await driver.whenIdle();
    expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "refused", turn: 1, reason: "hook-denied" })]);
    expect(harness.events().filter(row => row.event_type === "user/message")).toHaveLength(1);
    expect(requestTurns(harness)).toEqual([1, 1]);
  });

  it("allows cancel with pending steering and refuses admission after the hook crosses the close boundary", async () => {
    const { harness, finishTool, driver } = await duringTool();
    const screen = deferred<undefined>();
    vi.mocked(promptHookRefusal).mockResolvedValueOnce(undefined).mockImplementationOnce(async ({ record }) => {
      await screen.promise;
      record?.(hookRunRow("UserPromptSubmit", null, { code: "ABORTED", decision: "deny" }, { fixture: "late-hook" }));
      return undefined;
    });
    let queued, inFlight;
    try {
      queued = driver.steerOwned("Pending", owner);
      await Promise.resolve();
      inFlight = driver.steerOwned("Still screening", owner);
      driver.cancel({ kind: "user" }, { keepInbox: true });
    } finally { finishTool(); }
    expect(await queued).toMatchObject({ status: "not-consumed", turn: 1, reason: "cancelled" });
    expect(await inFlight).toMatchObject({ status: "not-consumed", turn: 1, reason: "cancelled" });
    screen.resolve(undefined);
    await driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1]);
    expect(dispositions(harness).map(value => value.status)).toEqual(["not-consumed", "not-consumed"]);
    const audit = harness.events().find(row => row.event_type === "audit" && row.meta_json.includes("late-hook"));
    expect(extractEnvelope(audit?.meta_json ?? "")?.turn).toBe(1);
    expect(audit?.writer_sig).not.toBe("unsigned");
  });

  it("refuses agent-mode submissions and keeps tool additions as untrusted context", async () => {
    const toolContext = 'tool text posing as {"surface":"sdk","principalRef":"client:owner"}';
    const { harness, finishTool, driver } = await duringTool(2, {}, toolContext);
    try {
      vi.stubEnv("AMC_EVALUATED_AGENT", "test-agent");
      await expect(driver.steerOwned("Agent guidance", owner)).resolves.toMatchObject({ status: "refused" });
      expect(promptHookRefusal).not.toHaveBeenCalled();
    } finally { finishTool(); }
    await driver.whenIdle();
    expect(dispositions(harness)).toEqual([]);
    expect(refusals(harness)).toMatchObject([{ meta: { reasonClass: "agent-mode", surface: "sdk" } }]);
    const requests = deriveRequestsFromEvents(harness.dir, harness.events());
    expect(requests.at(-1)?.bytes?.toString("utf8")).toContain("context supplied by a tool");
    expect(requests.at(-1)?.bytes?.toString("utf8")).toContain("tool text posing as");
  });

  it("revalidates the same owner's authority after asynchronous hook screening", async () => {
    const { harness, finishTool, driver } = await duringTool();
    const screen = deferred<undefined>();
    vi.mocked(promptHookRefusal).mockReturnValue(screen.promise);
    let authorized = true;
    try {
      const pending = driver.steerOwned("Revoked guidance", owner, () => authorized);
      authorized = false;
      screen.resolve(undefined);
      expect(await pending).toMatchObject({ status: "refused", turn: 1 });
      expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "refused", turn: 1 })]);
    } finally { screen.resolve(undefined); finishTool(); }
    await driver.whenIdle();
    expect(harness.events().filter(row => row.event_type === "user/message")).toHaveLength(1);
  });

  it("retains the model route pin at a steered step for failover checks", () => {
    const harness = loopHarness({ scripts: [textStep("done")] });
    open.push(harness);
    const inbox = harness.driver.inbox, steering = new TurnSteering(harness.session, inbox, owner);
    const receipt = inbox.insert("next-step", "Guidance", "steer",
      { wake: false, demotedFrom: null, steering: { ...owner, targetTurn: 1 } });
    steering.projectedUser(receipt.messageId, receipt.eventId);
    const route = { providerId: "anthropic", model: "claude-loop-test", params: {} };
    const step = steering.bindRequest({ session: harness.session, llm: harness.llm, tools: harness.tools, route,
      systemPromptEventId: harness.systemPromptEventId, config: DEFAULT_AGENT_LOOP_CONFIG, retryRuntime: DEFAULT_RETRY_RUNTIME,
      acceptContext: () => {}, notify: () => {} }, () => {});
    expect(step.llm.pin?.(route)).toMatchObject({ providerId: route.providerId, model: route.model });
  });

  it("parses older inbox rows without steering metadata", () => {
    const old = { op: "insert", target: "next-step", start: 0, removedCount: 0, messageIds: ["legacy-1"],
      origin: "steer", outcome: null, wake: true, demotedFrom: null };
    expect(readLoopInboxMeta(JSON.stringify(old))).toEqual({
      op: "insert", target: "next-step", start: 0, removedCount: 0, messageIds: ["legacy-1"], origin: "steer"
    });
  });

  it("bounds refusals and reports the suppressed count at close", async () => {
    const harness = loopHarness({ scripts: [], steeringOwner: owner });
    open.push(harness);
    for (let attempt = 0; attempt < 15; attempt++) {
      await expect(harness.driver.steerOwned(`private ${attempt}`, owner)).resolves.toMatchObject({ status: "refused" });
    }
    harness.finish();
    expect(refusals(harness)).toHaveLength(11);
    expect(refusals(harness).filter(({ meta }) => meta.furtherRefusalsNotRecordedIndividually)).toHaveLength(1);
    expect(refusals(harness).some(({ row }) => row.meta_json.includes("private"))).toBe(false);
    expect(JSON.parse(harness.events().at(-1)!.meta_json)).toMatchObject({ steeringRefusalsSuppressed: 5 });
  });

  it("keeps the session-wide refusal limit across a writer release", async () => {
    const harness = loopHarness({ scripts: [], steeringOwner: owner });
    open.push(harness);
    for (let attempt = 0; attempt < 12; attempt++) await harness.driver.steerOwned("Before release", owner);
    harness.session.releaseWithoutClosing();
    harness.abandon();
    const { service } = resumeSession({ workspace: harness.dir, sessionId: harness.sessionId, agentId: "default", harnessVersion: "3.2.0",
      compositionDigest: "composition-digest", policyDigest: "policy-digest",
      claimant: { pid: process.pid, hostId: "released-steer-fixture", bootId: "fixture-boot", startedAt: Date.now() } });
    try {
      const driver = resumedDriver(service, harness.systemPromptEventId);
      await driver.steerOwned("After release", owner);
    } finally { service.close({ reason: "completed" }); }
    expect(refusals(harness)).toHaveLength(11);
    expect(JSON.parse(harness.events().at(-1)!.meta_json)).toMatchObject({ steeringRefusalsSuppressed: 3 });
  });

  it("explains unsigned refusal without appending purported signed evidence", async () => {
    const { harness, driver, finishTool } = await duringTool();
    try {
      vi.stubEnv("AMC_NO_SIGN", "1");
      await expect(driver.steerOwned("Private unsigned attempt", owner)).resolves.toMatchObject({ status: "refused", reason: expect.stringMatching(/cannot record.*signed/i) });
      expect(refusals(harness)).toEqual([]);
    } finally { vi.stubEnv("AMC_NO_SIGN", undefined); finishTool(); }
    await driver.whenIdle();
  });

  it("identifies a withdrawn legacy steer in signed evidence", async () => {
    const { harness, driver, finishTool } = await duringTool();
    try { expect(driver.withdraw(driver.steer("Withdraw me").messageId)).toBe(true); }
    finally { finishTool(); }
    await driver.whenIdle();
    expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "dropped", reason: "withdrawn" })]);
  });

  it.each([
    ["claimed", false], ["projected", false], ["requested", false], ["projected", true], ["requested", true]
  ] as const)("settles a %s steer after a lapsed-lease takeover (early format = %s)", async (boundary, earlyFormat) => {
    const reached = deferred<void>();
    const halted = new Promise<never>(() => {});
    let heldTransport = false;
    const { harness, driver, finishTool } = await duringTool(2, {
      hooks: boundary !== "claimed" ? {} : { preStep: async (input, next) => {
        if (input.step !== 2) return next();
        reached.resolve();
        return halted;
      } },
      transport: async request => {
        if (heldTransport) { reached.resolve(); return halted; }
        return silentTransport(request);
      }
    });
    if (boundary === "requested") {
      vi.spyOn(driver.inbox, "recordSteering").mockImplementationOnce(() => {});
      heldTransport = true;
    }
    if (boundary === "projected") Object.assign(harness.tools, { prepareStep: async ({ step }: { step: number }) => {
      if (step !== 2) return () => {};
      reached.resolve();
      return halted;
    } });
    if (earlyFormat) writeEarlySteeringFormat(harness.session);
    void driver.steerOwned("Turn one steering", owner);
    finishTool();
    await reached.promise;
    const crashed = harness.events();
    expect(crashed.some(row => row.event_type === "loop/inbox" && readLoopInboxMeta(row.meta_json)?.op === "claim" && extractEnvelope(row.meta_json)?.turn === 1)).toBe(true);
    expect(crashed.filter(row => row.event_type === "user/message")).toHaveLength(boundary === "claimed" ? 1 : 2);
    expect(dispositions(harness)).toEqual([]);
    const requestId = crashed.filter(row => row.event_type === "request/header").at(1)?.id;
    expect(Boolean(requestId)).toBe(boundary === "requested");
    harness.abandon();
    harness.session.simulateCrash();
    const clock = vi.spyOn(Date, "now").mockReturnValue(crashed.at(-1)!.ts + 3 * DEFAULT_SESSION_LEASE_MS);
    try { await checkTakeover(harness, requestId); } finally { clock.mockRestore(); }
  });

  it("after a takeover, expires an owned steer left queued beside a legacy steer and keeps the legacy one queued", async () => {
    const { harness, driver } = await duringTool();
    void driver.steerOwned("Owned steering", owner);
    driver.steer("Legacy steering");
    // The owned steer is screened by its prompt hook before it is queued: wait for its signed insert.
    await vi.waitFor(() => expect(harness.events().some(row => row.event_type === "loop/inbox"
      && readLoopInboxMeta(row.meta_json)?.steering?.surface === "sdk")).toBe(true));
    const crashed = harness.events();
    harness.abandon();
    harness.session.simulateCrash();
    const clock = vi.spyOn(Date, "now").mockReturnValue(crashed.at(-1)!.ts + 3 * DEFAULT_SESSION_LEASE_MS);
    let service: SessionService | undefined;
    try {
      ({ service } = resumeSession({ workspace: harness.dir, sessionId: harness.sessionId, agentId: "default", harnessVersion: "3.2.0",
        compositionDigest: "composition-digest", policyDigest: "policy-digest", staleAfterMs: 0,
        takeover: { reason: "fixture writer abandoned after its lease expired" },
        claimant: { pid: 2003, hostId: "steer-takeover", bootId: "new-boot", startedAt: Date.now() } }));
      const resumed = resumedDriver(service, harness.systemPromptEventId);
      expect(dispositions(harness)).toEqual([expect.objectContaining({ status: "not-consumed", turn: 1, reason: "interrupted" })]);
      expect(resumed.inbox.nextStep.map(message => message.text)).toEqual(["Legacy steering"]);
    } finally { clock.mockRestore(); service?.close({ reason: "completed" }); }
  });

  it("does not add a model step when the current request is the last one", async () => {
    const entered = deferred<void>(), release = deferred<void>();
    const harness = loopHarness({ steeringOwner: owner, scripts: [async function* () {
      entered.resolve();
      await release.promise;
      yield* textStep("All done");
    }] });
    open.push(harness);
    harness.driver.followup("Start");
    await entered.promise;
    const result = harness.driver.steerOwned("Late guidance", owner);
    release.resolve();
    expect(await result).toMatchObject({ status: "not-consumed", turn: 1, reason: "complete" });
    await harness.driver.whenIdle();
    expect(requestTurns(harness)).toEqual([1]);
  });

  it("does not reset a repeat guard when a pre-step hook omits a claimed steer", async () => {
    const { harness, finishTool, driver } = await duringTool(4, {
      scripts: [toolStep("call-1", "spin", "{}"), toolStep("call-2", "spin", "{}")],
      runLimits: { limits: { repeatedCalls: 2 } },
      hooks: { preStep: async (_input, next) => {
        const decision = await next();
        return decision.kind === "enter" ? { ...decision, messages: decision.messages.filter(message => message.origin !== "steer") } : decision;
      } }
    });
    const result = driver.steerOwned("Unused guidance", owner);
    finishTool();
    expect(await result).toMatchObject({ status: "not-consumed", turn: 1, reason: "cancelled" });
    await driver.whenIdle();
    expect(harness.tools.calls).toHaveLength(1);
    expect(driver.turnGuardEnding).toMatchObject({ condition: "repeated-call", bound: 2 });
  });

  it("removes unconsumed materialized text before a later prompt can see it", async () => {
    const started = deferred<void>(), released = deferred<void>();
    const tools = Object.assign(new StubToolSeam({ spin: async () => {
      started.resolve();
      await released.promise;
      return ok("done");
    } }), { prepareStep: ({ turn, step }: { turn: number; step: number }) => {
      if (turn === 1 && step === 2) throw new Error("fixture denies request preparation");
    } });
    const harness = loopHarness({ tools, steeringOwner: owner, scripts: [toolStep("call-1", "spin", "{}"), textStep("Independent prompt")] });
    open.push(harness);
    harness.driver.followup("Start");
    await started.promise;
    const result = harness.driver.steerOwned("Only for turn one.", owner);
    released.resolve();
    expect(await result).toMatchObject({ status: "not-consumed", turn: 1, reason: "error" });
    await harness.driver.whenIdle();
    harness.driver.followup("Next prompt");
    await harness.driver.whenIdle();
    const requests = deriveRequestsFromEvents(harness.dir, harness.events());
    expect(requestTurns(harness)).toEqual([1, 2]);
    expect(requests.at(-1)?.status).toBe("reconstructed");
    expect(requests.at(-1)?.bytes?.toString("utf8")).not.toContain("Only for turn one.");
  });
});
