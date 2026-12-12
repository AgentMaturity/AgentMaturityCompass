import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest, workspaceHarnessDigest, type HarnessRecord } from "../harness/harnessRecord.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { runSettingsOf } from "../harness/harnessSettings.js";
import { readWorkspaceHarness } from "../harness/harnessWorkspace.js";
import { nativeToolDefinition } from "../tools/builtin/nativeToolSchemas.js";
import type { LlmCallSpec } from "../llm/adapter/llmRuntime.js";
import type { ToolSchema } from "../llm/request/requestSpec.js";
import { resolveRetryPolicy } from "../llm/retryPolicy.js";
import { DEFAULT_REQUEST_ENCODERS } from "../llm/request/deriveRequest.js";
import { sessionHistoryRule } from "../session/historyRule.js";
import { readLoopRetryMeta } from "../session/loopEventMeta.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { SessionHistoryRefused, type SessionEventHistory } from "../session/sessionEventHistory.js";
import { isEncryptedField } from "../ledger/encryption/ledgerCipher.js";
import { readDataKeyFile } from "../ledger/encryption/dataKeys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { defaultOpsPolicy, opsPolicySchema, verifyOpsPolicyBytes } from "../ops/policy.js";
import { unlockWithPassphraseFile } from "../vault/passphraseFile.js";
import { withReplaySource } from "./replaySourceSnapshot.js";
import { SessionService } from "../session/sessionService.js";
import { writeSessionReplayReceipt, type SessionReplayReceipt } from "../session/sessionReplayReceipt.js";
import { AgentDriver } from "./agentDriver.js";
import { NO_HOOKS } from "./loopTypes.js";
import { NATIVE_BUILTIN_CAPABILITIES } from "./nativeToolCapabilities.js";
import { recordedReplayModel, type RecordedReplayResponse } from "./recordedReplayModel.js";
import { firstRetryDifference, type RecordedFailedAttempt } from "./recordedReplayRetry.js";
import { isFullCaptureCommitment, type FullCaptureStatus } from "./recordedReplaySpill.js";
import { readRecordedReplayTape, replayArgsDigest, replayStepEndingDigest, ReplayUnavailable, type RecordedReplayStep } from "./recordedReplayTape.js";
import type { AgentToolSeam, ToolCallRequest, ToolCallOutcome } from "./toolSeam.js";

interface ReplayOptions {
  readonly workspace: string;
  readonly sessionId: string;
  readonly replayWorkspace: string;
  readonly expectedMonitorFingerprint?: string;
  readonly allowSelfReported?: boolean;
  readonly trustLists?: readonly string[];
  readonly trustRoots?: readonly string[];
  /** HL-20: receives each kept shell capture as the verified tape read found it (not part of the signed receipt). */
  readonly onFullCaptures?: (captures: readonly { readonly callId: string; readonly status: FullCaptureStatus }[]) => void;
}

type Divergence = NonNullable<SessionReplayReceipt["divergence"]>;
type ReplayTape = ReturnType<typeof readRecordedReplayTape>;
const REPLAY_AGENT = "recorded-replay";
const REPLAY_COMPOSITION = sha256Hex("amc-native-recorded-replay-v2");

class ReplayDivergence extends Error {
  constructor(readonly reason: string, readonly finding: Divergence) { super(reason); }
}

export class ReplayDestinationRefused extends Error {}

function checkTargetFiles(root: string): void {
  const pending = [join(root, ".amc")];
  let count = 0;
  while (pending.length) {
    const directory = opendirSync(pending.pop()!);
    try {
      for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
        if (++count > 50_000) throw new Error("Replay workspace contains too many state files.");
        const path = join(directory.path, entry.name);
        const stat = lstatSync(path);
        if (stat.isDirectory()) pending.push(path);
        else if (!stat.isFile() || stat.nlink !== 1) throw new Error("Replay workspace state must use regular, unlinked files.");
      }
    } finally { directory.closeSync(); }
  }
}

