import { randomUUID } from "node:crypto";
import {
  closeSync,
  linkSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";
import { ensureDir, pathExists } from "../utils/fs.js";

export class ControlFileLockError extends Error {
  readonly code = "LOCK_TIMEOUT" as const;

  constructor(message: string) {
    super(message);
    this.name = "ControlFileLockError";
  }
}

function sleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

interface LockOwner { pid: number; token: string; createdAt: number }

const startedAt = Date.now() - process.uptime() * 1000;

/** After a container restart this process can have the number of the one that stopped. Its locks are older than this process. */
function ownerLives(owner: LockOwner): boolean {
  return !(owner.pid === process.pid && owner.createdAt < startedAt) && processIsAlive(owner.pid);
}

function lockOwner(path: string): LockOwner | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown; token?: unknown; createdAt?: unknown };
    if (
      typeof parsed.pid !== "number"
      || typeof parsed.token !== "string"
      || !/^[0-9a-f-]{36}$/i.test(parsed.token)
    ) return null;
    return { pid: parsed.pid, token: parsed.token, createdAt: Date.parse(String(parsed.createdAt)) };
  } catch {
    return null;
  }
}

function sameFile(left: string, right: string): boolean {
  try {
    const leftStat = statSync(left);
    const rightStat = statSync(right);
    return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
  } catch {
    return false;
  }
}

function contenderPath(contendersDir: string, token: string): string {
  return join(contendersDir, `${token}.json`);
}

function tryReapDeadLock({ lockPath, contendersDir, prefix }: HeldLockAttempt): boolean {
  const owner = lockOwner(lockPath);
  if (!owner || ownerLives(owner)) return false;

  const id = prefix + owner.token;
  let candidatePath = contenderPath(contendersDir, id);
  if (!sameFile(lockPath, candidatePath)) {
    try {
      const claimPrefix = `${id}.reap-`;
      const existingClaim = readdirSync(contendersDir)
        .find((entry) => {
          if (!entry.startsWith(claimPrefix) || !entry.endsWith(".json")) return false;
          // A live reaper owns the claim through its final check and unlink.
          const pid = Number(entry.slice(claimPrefix.length).split("-", 1)[0]);
          return !processIsAlive(pid) && sameFile(lockPath, join(contendersDir, entry));
        });
      if (!existingClaim) return false;
      candidatePath = join(contendersDir, existingClaim);
    } catch {
      return false;
    }
  }

  const claimPath = join(contendersDir, `${id}.reap-${process.pid}-${randomUUID()}.json`);
  try {
    renameSync(candidatePath, claimPath);
  } catch {
    return false;
  }

  try {
    if (sameFile(lockPath, claimPath) && lockOwner(lockPath)?.token === owner.token) {
      unlinkSync(lockPath);
      return true;
    }
  } catch {
    return !pathExists(lockPath);
  } finally {
    if (lockOwner(lockPath)?.token !== owner.token) {
      try { unlinkSync(claimPath); } catch { /* The common lock is gone; this is only an orphan. */ }
    }
  }
  return false;
}

interface HeldLockAttempt {
  readonly lockPath: string;
  readonly ownContenderPath: string;
  readonly token: string;
  readonly deadline: number;
  readonly name: string;
  readonly contendersDir: string;
  readonly prefix: string;
}

interface ControlLockOptions {
  root: string;
  name: string;
  timeoutMs?: number;
  /** Keep transient contenders next to a workspace-level lock when no persistent subdirectory is allowed. */
  queueInRoot?: boolean;
}

// A folder can become read-only during an operation. Retry only this process's finished releases.
const pendingReleases = new Map<string, HeldLockAttempt>();

