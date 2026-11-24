import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest, workspaceHarnessDigest, type HarnessRecord } from "../harness/harnessRecord.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { runSettingsOf } from "../harness/harnessSettings.js";
import { readWorkspaceHarness } from "../harness/harnessWorkspace.js";
import { nativeToolDefinition } from "../tools/builtin/nativeToolSchemas.js";
import type { LlmCallSpec } from "../llm/adapter/llmRuntime.js";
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
import { recordedReplayModel, type RecordedReplayResponse } from "./recordedReplayModel.js";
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

function requireEquivalentEncryption(history: SessionEventHistory, workspace: string): void {
  const source = encryptionPolicy(history.workspace), target = encryptionPolicy(workspace);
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

function compareReplayHarness(workspace: string, original: HarnessRecord | null, config: { maxStepsPerTurn: number } | null):
  Pick<SessionReplayReceipt, "replayHarness" | "harnessDifferences"> {
  if (!original?.run || config === null) return { replayHarness: null, harnessDifferences: [] };
  const target = readWorkspaceHarness(workspace, REPLAY_AGENT);
  const recorded = original.run;
  const run = { model: recorded.model, providerParams: recorded.providerParams, systemPrompt: recorded.systemPrompt,
    offeredTools: recorded.offeredTools, fallbackRoutes: [], loopSettings: sha256Hex(canonicalize(config)),
    composition: REPLAY_COMPOSITION, settings: runSettingsOf({ verifyOnStop: false }, { toolMode: "recorded", tools: "recorded" }) };
  const replay = buildHarnessRecord({ agentId: REPLAY_AGENT, workspace: target.workspace, run });
  return { replayHarness: harnessDigest(replay), harnessDifferences: diffHarnessRecords(original, replay).changed };
}

function safeAgentId(agentId: string): boolean {
  return /^[A-Za-z0-9_.-]{1,120}$/.test(agentId) && agentId !== ".." && agentId !== ".";
}

function checkHarness(history: SessionEventHistory, step: RecordedReplayStep): string {
  const agentId = step.harness.agentId;
  if (!safeAgentId(agentId)) throw new ReplayUnavailable("unreadable-harness");
  const current = readWorkspaceHarness(history.workspace, agentId);
  if (current.context.unreadable.length > 0) throw new ReplayUnavailable("unreadable-harness");
  const record = buildHarnessRecord({ agentId, workspace: current.workspace, run: null });
  const expected = workspaceHarnessDigest(step.harness);
  const actual = workspaceHarnessDigest(record);
  const diff = diffHarnessRecords(step.harness, record);
  if (diff.changed.length) throw new ReplayDivergence("harness-changed", { step: step.index, kind: "harness",
    fields: [...diff.changed], expected, actual });
  return actual;
}

class ReplayCursor {
  requests = 0;
  calls = 0;
  currentHarness: string | null = null;
  sourceHarness: string | null = null;
  private active: RecordedReplayStep | undefined;
  private turn = 0;
  private step = 0;
  private toolIndex = 0;
  private readonly definitions = new Map<string, ReturnType<typeof nativeToolDefinition>>();

  constructor(private readonly history: SessionEventHistory, private readonly steps: readonly RecordedReplayStep[]) {}

  enter(turn: number, step: number): void {
    this.turn = turn;
    this.step = step;
  }

  checkPending(): void {
    if (this.active && this.toolIndex !== this.active.tools.length) this.toolDifference(["callCount"], null, null);
  }

  next(spec: LlmCallSpec): RecordedReplayStep {
    this.checkPending();
    const step = this.steps[this.requests];
    if (!step || step.turn !== this.turn || step.step !== this.step) throw new ReplayDivergence("loop-changed", { step: this.requests + 1, kind: "loop",
      fields: ["stepCount"], expected: null, actual: null });
    this.sourceHarness = step.harnessDigest;
    try { this.currentHarness = checkHarness(this.history, step); }
    catch (error) {
      if (error instanceof ReplayDivergence) this.currentHarness = error.finding.actual;
      throw error;
    }
    if (spec.providerId !== step.header.providerId || spec.model !== step.header.model) throw new ReplayUnavailable("unsupported-history");
    if (step.harness.run?.settings.tools === "workspace") this.checkToolDescriptions(step);
    this.active = step;
    this.toolIndex = 0;
    return step;
  }

  private definition(name: string): ReturnType<typeof nativeToolDefinition> {
    if (!this.definitions.has(name)) this.definitions.set(name, nativeToolDefinition(this.history.workspace, name));
    return this.definitions.get(name);
  }

  actionClass(name: string): ReturnType<NonNullable<AgentToolSeam["actionClassOf"]>> {
    return this.active?.harness.run?.settings.tools === "workspace" ? this.definition(name)?.actionClass ?? null : null;
  }

  private checkToolDescriptions(step: RecordedReplayStep): void {
    for (const tool of step.schemas ?? []) {
      const definition = this.definition(tool.name);
      if (!definition || definition.description === tool.description) continue;
      throw new ReplayDivergence("harness-changed", { step: step.index, kind: "harness", fields: ["toolSchema"],
        expected: sha256Hex(tool.description), actual: sha256Hex(definition.description) });
    }
  }

  compare(recorded: RecordedReplayResponse, actual: string): void {
    const expected = recorded.header.requestDigest;
    if (expected !== actual) throw new ReplayDivergence("request-changed", { step: this.requests + 1,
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
    this.toolIndex += 1;
    this.calls += 1;
    return expected.result;
  }

  private toolDifference(fields: string[], expected: string | null, actual: string | null): never {
    throw new ReplayDivergence("tool-changed", { step: this.active?.index ?? this.requests + 1, kind: "tool", fields, expected, actual });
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
  if (cursor.requests !== tape.steps.length || stepEndings.length !== tape.steps.length ||
      rows.filter(row => row.event_type === "step/start").length !== tape.steps.length ||
      rows.filter(row => row.event_type === "request/header").length !== tape.steps.length ||
      rows.filter(row => row.event_type === "request/response").length !== tape.steps.length) {
    throw new ReplayDivergence("loop-changed", { step: cursor.requests + 1, kind: "loop", fields: ["stepCount"], expected: null, actual: null });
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

async function runTape(session: SessionService, tape: ReplayTape, cursor: ReplayCursor, config: { maxStepsPerTurn: number }): Promise<void> {
  const first = tape.steps[0]!.header;
  const llm = recordedReplayModel(session, spec => cursor.next(spec), (recorded, actual) => cursor.compare(recorded, actual));
  const prompt = session.recordSystemPrompt(tape.prompt);
  const tools: AgentToolSeam = { schemas: () => tape.steps[cursor.requests]?.schemas ?? null, executionMode: () => "exclusive",
    actionClassOf: name => cursor.actionClass(name), execute: async request => cursor.tool(request) };
  let failure: unknown;
  const driver = new AgentDriver({
    session, llm, tools, route: { providerId: first.providerId, model: first.model, params: first.params },
    systemPromptEventId: prompt.eventId, verifyOnStop: false, config,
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
      if (failure) throw failure;
      if (driver.status !== "idle") throw new ReplayUnavailable("incomplete-replay");
    }
    checkChild(session, tape, cursor);
  } finally { disposed = await driver.dispose(); }
  if (!disposed) throw new ReplayUnavailable("incomplete-replay");
}

function outcome(error: unknown): Pick<SessionReplayReceipt, "result" | "divergence" | "reason"> {
  if (error instanceof ReplayDivergence) return { result: "diverged", divergence: error.finding, reason: error.reason };
  return { result: "cannot replay", divergence: null, reason: error instanceof ReplayUnavailable ? error.reason : "request-preparation" };
}

type ReplaySource = Parameters<Parameters<typeof withReplaySource>[1]>[0];

function prepareTape(history: SessionEventHistory) {
  try { return { tape: readRecordedReplayTape(history.workspace, history.events), failure: null }; }
  catch (error) {
    if (error instanceof ReplayUnavailable && error.reason === "tampered-payload") {
      throw new SessionHistoryRefused("TAMPERED", "Source history verification failed for a recorded payload.");
    }
    return { tape: null, failure: outcome(error) };
  }
}

async function replayVerifiedSource(source: ReplaySource, sourceSessionId: string): Promise<SessionReplayReceipt> {
  const { history, replayWorkspace, authority } = source;
  admitTarget(replayWorkspace);
  requireEquivalentEncryption(history, replayWorkspace);
  // A corrupt required payload must refuse before creating any child session or receipt.
  const { tape, failure } = prepareTape(history);
  const config = tape === null ? null : { maxStepsPerTurn: Math.max(...tape.turns.map(turn => turn.length)) };
  unlockWithPassphraseFile(replayWorkspace);
  const session = new SessionService(replayWorkspace);
  try {
    session.open({ agentId: REPLAY_AGENT, harnessVersion: "2", compositionDigest: REPLAY_COMPOSITION,
      policyDigest: config === null ? REPLAY_COMPOSITION : sha256Hex(canonicalize(config)) });
    const cursor = tape === null ? null : new ReplayCursor(history, tape.steps);
    let status: Pick<SessionReplayReceipt, "result" | "divergence" | "reason">;
    let decisions = { approvals: 0, hooks: 0, subagents: 0, humanAnswers: 0 };
    if (tape === null || cursor === null || config === null) status = failure!;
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
      ...status, ...compareReplayHarness(replayWorkspace, archived?.record ?? null, config), decisions,
      sessionId: session.sessionId, sourceSessionId, sourceHead: history.headEventHash, sourceStoreHead: history.storeHeadEventHash,
      sourceAuthority: authority, requests: cursor?.requests ?? 0, calls: cursor?.calls ?? 0,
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
  return withReplaySource(input, source => replayVerifiedSource(source, input.sessionId));
}