function admitTarget(root: string): void {
  const amc = lstatSync(join(root, ".amc"), { throwIfNoEntry: false });
  const db = amc?.isDirectory() ? lstatSync(join(root, ".amc", "evidence.sqlite"), { throwIfNoEntry: false }) : null;
  if (!db?.isFile() || db.nlink !== 1) throw new ReplayDestinationRefused("The replay workspace is not an initialized AMC SQLite workspace.");
  const marker = readContainedOrNull(root, ".amc/session-store.json", 4096);
  if ((marker && JSON.parse(marker.toString("utf8")).backend !== "sqlite") ||
      (process.env.AMC_SESSION_STORE !== undefined && process.env.AMC_SESSION_STORE !== "sqlite")) {
    throw new ReplayDestinationRefused("Choose an initialized AMC SQLite replay workspace.");
  }
  if (process.env.AMC_NO_SIGN === "1") throw new ReplayDestinationRefused("Replay requires a signed destination workspace.");
  checkTargetFiles(root);
  if (boundProviderKey(root, "ledger-row") !== null) {
    throw new ReplayDestinationRefused("Recorded replay requires a local destination ledger signing key.");
  }
}

function encryptionPolicy(workspace: string) {
  const body = readContainedOrNull(workspace, ".amc/ops-policy.yaml", 64 * 1024);
  if (body === null) return defaultOpsPolicy().opsPolicy.encryption;
  const signature = readContainedOrNull(workspace, ".amc/ops-policy.yaml.sig", 64 * 1024);
  if (!verifyOpsPolicyBytes(workspace, body, signature).valid) {
    throw new ReplayDestinationRefused("An operations policy did not verify. Check the source and replay workspace policies.");
  }
  return opsPolicySchema.parse(YAML.parse(body.toString("utf8"))).opsPolicy.encryption;
}

function requireEquivalentEncryption(history: SessionEventHistory, source: ReturnType<typeof encryptionPolicy>, workspace: string): void {
  const target = encryptionPolicy(workspace);
  const inlineEncrypted = history.events.some(row => isEncryptedField(row.payload_inline) || isEncryptedField(row.canonical_payload_inline));
  const blobEncrypted = history.events.some(row => (row.canonical_payload_path ?? row.payload_path)?.endsWith(".blob"));
  const encryptedLedger = source.ledgerEncryptionEnabled || inlineEncrypted;
  // SQLite session rows put every nonempty replay payload in the destination's blob store.
  if ((encryptedLedger && !target.ledgerEncryptionEnabled) ||
      ((encryptedLedger || source.blobEncryptionEnabled || blobEncrypted) && !target.blobEncryptionEnabled)) {
    throw new ReplayDestinationRefused("Initialise the replay workspace with encryption at least as strong as the source.");
  }
  if (target.ledgerEncryptionEnabled) {
    const keyFile = readDataKeyFile(workspace, true);
    const active = keyFile?.keys.find(key => key.keyVersion === keyFile.activeVersion);
    if (active?.providerId !== "file") {
      throw new ReplayDestinationRefused("Initialise the replay workspace with a local ledger encryption key.");
    }
  }
}

const REPLAY_HARNESS_COMPONENTS = new Set(["amcVersion", "model", "providerParams", "planMode", "turnGuards"]);