function enterLockQueue(input: ControlLockOptions): HeldLockAttempt {
  ensureDir(input.root);
  const lockPath = join(input.root, `.${input.name}.lock`);
  const pending = pendingReleases.get(lockPath);
  if (pending) {
    pendingReleases.delete(lockPath);
    releaseLock(pending);
  }
  const contendersDir = input.queueInRoot ? input.root : join(input.root, `.${input.name}-locks`);
  const prefix = input.queueInRoot ? `.${input.name}.` : "";
  if (!input.queueInRoot) ensureDir(contendersDir);
  const token = randomUUID();
  const ownContenderPath = contenderPath(contendersDir, prefix + token);
  let descriptor: number | null = null;

  try {
    descriptor = openSync(ownContenderPath, "wx", 0o600);
    writeFileSync(descriptor, JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }), "utf8");
  } catch (error) {
    if (descriptor !== null) closeSync(descriptor);
    try { unlinkSync(ownContenderPath); } catch { /* Nothing to clean up. */ }
    throw error;
  }
  closeSync(descriptor);
  return { lockPath, ownContenderPath, token, name: input.name, contendersDir, prefix, deadline: Date.now() + (input.timeoutMs ?? 5_000) };
}

/** What linkSync gives on a filesystem without hard links (FAT, some FUSE and SMB mounts). */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/** The lock: a hard link to the contender file, or where hard links are unsupported an exclusive (`wx`) copy of it. */
function placeLock(attempt: HeldLockAttempt): void {
  try {
    linkSync(attempt.ownContenderPath, attempt.lockPath);
  } catch (error) {
    if (!NO_HARD_LINKS.has(String((error as NodeJS.ErrnoException).code))) throw error;
    // ponytail: the reaper matches a lock to its contender by inode, so a dead holder's `wx` lock is never reaped; it
    // stays busy until removed by hand. Add a token-checked reap when such filesystems are in real use.
    writeFileSync(attempt.lockPath, readFileSync(attempt.ownContenderPath), { flag: "wx", mode: 0o600 });
  }
}

/** One acquisition attempt: true when held, false to wait and retry; throws on timeout or an unexpected error. */
function tryAcquire(attempt: HeldLockAttempt): boolean {
  try {
    placeLock(attempt);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      try { unlinkSync(attempt.ownContenderPath); } catch { /* Nothing to clean up. */ }
      throw error;
    }
    if (tryReapDeadLock(attempt)) return tryAcquire(attempt);
    if (Date.now() >= attempt.deadline) {
      try { unlinkSync(attempt.ownContenderPath); } catch { /* Nothing to clean up. */ }
      throw new ControlFileLockError(`${attempt.name} is busy; retry the operation.`);
    }
    return false;
  }
}

function releaseLock(attempt: HeldLockAttempt): void {
  const owner = lockOwner(attempt.lockPath);
  try {
    if (owner?.pid === process.pid && owner.token === attempt.token) unlinkSync(attempt.lockPath);
    else if (!owner && statSync(attempt.lockPath, { throwIfNoEntry: false })) {
      pendingReleases.set(attempt.lockPath, attempt);
      return;
    }
  } catch {
    // Keep the hard link. A different process needs it to reclaim the lock after this one exits.
    pendingReleases.set(attempt.lockPath, attempt);
    return;
  }
  try { unlinkSync(attempt.ownContenderPath); } catch { /* A stale-lock reaper may have claimed it. */ }
}

/** For a service lifetime that ends in a separate shutdown call. */
export function acquireControlFileLock(input: ControlLockOptions): () => void {
  const attempt = enterLockQueue(input);
  while (!tryAcquire(attempt)) sleep(15);
  return () => releaseLock(attempt);
}

export function withControlFileLock<T>(input: ControlLockOptions & { operation: () => T }): T {
  const release = acquireControlFileLock(input);
  try {
    return input.operation();
  } finally {
    release();
  }
}

/**
 * The same cross-process lock for an asynchronous critical section. Waiting
 * yields the event loop instead of blocking it, so an in-process holder that is
 * awaiting I/O can finish. Callers must still serialize in-process contenders
 * themselves: a synchronous waiter in this process would block the holder.
 */
export async function withControlFileLockAsync<T>(input: {
  root: string;
  name: string;
  operation: () => Promise<T>;
  timeoutMs?: number;
}): Promise<T> {
  const attempt = enterLockQueue(input);
  while (!tryAcquire(attempt)) await new Promise((resolve) => setTimeout(resolve, 15));
  try {
    return await input.operation();
  } finally {
    releaseLock(attempt);
  }
}
