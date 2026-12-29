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
import { checkedCopy, type CheckedCopy } from "./verifyBackupPayload.js";

type Payload = { envelope: BackupEncryptionEnvelope; payloadSha: string };
type Checked = { archiveSha256: string; backupId: string; readBack: CheckedCopy };
type Comparison = { workspace: string; folder: string; files: readonly string[]; missing: number; trust: TrustContext };
type Trial = { workspace: string; backupFile: string; passphrase: string; trust: TrustContext };
type Job = ({ temp: string; passphrase: string } & ({ stage: "payload" } | { stage: "bundle"; workspace: string; trust: TrustContext }))
  | ({ stage: "compare" } & Comparison) | ({ stage: "try" } & Trial);

/** Studio keeps its signing keys. The comparison reads existing copies without their passwords. */
function beside<T>(job: Job): Promise<T> {
  const roots = stateRootEnv();
  const env = Object.fromEntries([...MACHINE_STATE_ROOT_ENV, "PATH", "SystemRoot", "TMPDIR", "LANG"].flatMap(
    key => roots[key] === undefined ? [] : [[key, roots[key]]]));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../../dist/ops/backup/copyWorker.js", import.meta.url), {
      workerData: { amcCopy: job }, env, execArgv: []
    });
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
  createTarGzipArchive(join(temp, "amc-backup"), backupFile);
  checkBackupBytes(statSync(backupFile).size);
  const { inspectBackup } = await import("./backupEngine.js");
  const { verification: { ok, manifest, report }, files } = inspectBackup({ backupFile, passphrase, trust }, "replacement");
  if (!ok || !manifest || !files) throw new BackupReadError();
  return { archiveSha256: report.artifact.sha256, backupId: manifest.backupId, readBack: checkedCopy(manifest, files, workspace) };
}

/** Newest first, including the copies inside the limit. A tie keeps the more recent copy. */
export async function recoveryCopy(input: Comparison, background = false): Promise<string | null> {
  if (background) return beside({ ...input, stage: "compare" });
  const { plannedCopyMissing } = await import("./backupEngine.js");
  let best: string | null = null, fewest = input.missing;
  for (const file of input.files) {
    const missing = plannedCopyMissing(input.workspace, input.folder, file, input.trust);
    if (missing !== null && missing < fewest) {
      best = file;
      fewest = missing;
      if (!fewest) break;
    }
  }
  return best;
}

/** Opens a copy while Studio goes on answering. The file can come from anybody who reaches the folder. */
export function tryBeside(input: Trial): Promise<OpenedCopy> {
  return beside({ ...input, stage: "try" });
}

async function perform(job: Job): Promise<unknown> {
  if (job.stage === "compare") return recoveryCopy(job);
  if (job.stage === "payload") return packPayload(job.temp, job.passphrase);
  if (job.stage === "bundle") return checkBundle(job.temp, job.passphrase, job.workspace, job.trust);
  return (await import("./copyDesk.js")).openCopy(job);
}

if (!isMainThread && workerData?.amcCopy) {
  void perform((workerData as { amcCopy: Job }).amcCopy).then(result => parentPort?.postMessage({ result }), error => parentPort?.postMessage({
    timeoutSeconds: error instanceof ArchiveTimeout ? error.seconds : undefined,
    unreadable: error instanceof BackupReadError, size: error instanceof BackupSizeError ? error.size : undefined
  }));
}