function compareReplayHarness(workspace: string, original: HarnessRecord | null, tape: ReplayTape | null, config: { maxStepsPerTurn: number } | null):
  Pick<SessionReplayReceipt, "replayHarness" | "harnessDifferences"> {
  if (!original?.run || tape === null || config === null) return { replayHarness: null, harnessDifferences: [] };
  const target = readWorkspaceHarness(workspace, REPLAY_AGENT);
  const recorded = original.run;
  const { providerId, model, params } = tape.steps[0]!.header;
  // The header's params carry the route's cache retention (llmRuntime adds it); the recorded run hashed the route params.
  const routeParams = Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => key !== "cacheRetention"));
  const providerParams = sha256Hex(canonicalize({ domain: "amc.harness/provider-params/v1", providerId, model, params: routeParams }));
  const run = { model: { providerId, model }, providerParams, systemPrompt: recorded.systemPrompt,
    offeredTools: recorded.offeredTools, fallbackRoutes: [], loopSettings: sha256Hex(canonicalize(config)),
    composition: REPLAY_COMPOSITION, settings: runSettingsOf({ verifyOnStop: false }, { toolMode: "recorded", tools: "recorded" }) };
  const replay = buildHarnessRecord({ agentId: REPLAY_AGENT, workspace: target.workspace, run });
  return { replayHarness: harnessDigest(replay),
    harnessDifferences: diffHarnessRecords(original, replay).changed.filter(part => REPLAY_HARNESS_COMPONENTS.has(part)) };
}

/**
 * HP-43: the parts of the recorded composition this build cannot reproduce, by name. Model, provider settings, plan
 * mode, turn guards and AMC version come from comparing every recorded run record with the offline replay record; the
 * history rule and the request encoder come from the recorded request headers. Any part refuses the replay before the
 * loop runs. Composition inputs recorded only inside the composition digest (adapter, base URL, plugins, approval gate,
 * composition sources) cannot be recomputed offline and are named as unchecked in the guide, never claimed.
 */
function compositionDifferences(workspace: string, tape: ReplayTape, config: { maxStepsPerTurn: number }): string[] {
  const parts = new Set<string>();
  const records = new Map(tape.steps.map(step => [step.harnessDigest, step.harness]));
  for (const record of records.values()) compareReplayHarness(workspace, record, tape, config).harnessDifferences?.forEach(part => parts.add(part));
  if ((tape.steps[0]!.header.historyRule ?? 1) !== sessionHistoryRule([])) parts.add("historyRule");
  const headers = tape.steps.flatMap(step => [step.header, ...step.failures.map(failure => failure.header)]);
  if (headers.some(header => DEFAULT_REQUEST_ENCODERS.get(header.encoderId, header.encoderVersion) === null)) parts.add("encoder");
  return [...parts];
}

function safeAgentId(agentId: string): boolean {
  return /^[A-Za-z0-9_.-]{1,120}$/.test(agentId) && agentId !== ".." && agentId !== ".";
}

type InertTool = Pick<NonNullable<ReturnType<typeof nativeToolDefinition>>, "description" | "actionClass">;

interface SourceHarnessSnapshot {
  readonly record: HarnessRecord;
  readonly digest: string;
  readonly tools: ReadonlyMap<string, InertTool>;
}

function captureSourceHarness(workspace: string, tape: ReplayTape): SourceHarnessSnapshot {
  const agentId = tape.steps[0]!.harness.agentId;
  if (!safeAgentId(agentId)) throw new ReplayUnavailable("unreadable-harness");
  const current = readWorkspaceHarness(workspace, agentId);
  if (current.context.unreadable.length > 0) throw new ReplayUnavailable("unreadable-harness");
  const record = buildHarnessRecord({ agentId, workspace: current.workspace, run: null });
  const offered = new Set<string>();
  for (const step of tape.steps) {
    if (step.harness.run?.settings.tools === "workspace") for (const tool of step.schemas ?? []) offered.add(tool.name);
  }
  const tools = new Map<string, InertTool>();
  for (const { name } of NATIVE_BUILTIN_CAPABILITIES) {
    if (!offered.has(name)) continue;
    const definition = nativeToolDefinition(workspace, name);
    if (definition) tools.set(name, { description: definition.description, actionClass: definition.actionClass });
  }
  return { record, digest: workspaceHarnessDigest(record), tools };
}

