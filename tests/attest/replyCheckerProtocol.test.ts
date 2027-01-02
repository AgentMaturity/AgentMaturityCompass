/// <reference types="node" />
import { fork, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import jcs from "canonicalize";
import { afterEach, expect, test, vi } from "vitest";
import { artifact, excluded, hash, manifest, roles, sample } from "../helpers/replyCheckFixture.js";
import { openFileChecker, openReplyChecker } from "../../src/attest/replyChecker.js";
import { ed25519Signer, signDsse } from "../../src/attest/dsse.js";
import { checkRecordedFiles, FILE_INPUT, FILE_PROOF, fileDigest, fileProof, fileSetup, inspectStoredFileProof,
  verifyFileProof } from "../../src/attest/fileCheck.js";
import { sha256Hex } from "../../src/utils/hash.js";

const LOADED_MS = 120_000;
vi.setConfig({ testTimeout: LOADED_MS });
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), fork: vi.fn()
}));
const checks = { include: "green", avoid: "red" };
const scope = { artifactFingerprint: artifact.keyid, monitorFingerprint: excluded.monitor,
  reviewDigest: hash, excluded, checksDigest: fileDigest(checks) };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(fork).mockReset();
});

// Run both ends of the one-shot protocol here. Only the IPC channel and Node permission flags are simulated.
async function channel(allowed = false) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const input = new EventEmitter();
  const child = Object.assign(new EventEmitter(), {
    connected: true, exitCode: null, killed: false,
    kill() { this.killed = true; this.connected = false; child.emit("exit"); },
    send(message: unknown, callback: () => void) { input.emit("message", message); callback(); }
  });
  const replies: unknown[] = [];
  const worker = Object.create(process, {
    permission: { value: { has: () => allowed } },
    exitCode: { value: 0, writable: true },
    connected: { value: true },
    once: { value: input.once.bind(input) },
    disconnect: { value: () => { child.connected = false; child.emit("disconnect"); } },
    send: { value: (message: unknown, done?: () => void) => {
      replies.push(message);
      if (replies.length > 1) child.emit("message", message);
      done?.();
    } }
  }) as NodeJS.Process;
  vi.stubGlobal("process", worker);
  await import("../../src/attest/replyCheckerWorker.js");
  vi.mocked(fork).mockImplementationOnce(() => {
    queueMicrotask(() => child.emit("message", replies[0]));
    return child as unknown as ChildProcess;
  });
  return { child, worker, replies, input };
}

test("a worker with excess permissions refuses even to offer a verification key", async () => {
  const { worker, replies, child } = await channel(true);
  expect(worker.exitCode).toBe(1);
  expect(child.connected).toBe(false);
  expect(replies).toEqual([]);
});

test("changed rules are refused before any worker starts", async () => {
  await expect(openReplyChecker(scope, { exact: "green" })).rejects.toThrow("The reply rules changed.");
  expect(fork).not.toHaveBeenCalled();
});

test.each(["wrong key", "bad schema"])("an invalid reservation gets no acknowledgement (%s)", async kind => {
  const { worker, replies, input } = await channel();
  input.emit("message", kind === "bad schema" ? {} : { ...scope, schema: "amc.reply-reservation/v1",
    issuedAt: Date.now(), verifierKeyPem: artifact.publicKeyPem });
  expect(worker.exitCode).toBe(1);
  expect(replies).toHaveLength(1);
});

test.each([" ", "wrong block", "too many", "large"])("refuses %s without signing a verdict", async kind => {
  const { child, replies } = await channel();
  const checker = await openReplyChecker(scope, checks);
  const blocks = kind === "large" ? ["é".repeat(33000)] : kind === "too many" ? Array<string>(257).fill("x") : [kind];
  const run = sample(checker.setup, kind === "wrong block" ? ["green"] : blocks);
  await expect(checker.finish(manifest(run), blocks)).rejects.toThrow("The separate checker did not finish.");
  expect(child.killed).toBe(true);
  expect(replies).toHaveLength(2);
});

test("rejects a substituted acknowledgement and closes the process", async () => {
  const { child } = await channel();
  child.send = () => { child.emit("message", { reserved: hash }); };
  await expect(openReplyChecker(scope, checks)).rejects.toThrow("The separate checker did not finish.");
  expect(child.killed).toBe(true);
});

test("a signed reply queued before the checker exits is read before the channel closes", async () => {
  const { child } = await channel();
  const checker = await openReplyChecker(scope, checks);
  const blocks = ["green"];
  const run = sample(checker.setup, blocks);
  child.prependOnceListener("message", () => child.emit("exit", 0, null));
  const { verdict } = await checker.finish(manifest(run), blocks);
  expect(verdict).toMatchObject({ status: "passed", textDigest: sha256Hex("green"), runDigest: fileDigest(run) });
});

