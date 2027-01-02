import { fork, type ChildProcess } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import jcs from "canonicalize";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { checkerLifetime, checkReservation, replyProof, replyRules, replySetup, type ReplySetup } from "./replyCheckSchema.js";
import { fileSetup } from "./fileCheck.js";
import { fileSchema } from "./runManifestSchema.js";
import { verifyReplyCheck, verifyRunManifest } from "./runManifestVerification.js";

const unavailable = () => new Error("The separate checker did not finish.");
const worker = fileURLToPath(new URL("../reply-checker.cjs", import.meta.url));

function receive(child: ChildProcess, request?: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(failed, 10_000);
    function clear() {
      clearTimeout(timer);
      child.off("message", received);
      child.off("close", failed);
      child.off("error", failed);
      child.off("disconnect", failed);
    }
    function received(value: unknown) { clear(); resolve(value); }
    function failed() { clear(); reject(unavailable()); }
    child.once("message", received);
    // The checker can exit while its signed reply is still queued on the IPC channel.
    child.once("close", failed);
    child.once("error", failed);
    child.once("disconnect", failed);
    if (request !== undefined) {
      if (!child.connected) return failed();
      child.send(request, error => { if (error) failed(); });
    }
  });
}

/** The checker starts before dispatch. It receives a public reservation first, then at most one authenticated run.
 * No CLI args, worker environment or work directory come from the workspace. */
async function reserve<T extends Omit<ReplySetup, "schema">>(makeSetup: (key: string) => T) {
  const supported = (flag: string) => process.allowedNodeEnvironmentFlags.has(flag);
  const child = fork(worker, [], {
    cwd: dirname(worker), env: {}, serialization: "json", stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [supported("--permission") ? "--permission" : "--experimental-permission",
      "--allow-fs-read=" + worker, "--disable-proto=throw", ...(supported("--disable-sigusr1") ? ["--disable-sigusr1"] : [])]
  });
  child.on("error", () => { /* receive also observes errors. A disconnected checker never passes. */ });
  const timer = setTimeout(close, checkerLifetime);
  timer.unref();
  child.on("exit", () => clearTimeout(timer));
  function close() {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode && !child.killed) child.kill();
  }
  try {
    const { publicKeyPem } = z.strictObject({ publicKeyPem: z.string() }).parse(await receive(child));
    const setup = makeSetup(publicKeyPem);
    checkReservation(setup, sha256Hex(publicKeyPem), setup.artifactFingerprint, setup.monitorFingerprint, setup.reviewDigest, Date.now());
    const ack = z.strictObject({ reserved: z.string() }).parse(await receive(child, setup));
    if (ack.reserved !== sha256Hex(jcs(setup)!)) throw unavailable();
    let used = false;
    async function submit(input: object) {
      if (used || !child.connected) throw unavailable();
      used = true;
      try { return await receive(child, input); } finally { close(); }
    }
    return { setup, close, submit };
  } catch (error) { close(); throw error; }
}

export function openFileChecker(scope: Omit<ReplySetup, "schema" | "issuedAt" | "verifierKeyPem">) {
  return reserve(verifierKeyPem => fileSetup.parse({ ...scope, schema: "amc.file-reservation/v1", issuedAt: Date.now(), verifierKeyPem }));
}

export async function openReplyChecker(scope: Omit<ReplySetup, "schema" | "issuedAt" | "verifierKeyPem">, checks: unknown) {
  const rules = replyRules.parse(checks);
  if (sha256Hex(jcs(rules)!) !== scope.checksDigest) throw new Error("The reply rules changed.");
  const { setup, close, submit } = await reserve(verifierKeyPem => replySetup.parse({
    ...scope, schema: "amc.reply-reservation/v1", issuedAt: Date.now(), verifierKeyPem
  }));
  async function finish(input: unknown, blocks: string[]) {
    try {
      const manifest = fileSchema.parse(input);
      const run = verifyRunManifest(manifest, setup.artifactFingerprint);
      if (!run.trial?.check || run.trial.check.proof || jcs(run.trial.check.setup) !== jcs(setup) ||
          blocks.length > 256 || blocks.reduce((n, text) => n + Buffer.byteLength(text), 0) > 65536) throw unavailable();
      const proof = replyProof.parse(await submit({ manifest, blocks, checks: rules }));
      const verdict = verifyReplyCheck({ ...run, trial: { ...run.trial, check: { setup, proof } } }, setup.artifactFingerprint);
      if (!verdict || verdict.textDigest !== sha256Hex(blocks.join(""))) throw unavailable();
      return { proof, verdict };
    } finally { close(); }
  }
  return { setup, close, finish };
}
export type ReplyChecker = Awaited<ReturnType<typeof openReplyChecker>>;