class ReplayCursor {
  requests = 0;
  calls = 0;
  /** Recorded failed attempts given to the loop. */
  retries = 0;
  /** Steps entered. */
  consumed = 0;
  private fresh = false;
  private attempt = 0;
  currentHarness: string | null = null;
  sourceHarness: string | null = null;
  private active: RecordedReplayStep | undefined;
  private turn = 0;
  private step = 0;
  private toolIndex = 0;
  constructor(private readonly source: SourceHarnessSnapshot, private readonly steps: readonly RecordedReplayStep[]) {}

  enter(turn: number, step: number): void {
    this.turn = turn;
    this.step = step;
    this.fresh = true;
  }

  nextSchemas(): readonly ToolSchema[] | null {
    return this.steps[this.consumed]?.schemas ?? null;
  }

  private attemptOf(step: RecordedReplayStep): RecordedReplayStep | RecordedFailedAttempt {
    const failed = step.failures[this.attempt];
    if (failed === undefined) return step;
    this.retries += 1;
    return failed;
  }

  checkPending(): void {
    if (this.active && this.toolIndex !== this.active.tools.length) this.toolDifference(["callCount"], null, null);
  }

  next(spec: LlmCallSpec): RecordedReplayStep | RecordedFailedAttempt {
    if (!this.fresh) {
      // The loop asked the same step again: only after a recorded failure that it decided to retry.
      const active = this.active;
      if (!active || this.attempt >= active.failures.length) throw new ReplayDivergence("retry-changed", { step: active?.index ?? this.consumed,
        attempt: this.attempt + 1, kind: "retry", fields: ["attempt"], expected: null, actual: null });
      this.attempt += 1;
      return this.attemptOf(active);
    }
    this.fresh = false;
    this.checkPending();
    const step = this.steps[this.consumed];
    if (!step || step.turn !== this.turn || step.step !== this.step) throw new ReplayDivergence("loop-changed", { step: this.consumed + 1, kind: "loop",
      fields: ["stepCount"], expected: null, actual: null });
    this.sourceHarness = step.harnessDigest;
    this.currentHarness = this.source.digest;
    const diff = diffHarnessRecords(step.harness, this.source.record);
    if (diff.changed.length) throw new ReplayDivergence("harness-changed", { step: step.index, kind: "harness",
      fields: [...diff.changed], expected: workspaceHarnessDigest(step.harness), actual: this.currentHarness });
    if (spec.providerId !== step.header.providerId || spec.model !== step.header.model) throw new ReplayUnavailable("unsupported-history");
    if (step.harness.run?.settings.tools === "workspace") this.checkToolDescriptions(step);
    this.consumed += 1;
    this.active = step;
    this.toolIndex = 0;
    this.attempt = 0;
    return this.attemptOf(step);
  }

  actionClass(name: string): ReturnType<NonNullable<AgentToolSeam["actionClassOf"]>> {
    return this.active?.harness.run?.settings.tools === "workspace" ? this.source.tools.get(name)?.actionClass ?? null : null;
  }

  private checkToolDescriptions(step: RecordedReplayStep): void {
    for (const tool of step.schemas ?? []) {
      const definition = this.source.tools.get(tool.name);
      if (!definition || definition.description === tool.description) continue;
      throw new ReplayDivergence("harness-changed", { step: step.index, kind: "harness", fields: ["toolSchema"],
        expected: sha256Hex(tool.description), actual: sha256Hex(definition.description) });
    }
  }

  compare(recorded: Pick<RecordedReplayResponse, "header">, actual: string): void {
    const expected = recorded.header.requestDigest;
    if (expected !== actual) throw new ReplayDivergence("request-changed", { step: this.active?.index ?? this.consumed,
      ...(this.attempt > 0 || (this.active?.failures.length ?? 0) > 0 ? { attempt: this.attempt + 1 } : {}),
      kind: "model", fields: ["requestDigest"], expected, actual });
    this.requests += 1;
  }

