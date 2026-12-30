import { once } from "node:events";
import { statSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ArchiveTimeout, createTarGzipArchive } from "../../security/safeTarArchive.js";
import { boundedFile } from "../../standard/externalEvidenceFiles.js";
import type { TrustContext } from "../../trust/index.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { MACHINE_STATE_ROOT_ENV, stateRootEnv } from "../../utils/machineStateRoots.js";
import { encryptBackupPayload, type BackupEncryptionEnvelope } from "./backupCrypto.js";
import { backupLimits, BackupReadError, BackupSizeError, checkBackupBytes } from "./backupLimits.js";
import type { OpenedCopy } from "./copyDesk.js";
import type { FoundInRecords, RecordsToCheck } from "./recordCheck.js";
import { checkedCopy, type CheckedCopy } from "./verifyBackupPayload.js";

type Payload = { envelope: BackupEncryptionEnvelope; payloadSha: string };
type Checked = { archiveSha256: string; backupId: string; readBack: CheckedCopy };
type Comparison = { workspace: string; folder: string; files: readonly string[]; lacks: number; trust: TrustContext };
type Trial = { workspace: string; backupFile: string; passphrase: string; trust: TrustContext };
type Job = ({ temp: string; passphrase: string } & ({ stage: "payload" } | { stage: "bundle"; workspace: string; trust: TrustContext }))
  | ({ stage: "compare" } & Comparison) | ({ stage: "try" } & Trial) | { stage: "records"; folder: string };

/** Studio keeps its signing keys. The comparison reads existing copies without their passwords. */
function beside<T>(job: Job, stop?: AbortSignal, question?: Promise<RecordsToCheck>): Promise<T> {
  const roots = stateRootEnv();
  const env = Object.fromEntries([...MACHINE_STATE_ROOT_ENV, "PATH", "SystemRoot", "TMPDIR", "LANG", "AMC_EXPECTED_MONITOR_FINGERPRINT"].flatMap(
    key => roots[key] === undefined ? [] : [[key, roots[key]]]));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../../dist/ops/backup/copyWorkerStart.js", import.meta.url), {
      // The check of a long history makes many short-lived objects. With this room it takes about a tenth less time.
      workerData: { amcCopy: job }, env, execArgv: [], resourceLimits: { maxYoungGenerationSizeMb: 128 }
    });
    stop?.addEventListener("abort", () => void worker.terminate(), { once: true });
    void question?.then(input => worker.postMessage(input));
    worker.once("message", (reply: { result: T } | { size?: number; timeoutSeconds?: number; unreadable: boolean }) => {
      if ("result" in reply) return resolve(reply.result);
      if (reply.timeoutSeconds !== undefined) return reject(new ArchiveTimeout(reply.timeoutSeconds));
      if (reply.size !== undefined) {
        try { checkBackupBytes(reply.size); } catch (error) { return reject(error); }
      }
      reject(reply.unreadable ? new BackupReadError() : new Error("AMC could not pack the copy."));
    });
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("AMC stopped before it could check the copy.")));
  });
}

export async function packPayload(temp: string, passphrase: string, background = false): Promise<Payload> {
  if (background) return beside({ stage: "payload", temp, passphrase });
  const payloadTar = join(temp, "workspace.tar.gz"), bundle = join(temp, "amc-backup");
  createTarGzipArchive(join(temp, "payload-src"), payloadTar);
  checkBackupBytes(statSync(payloadTar).size);
  const { encrypted, envelope } = encryptBackupPayload(boundedFile(payloadTar, backupLimits.maxCompressedBytes), passphrase);
  const payloadSha = sha256Hex(encrypted);
  writeFileAtomic(join(bundle, "payload", "workspace.tar.gz.enc"), encrypted, 0o600);
  writeFileAtomic(join(bundle, "payload.sha256"), payloadSha + "\n", 0o644);
  return { envelope, payloadSha };
}

export async function checkBundle(temp: string, passphrase: string, workspace: string, trust: TrustContext, background = false): Promise<Checked> {
  if (background) return beside({ stage: "bundle", temp, passphrase, workspace, trust });
  const backupFile = join(temp, "prepared.amcbackup");
  createTarGzipArchive(join(temp, "amc-backup"), backupFile, true);
  checkBackupBytes(statSync(backupFile).size);
  const { inspectBackup } = await import("./backupEngine.js");
  const { verification: { ok, manifest, report }, files } = inspectBackup({ backupFile, passphrase, trust }, "replacement");
  if (!ok || !manifest || !files) throw new BackupReadError();
  return { archiveSha256: report.artifact.sha256, backupId: manifest.backupId, readBack: checkedCopy(manifest, files, workspace) };
}

/** The copies that stay beside the newest ones: the most complete one, and without a whole one all from before AMC checked
 * the records. Newest first, including the copies inside the limit. A tie keeps the more recent copy. */
export async function recoveryCopies(input: Comparison, background = false): Promise<string[]> {
  if (background) return beside({ ...input, stage: "compare" });
  const { plannedCopyLacks } = await import("./backupEngine.js");
  const unknown: string[] = [];
  let best: string[] = [], fewest = input.lacks;
  for (const file of input.files) {
    const lacks = plannedCopyLacks(input.workspace, input.folder, file, input.trust);
    if (lacks === "unknown") unknown.push(file);
    else if (lacks !== null && lacks < fewest) {
      best = [file];
      fewest = lacks;
      if (!fewest) return best;
    }
  }
  return [...best, ...unknown];
}

/**
 * The records check out or they do not, but the copy is made. When AMC cannot look, the copy says that. The signatures in
 * a long history take longest, so AMC starts with them while it copies the store. It reads the rows when it is asked:
 * after the store is copied, so every row in the copy is among them.
 */
export function recordsBeside(folder: string, stop: AbortSignal): (input: RecordsToCheck) => Promise<FoundInRecords> {
  let ask: (input: RecordsToCheck) => void = () => {};
  const found = beside<FoundInRecords>({ stage: "records", folder }, stop, new Promise(resolve => { ask = resolve; }))
    .catch((): FoundInRecords => ({ damaged: 0, unchecked: 0, records: "unchecked" }));
  return input => { ask(input); return found; };
}

/** Opens a copy while Studio goes on answering. The file can come from anybody who reaches the folder. */
export function tryBeside(input: Trial): Promise<OpenedCopy> {
  return beside({ ...input, stage: "try" });
}

async function perform(job: Job): Promise<unknown> {
  if (job.stage === "compare") return recoveryCopies(job);
  if (job.stage === "payload") return packPayload(job.temp, job.passphrase);
  if (job.stage === "bundle") return checkBundle(job.temp, job.passphrase, job.workspace, job.trust);
  if (job.stage === "try") return (await import("./copyDesk.js")).openCopy(job);
  const question = once(parentPort!, "message") as Promise<[RecordsToCheck]>;
  const [{ checkRecords }, { beginSignatureChecks }] = await Promise.all([import("./recordCheck.js"), import("../../ledger/signaturesAhead.js")]);
  await beginSignatureChecks(job.folder, true);
  return checkRecords((await question)[0]);
}

if (!isMainThread && workerData?.amcCopy) {
  void perform((workerData as { amcCopy: Job }).amcCopy).then(result => parentPort?.postMessage({ result }), error => parentPort?.postMessage({
    timeoutSeconds: error instanceof ArchiveTimeout ? error.seconds : undefined,
    unreadable: error instanceof BackupReadError, size: error instanceof BackupSizeError ? error.size : undefined
  }));
}