test.each(["green", "red"])("binds the signed verdict to joined blocks for %s and only accepts one job", async color => {
  await channel();
  const checker = await openReplyChecker(scope, checks);
  const blocks = [color.slice(0, 1), color.slice(1)];
  const run = sample(checker.setup, blocks);
  const signed = manifest(run);
  const { proof, verdict } = await checker.finish(signed, blocks);
  expect(verdict).toMatchObject({ status: color === "green" ? "passed" : "did-not-pass",
    textDigest: sha256Hex(color), runDigest: fileDigest(run) });
  await expect(checker.finish(signed, blocks)).rejects.toThrow("The separate checker did not finish.");
});

test("file verdict links only a completed, unreconciled read to the checked session", async () => {
  await channel();
  const expected = { checkId: "notes", argumentsSha256: hash, expectedSha256: hash };
  const rules = [{ ...expected, agentId: "default", argumentsDigest: hash }];
  const { setup, submit } = await openFileChecker({ ...scope, checksDigest: fileDigest(rules) });
  const eventId = randomUUID();
  const read = { eventId, executionId: "operation", agentId: "default", state: "completed", callId: "read",
    toolName: "fs.read", actionClass: "READ_ONLY", argumentsDigest: hash, reconciled: false };
  const text = "Done.";
  const run = { schema: "amc.file-observations/v1", reservation: fileDigest(setup), sessionSha256: sha256Hex("session"),
    sessionRoot: hash, sealEventHash: hash, startedAt: setup.issuedAt, endedAt: Date.now(), textDigest: sha256Hex(text),
    checks: [{ ...expected, callId: read.callId, completed: true, observedSha256: hash }], receipts: [read], rechecked: true };
  const job = (change = {}) => ({ publicKeyPem: artifact.publicKeyPem, text, rules,
    envelope: signDsse(FILE_INPUT, Buffer.from(jcs({ ...run, ...change })!), artifact) });
  for (const change of [{ receipts: [{ ...read, reconciled: true }] }, { receipts: [{ ...read, state: "started" }] },
    { receipts: [{ ...read, toolName: "bash" }] }, { receipts: [] }, { rechecked: false },
    { checks: [{ ...run.checks[0], observedSha256: sha256Hex("changed") }] }]) {
    expect(checkRecordedFiles(setup, job(change)).status).toBe("did-not-pass");
  }
  for (const change of [{ reservation: hash }, { textDigest: hash }, { endedAt: run.startedAt - 1 }]) {
    expect(() => checkRecordedFiles(setup, job(change))).toThrow("does not match the signed task and session");
  }
  const forged = { ...job(), publicKeyPem: roles.monitor.publicKeyPem };
  expect(() => checkRecordedFiles(setup, forged)).toThrow("does not match the signed task and session");
  const proof = fileProof.parse(await submit(job()));
  const result = verifyFileProof(setup, proof, "session", Date.now());
  expect(result).toMatchObject({ status: "passed", actionEventIds: [eventId], runDigest: fileDigest(run) });
  expect(() => verifyFileProof(setup, proof, "other", Date.now())).toThrow("does not match");
  expect(() => verifyFileProof(setup, proof, "session", result.recordedAt - 1)).toThrow("does not match");
});

test("an earlier signed file record stays readable but never counts as a verified result", () => {
  const verifier = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  const issuedAt = Date.now();
  const setup = fileSetup.parse({ ...scope, schema: "amc.file-reservation/v1", issuedAt, verifierKeyPem: verifier.publicKeyPem });
  const report = { schema: "amc.file-verdict/v1", role: "verifier", scope: "file-digests", reservation: fileDigest(setup),
    runDigest: hash, sessionSha256: sha256Hex("session"), recordedAt: issuedAt, textDigest: hash,
    detector: "amc-claim/1", claimed: true, status: "passed", count: 1 };
  const stored = (type: string) => fileProof.parse(signDsse(type, Buffer.from(jcs(report)!), verifier));
  const early = stored("application/vnd.amc.file-verdict.v1+json");
  expect(inspectStoredFileProof(setup, early, "session", issuedAt)).toEqual(report);
  expect(() => verifyFileProof(setup, early, "session", issuedAt)).toThrow("does not match");
  // The old statement cannot travel under the current type either.
  expect(() => inspectStoredFileProof(setup, stored(FILE_PROOF), "session", issuedAt)).toThrow("does not match");
});