  tool(request: ToolCallRequest): ToolCallOutcome {
    const expected = this.active?.tools[this.toolIndex];
    if (!this.active || !expected || request.turn !== this.active.turn || request.step !== this.active.step) {
      return this.toolDifference(["callCount"], null, null);
    }
    const actualArgs = replayArgsDigest(request.rawArguments);
    const fields = [request.callId === expected.id ? null : "callId", request.toolName === expected.name ? null : "toolName",
      actualArgs === expected.argsDigest ? null : "arguments"].filter(field => field !== null);
    if (fields.length) this.toolDifference(fields, sha256Hex(canonicalize([expected.id, expected.name, expected.argsDigest])),
      sha256Hex(canonicalize([request.callId, request.toolName, actualArgs])));
    if (expected.spill) this.toolDifference(expected.spill.fields, expected.spill.expected, expected.spill.actual);
    this.toolIndex += 1;
    this.calls += 1;
    return expected.result;
  }

  private toolDifference(fields: string[], expected: string | null, actual: string | null): never {
    throw new ReplayDivergence("tool-changed", { step: this.active?.index ?? this.consumed, kind: "tool", fields, expected, actual });
  }
}

function checkChild(session: SessionService, tape: ReplayTape, cursor: ReplayCursor): void {
  cursor.checkPending();
  const rows = session.readEvents();
  const endings = rows.filter(row => row.event_type === "turn/end");
  const stepEndings = rows.filter(row => row.event_type === "step/end");
  const results = rows.filter(row => row.event_type === "tool/result");
  const calls = tape.steps.flatMap(step => step.tools);
  if (endings.length !== tape.turns.length || endings.some(row => JSON.parse(row.meta_json).reason !== "complete")) {
    throw new ReplayDivergence("loop-changed", { step: Math.max(1, cursor.requests), kind: "loop", fields: ["turnEnding"], expected: null, actual: null });
  }
  const failures = tape.steps.reduce((sum, step) => sum + step.failures.length, 0);
  const count = (type: string) => rows.filter(row => row.event_type === type).length;
  if (cursor.consumed !== tape.steps.length || stepEndings.length !== tape.steps.length || count("step/start") !== tape.steps.length ||
      cursor.requests !== tape.steps.length + failures || cursor.retries !== failures || count("request/header") !== cursor.requests ||
      count("request/response") !== tape.steps.length || count("request/failure") !== failures || count("loop/retry") !== failures) {
    throw new ReplayDivergence("loop-changed", { step: cursor.consumed + 1, kind: "loop", fields: ["stepCount"], expected: null, actual: null });
  }
  for (const [i, row] of stepEndings.entries()) {
    const expected = tape.steps[i]!.endingDigest;
    const actual = replayStepEndingDigest(row);
    if (expected !== actual) throw new ReplayDivergence("loop-changed", { step: i + 1, kind: "loop",
      fields: ["turnEnding"], expected, actual });
  }
  if (results.length !== calls.length || results.some((row, i) => {
    const expected = calls[i]!;
    const meta = JSON.parse(row.meta_json);
    return row.payload_sha256 !== expected.resultSha || meta.outcome !== expected.result.outcome ||
      meta.toolCallId !== expected.id || meta.exitCode !== expected.result.exitCode ||
      meta.denied !== expected.result.denied || meta.timedOut !== expected.result.timedOut;
  })) {
    throw new ReplayDivergence("loop-changed", { step: Math.max(1, cursor.requests), kind: "loop", fields: ["toolResults"], expected: null, actual: null });
  }
}

