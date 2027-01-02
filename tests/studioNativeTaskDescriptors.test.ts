import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { signHexDigest } from "../src/crypto/keys.js";
import { trialContext, trialReview } from "../src/studio/nativeTrial.js";
import { bindAcpSteering } from "../src/acp/acpSteering.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";

let root: string, prior: string | undefined, store: NativeTaskDescriptors;
beforeEach(() => {
  prior = process.env.AMC_VAULT_PASSPHRASE; process.env.AMC_VAULT_PASSPHRASE = "synthetic-studio-descriptor-vault";
  root = mkdtempSync(join(tmpdir(), "amc-task-descriptor-"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" }); store = new NativeTaskDescriptors(root);
});
afterEach(() => { lockVault(root); rmSync(root, { recursive: true, force: true });
  if (prior === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = prior; });
function descriptor(): NativeTaskDescriptor {
  const clientRequestId = randomUUID();
  return { kind: "amc/studio-native-task/v1", taskId: nativeTaskId("owner-fixture", clientRequestId), principalId: "owner-fixture",
    agentId: "default", demo: true, sessionId: "native-fixture-session", provider: "stub", model: null, tools: "none", toolsDigest: null,
    maxSteps: 2, maxTokens: 64, createdAt: 1, updatedAt: 1, revision: 1, pendingTurn: true, closed: false,
    submissions: [{ clientRequestId, bodyHash: taskBodyHash({ prompt: "synthetic-private-prompt-canary" }), revision: 1 }] };
}

test("a signed Studio trial authorizes only the reviewed prompt in its pending worker session, once", ({ onTestFinished }) => {
  onTestFinished(() => { vi.unstubAllEnvs(); });
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
  const initiator = "LOCAL_USER:test", principalId = "session:" + initiator, agentId = "default";
  const actor = { principalId, agentId, demo: false }, clientRequestId = randomUUID();
  const taskId = nativeTaskId(principalId, clientRequestId);
  const input = { clientRequestId, agentId, provider: "chatgpt", tools: "none", prompt: "Fictional input", model: "example-model",
    maxSteps: 1, maxTokens: 1024 } as const;
  const { systemPrompt, contextDigest } = trialContext(root, agentId, input.provider);
  const trial = trialReview(actor, input, { contextDigest, projectId: "a4p_" + "a".repeat(32), headDigest: "b".repeat(64),
    headSeq: 1, answersDigest: "f".repeat(64), packDigest: null, connection: "chatgpt", connectionId: randomUUID() });
  const signed = { ...descriptor(), ...actor, taskId, trial, sessionId: null, model: input.model, provider: input.provider,
    maxSteps: 1, maxTokens: 1024, submissions: [{ clientRequestId, revision: 1, bodyHash: taskBodyHash(input) }] };
  const launch = { workspace: root, agentId, taskId, sdk: true };
  const review = { digest: trial.reviewDigest, provider: input.provider, model: input.model, systemPrompt, initiator };
  store.write(signed);
  expect(() => bindAcpSteering(launch)).toThrow(/review/i);
  for (const change of [{ provider: "ondevice" }, { model: "other" }, { digest: "1".repeat(64) }, { initiator: "LOCAL_USER:other" },
    { systemPrompt: "changed" }]) expect(() => bindAcpSteering({ ...launch, review: { ...review, ...change } })).toThrow(/review/i);
  const worker = () => bindAcpSteering({ ...launch, review });
  vi.stubEnv("AMC_EVALUATED_AGENT", "fixture-agent");
  expect(worker).toThrow(/review/i);
  vi.stubEnv("AMC_EVALUATED_AGENT", undefined);
  const { trialGuard, steeringOwner } = worker();
  expect(steeringOwner).toBeUndefined();
  expect(trialGuard).toBeDefined();
  trialGuard!.open("first");
  expect(() => trialGuard!.open("second")).toThrow(/review/i);
  expect(() => trialGuard!.dispatch("first")).toThrow(/review/i);
  const pending = { ...signed, sessionId: "first" };
  store.write(pending);
  expect(worker).toThrow(/review/i);
  expect(() => trialGuard!.prompt("other", input.prompt)).toThrow(/review/i);
  expect(() => trialGuard!.prompt("first", "altered")).toThrow(/review/i);
  trialGuard!.prompt("first", input.prompt);
  expect(() => trialGuard!.prompt("first", input.prompt)).toThrow(/review/i);
  store.write({ ...pending, pendingTurn: false });
  expect(() => trialGuard!.dispatch("first")).toThrow(/review/i);
  store.write(pending);
  trialGuard!.dispatch("first");
  expect(() => trialGuard!.dispatch("first")).toThrow(/review/i);
});
test("signed descriptor survives restart without copying prompt text or relaxing its owner", () => {
  const d = descriptor(); store.lock(() => store.write(d));
  expect(new NativeTaskDescriptors(root).read(d.taskId)).toEqual(d);
  expect(readFileSync(join(store.directory, `${d.taskId}.json`), "utf8")).not.toContain("synthetic-private-prompt-canary");
  const path = join(store.directory, `${d.taskId}.json`);
  const tampered = JSON.parse(readFileSync(path, "utf8")); tampered.descriptor.principalId = "different-owner";
  writeFileSync(path, JSON.stringify(tampered));
  expect(() => store.read(d.taskId)).toThrow("did not verify");
});
test("optional public-check pins preserve legacy signatures and bind new task check identities", () => {
  const legacy = descriptor(); store.lock(() => store.write(legacy));
  const legacyPath = join(store.directory, `${legacy.taskId}.json`), legacyBytes = readFileSync(legacyPath);
  expect(store.read(legacy.taskId)).not.toHaveProperty("validation");
  expect(readFileSync(legacyPath)).toEqual(legacyBytes);
  const selected: NativeTaskDescriptor = { ...descriptor(), demo: false, tools: "workspace", toolsDigest: "a".repeat(64),
    validation: { configSha256: "b".repeat(64), checkIds: ["public_unit", "types"] } };
  store.lock(() => store.write(selected));
  expect(new NativeTaskDescriptors(root).read(selected.taskId)?.validation).toEqual(selected.validation);
  const path = join(store.directory, `${selected.taskId}.json`), envelope = JSON.parse(readFileSync(path, "utf8"));
  envelope.descriptor.validation.checkIds.reverse(); writeFileSync(path, JSON.stringify(envelope));
  expect(() => store.read(selected.taskId)).toThrow("did not verify");
  expect(() => store.write({ ...selected, demo: true })).toThrow();
  expect(() => store.write({ ...selected, tools: "none", toolsDigest: null })).toThrow();
});
test("a forged signature cannot be admitted by planting a legacy auditor history array", () => {
  const d = descriptor(); store.lock(() => store.write(d));
  const attacker = generateKeyPairSync("ed25519");
  const publicKeyPem = attacker.publicKey.export({ type: "spki", format: "pem" }).toString();
  writeFileSync(join(root, ".amc", "keys", "auditor_history.json"), JSON.stringify([{ publicKeyPem }]));
  const privateKeyPem = attacker.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  writeFileSync(join(store.directory, `${d.taskId}.json`), JSON.stringify({ descriptor: d, signature: signHexDigest(taskBodyHash(d), privateKeyPem) }));
  expect(() => store.read(d.taskId)).toThrow("did not verify");
});
test("descriptor schema refuses extra transcript fields, nonmonotonic revisions and demo tool escalation", () => {
  const d = descriptor();
  expect(() => { store.lock(() => store.write({ ...d, revision: 2 })); }).toThrow();
  expect(() => { store.lock(() => store.write({ ...d, tools: "workspace", toolsDigest: "a".repeat(64) })); }).toThrow();
  expect(() => { store.lock(() => store.write(Object.assign({}, d, { prompt: "synthetic-transcript" }))); }).toThrow();
});
test("signed descriptor cannot be selected through a symlink or unbounded input", () => {
  const d = descriptor(); store.lock(() => store.write(d));
  const file = join(store.directory, `${d.taskId}.json`), copy = join(root, "copy.json");
  writeFileSync(copy, readFileSync(file)); rmSync(file); symlinkSync(copy, file);
  expect(() => store.read(d.taskId)).toThrow("did not verify");
  rmSync(file); writeFileSync(file, " ".repeat(32 * 1024 + 1));
  expect(() => store.read(d.taskId)).toThrow("did not verify");
});

test("the signed record of a chat with 100 messages fits in 32 KiB, with everything else a chat can carry", () => {
  const clientRequestId = randomUUID(), principalId = "p".repeat(256), hex = (digit: string) => digit.repeat(64);
  const messages = (count: number) => Array.from({ length: count }, (_, index) =>
    ({ clientRequestId: index === 0 ? clientRequestId : randomUUID(), bodyHash: hex("a"), revision: index + 1 }));
  const full: NativeTaskDescriptor = { kind: "amc/studio-native-task/v1", taskId: nativeTaskId(principalId, clientRequestId), principalId,
    agentId: "a".repeat(128), demo: false, sessionId: "s".repeat(200), provider: "openai", model: "m".repeat(200), tools: "workspace", toolsDigest: hex("b"),
    // Every tool AMC has. Studio offers fewer.
    toolNames: [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(tool => tool.name),
    validation: { configSha256: hex("c"), checkIds: Array.from({ length: 8 }, (_, index) => String(index).repeat(64)) },
    maxSteps: 8, maxTokens: 16_384, createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000, archivedAt: 1_800_000_000_000,
    revision: 100, pendingTurn: false, closed: true, leaseId: `lease_${"1".repeat(32)}`,
    retiringLeaseIds: ["2", "3"].map(digit => `lease_${digit.repeat(32)}`), forkedFrom: { taskId: hex("d"), sessionId: "f".repeat(200) },
    lastFailure: { kind: "unresponsive", revision: 100, during: "person-wait-limit", limitMs: 2_147_483_647,
      withdrawn: Array.from({ length: 32 }, () => `apprreq_${"e".repeat(32)}`) },
    submissions: messages(100) };
  store.lock(() => store.write(full));
  const file = join(store.directory, `${full.taskId}.json`), { size } = statSync(file);
  expect(size).toBeLessThan(24 * 1024);
  expect(new NativeTaskDescriptors(root).read(full.taskId)).toEqual(full);
  expect(() => store.lock(() => store.write({ ...full, revision: 101, submissions: messages(101) }))).toThrow();

  // A record this store would refuse to open again is not written, so the chat stays usable.
  const tooBig = { ...full, toolNames: Array.from({ length: 64 }, (_, index) => `t${String(index).padStart(3, "0")}${"x".repeat(124)}`),
    lastFailure: { ...full.lastFailure!, withdrawn: Array.from({ length: 32 }, () => "w".repeat(256)) } } as NativeTaskDescriptor;
  expect(() => store.lock(() => store.write(tooBig))).toThrow("This chat's record is full. Start a new chat to go on.");
  expect(statSync(file).size).toBe(size);
  expect(store.read(full.taskId)).toEqual(full);
});

test("archival is optional signed metadata and retains every submission across restart", () => {
  const legacy = descriptor(); store.lock(() => store.write(legacy));
  const path = join(store.directory, `${legacy.taskId}.json`), before = readFileSync(path);
  expect(store.read(legacy.taskId)).not.toHaveProperty("archivedAt");
  expect(readFileSync(path)).toEqual(before);
  const archived = { ...legacy, pendingTurn: false, closed: true, archivedAt: 2, updatedAt: 2 };
  store.lock(() => store.write(archived));
  const restarted = new NativeTaskDescriptors(root);
  expect(restarted.list()).toEqual([]);
  expect(restarted.list(true)).toEqual([archived]);
  expect([...restarted.scan()]).toEqual([archived]);
  expect(restarted.read(legacy.taskId)?.submissions).toEqual(legacy.submissions);

  const envelope = JSON.parse(readFileSync(path, "utf8")); delete envelope.descriptor.archivedAt;
  writeFileSync(path, JSON.stringify(envelope));
  expect(() => restarted.read(legacy.taskId)).toThrow("did not verify");
  expect(() => restarted.list()).toThrow("did not verify");
});

test("archival metadata cannot describe an open, uncertain, unrecorded or inconsistent task", () => {
  const archived = { ...descriptor(), pendingTurn: false, closed: true, archivedAt: 2, updatedAt: 2 };
  for (const patch of [{ closed: false }, { pendingTurn: true }, { sessionId: null }, { archivedAt: 0 }, { archivedAt: 3 }]) {
    expect(() => store.lock(() => store.write({ ...archived, ...patch }))).toThrow();
  }
});

test("retained archives do not impose a second history cap or disappear from identity scans", () => {
  const retained = Array.from({ length: 257 }, () => ({ ...descriptor(), pendingTurn: false, closed: true, archivedAt: 2, updatedAt: 2 }));
  const current = descriptor();
  store.lock(() => { for (const row of [...retained, current]) store.write(row); });
  expect(store.list()).toEqual([current]);
  expect(new Set(store.list(true).map(row => row.taskId))).toEqual(new Set([...retained, current].map(row => row.taskId)));
  expect(new Set([...store.scan()].flatMap(row => row.submissions.map(submission => submission.clientRequestId))))
    .toEqual(new Set([...retained, current].flatMap(row => row.submissions.map(submission => submission.clientRequestId))));
});