/** Compare each retry decision this build took in the replay with the recorded one; the first difference names its attempt. */
function checkRetries(session: SessionService, tape: ReplayTape): void {
  const recorded = tape.steps.flatMap(step => step.failures.map(failure => ({ step: step.index, failure })));
  if (recorded.length === 0) return;
  const rows = session.readEvents();
  const policies = rows.filter(row => row.event_type === "request/failure").map(row => JSON.parse(row.meta_json).policy ?? null);
  const replayed = rows.filter(row => row.event_type === "loop/retry").map((row, i) => ({ retry: readLoopRetryMeta(row.meta_json), policy: policies[i] ?? null }));
  const difference = firstRetryDifference(resolveRetryPolicy(tape.retry, "replay.retry"), recorded.map(({ failure }) => failure), replayed);
  if (difference !== null) throw new ReplayDivergence("retry-changed", { step: recorded[difference.index]!.step, attempt: difference.attempt,
    kind: "retry", fields: difference.fields, expected: difference.expected, actual: difference.actual });
}

// Replay never waits: the recorded delay is checked, not taken. Jitter is centred; the check allows the policy's range.
const REPLAY_RETRY_RUNTIME = Object.freeze({ sleep: async () => undefined, random: () => 0.5 });

async function runTape(session: SessionService, tape: ReplayTape, cursor: ReplayCursor, config: { maxStepsPerTurn: number }): Promise<void> {
  const first = tape.steps[0]!.header;
  const llm = recordedReplayModel(session, spec => cursor.next(spec), (recorded, actual) => cursor.compare(recorded, actual), tape.retry);
  const prompt = session.recordSystemPrompt(tape.prompt);
  const tools: AgentToolSeam = { schemas: () => cursor.nextSchemas(), executionMode: () => "exclusive",
    actionClassOf: name => cursor.actionClass(name), execute: async request => cursor.tool(request) };
  let failure: unknown;
  const driver = new AgentDriver({
    session, llm, tools, route: { providerId: first.providerId, model: first.model, params: first.params },
    systemPromptEventId: prompt.eventId, verifyOnStop: false, config, retryRuntime: REPLAY_RETRY_RUNTIME,
    hooks: { ...NO_HOOKS, preStep: async (input, next) => {
      await next();
      const messages = tape.turns[input.turn - 1]?.[input.step - 1]?.messages ?? [];
      return { kind: "enter", messages: messages.map((text, i) => ({ messageId: `replay-${input.turn}-${input.step}-${i}`,
        text, origin: input.step === 1 && i === 0 ? "followup" : "inject" })) };
    }, notify: event => {
      if (event.kind === "step-start") cursor.enter(event.turn, event.step);
      if (event.kind === "turn-end" && event.ending.reason === "error") failure ??= event.ending.error;
    } }
  });
  let disposed = false;
  try {
    for (const turn of tape.turns) {
      driver.followup(turn[0]!.messages[0]!);
      await driver.whenIdle();
      if (failure) {
        checkRetries(session, tape);
        throw failure;
      }
      if (driver.status !== "idle") throw new ReplayUnavailable("incomplete-replay");
    }
    checkRetries(session, tape);
    checkChild(session, tape, cursor);
  } finally { disposed = await driver.dispose(); }
  if (!disposed) throw new ReplayUnavailable("incomplete-replay");
}

function outcome(error: unknown): Pick<SessionReplayReceipt, "result" | "divergence" | "reason"> {
  if (error instanceof ReplayDivergence) return { result: "diverged", divergence: error.finding, reason: error.reason };
  return { result: "cannot replay", divergence: null, reason: error instanceof ReplayUnavailable ? error.reason : "request-preparation" };
}

type ReplaySource = Parameters<Parameters<typeof withReplaySource>[1]>[0];

function prepareTape(source: ReplaySource) {
  const { history, verifiedStore } = source;
  try {
    const tape = readRecordedReplayTape(history.workspace, history.events, verifiedStore);
    return { tape, harness: captureSourceHarness(history.workspace, tape), failure: null };
  }
  catch (error) {
    if (error instanceof ReplayUnavailable && error.reason === "tampered-payload") {
      throw new SessionHistoryRefused("TAMPERED", "Source history verification failed for a recorded payload.");
    }
    return { tape: null, harness: null, failure: outcome(error) };
  }
}

function prepareSource(source: ReplaySource) {
  const { history, replayWorkspace, authority } = source;
  const encryption = encryptionPolicy(history.workspace);
  // Authenticate all required source payloads before opening a destination writer.
  return { history, replayWorkspace, authority, encryption, ...prepareTape(source) };
}

/** HL-20: kept captures as the verified tape read found them; without a tape (refused before it) none was checked. */
function fullCapturesOf(source: ReturnType<typeof prepareSource>) {
  if (source.tape !== null) return source.tape.steps.flatMap(step => step.fullCaptures);
  return source.history.events.filter(isFullCaptureCommitment)
    .map(row => ({ callId: String((JSON.parse(row.meta_json) as { callId?: unknown }).callId), status: "not checked" as FullCaptureStatus }));
}

async function replayVerifiedSource(source: ReturnType<typeof prepareSource>, sourceSessionId: string): Promise<SessionReplayReceipt> {
  const { history, replayWorkspace, authority, encryption, tape, harness, failure } = source;
  admitTarget(replayWorkspace);
  requireEquivalentEncryption(history, encryption, replayWorkspace);
  const config = tape === null ? null : { maxStepsPerTurn: Math.max(...tape.turns.map(turn => turn.length)) };
  unlockWithPassphraseFile(replayWorkspace);
  const session = new SessionService(replayWorkspace);
  try {
    session.open({ agentId: REPLAY_AGENT, harnessVersion: "2", compositionDigest: REPLAY_COMPOSITION,
      policyDigest: config === null ? REPLAY_COMPOSITION : sha256Hex(canonicalize(config)) });
    const cursor = tape === null || harness === null ? null : new ReplayCursor(harness, tape.steps);
    let status: Pick<SessionReplayReceipt, "result" | "divergence" | "reason">;
    let decisions = { approvals: 0, hooks: 0, subagents: 0, humanAnswers: 0 };
    const composition = tape === null || config === null ? [] : compositionDifferences(replayWorkspace, tape, config);
    if (tape === null || cursor === null || config === null) status = failure!;
    else if (composition.length > 0) status = { result: "cannot replay", divergence: null, reason: "composition-differs" };
    else {
      try {
        await runTape(session, tape, cursor, config);
        decisions = tape.decisions;
        const hasDecisions = Object.values(decisions).some(value => value > 0);
        status = { result: hasDecisions ? "reproduced (with recorded decisions)" : "reproduced", divergence: null, reason: null };
      } catch (error) { status = outcome(error); }
    }
    const harnesses = harnessRowsOf(history.events);
    const archived = cursor?.sourceHarness ? harnesses.find(row => row.harnessDigest === cursor.sourceHarness) : harnesses.at(-1);
    const receipt: SessionReplayReceipt = {
      ...status, ...compareReplayHarness(replayWorkspace, archived?.record ?? null, tape, config),
      ...(composition.length > 0 ? { harnessDifferences: composition } : {}), decisions,
      sessionId: session.sessionId, sourceSessionId, sourceHead: history.headEventHash, sourceStoreHead: history.storeHeadEventHash,
      sourceAuthority: authority, requests: cursor?.requests ?? 0, calls: cursor?.calls ?? 0,
      ...(cursor?.retries ? { retries: cursor.retries } : {}),
      sourceHarness: archived?.harnessDigest ?? null, currentHarness: cursor?.currentHarness ?? null
    };
    writeSessionReplayReceipt(session, receipt);
    session.close({ reason: status.result });
    return receipt;
  } catch (error) {
    session.disposeWithoutClosing();
    throw error;
  }
}

/** Re-execute the native loop in a separately initialized workspace. */
export async function replayNativeSession(input: ReplayOptions): Promise<SessionReplayReceipt> {
  const source = await withReplaySource(input, prepareSource);
  input.onFullCaptures?.(fullCapturesOf(source));
  return replayVerifiedSource(source, input.sessionId);
}
