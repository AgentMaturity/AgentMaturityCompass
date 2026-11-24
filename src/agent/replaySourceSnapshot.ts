import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { withEphemeralHighWater } from "../keys/highWater.js";
import { boundProviderKey } from "../keys/keyset.js";
import { withReadOnlyLedgerSnapshot } from "../ledger/ledgerConnection.js";
import { loadSessionEventHistoryWithTrust, type SessionEventHistory } from "../session/sessionEventHistory.js";
import type { SessionReplayReceipt } from "../session/sessionReplayReceipt.js";
import { admitKey } from "../trust/admission.js";
import { loadTrustContext, withPins, type TrustContext, type TrustPin } from "../trust/trustContext.js";
import { readContained, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";

const REFUSALS = {
  SOURCE_PATH_MISSING: "Source workspace path does not exist.",
  SOURCE_NOT_WORKSPACE: "Source path is not an AMC workspace.",
  REPLAY_PATH_MISSING: "Replay workspace path does not exist.",
  REPLAY_NOT_WORKSPACE: "Replay path must be a separate initialized AMC SQLite workspace.",
  WORKSPACES_OVERLAP: "Source and replay workspaces must be disjoint.",
  MONITOR_PIN_MISMATCH: "Source monitor key does not match the expected pin. Check --expect-monitor against the independently saved fingerprint.",
  SOURCE_AUTHORITY_REQUIRED: "Source authority is required. Supply --expect-monitor, a signed trust list, or --allow-self-reported.",
  SOURCE_AUTHORITY_REJECTED: "The source monitor key is invalid or refused by the configured trust policy.",
  SOURCE_TRUST_LIST_INVALID: "Source trust configuration could not be verified. Check the signed trust lists, root pins, and rollback state.",
  SOURCE_UNSAFE: "Source evidence cannot be opened safely. Check file types and permissions.",
  SOURCE_TOO_LARGE: "Source SQLite evidence exceeds the 128 MiB replay snapshot limit.",
  SOURCE_CHANGED: "Source evidence changed while opening the replay snapshot. Quiesce its writers before retrying.",
  REPLAY_SNAPSHOT_UNAVAILABLE: "Could not create private replay snapshot state in the replay workspace."
} as const;

export class ReplaySourceRefused extends Error {
  constructor(readonly code: keyof typeof REFUSALS) {
    super(REFUSALS[code]);
    this.name = "ReplaySourceRefused";
  }
}

type Authority = NonNullable<SessionReplayReceipt["sourceAuthority"]>;
type ReplaySourceInput = {
  workspace: string;
  sessionId: string;
  replayWorkspace: string;
  expectedMonitorFingerprint?: string;
  trustLists?: readonly string[];
  trustRoots?: readonly string[];
  allowSelfReported?: boolean;
};

function resolveWorkspace(path: string, source: boolean): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (source) throw new ReplaySourceRefused(missing ? "SOURCE_PATH_MISSING" : "SOURCE_NOT_WORKSPACE");
    throw new ReplaySourceRefused(missing ? "REPLAY_PATH_MISSING" : "REPLAY_NOT_WORKSPACE");
  }
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function isWorkspace(root: string): boolean {
  try {
    return lstatSync(join(root, ".amc"), { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

const SNAPSHOT_FILES = ["evidence.sqlite", "evidence.sqlite-wal", "evidence.sqlite-journal"] as const;
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;

function stamps(source: string) {
  return SNAPSHOT_FILES.map(name => {
    const stat = lstatSync(join(source, ".amc", name), { throwIfNoEntry: false, bigint: true });
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1n) throw new ReplaySourceRefused("SOURCE_UNSAFE");
    return { identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"), size: stat.size };
  });
}

function snapshotSqlite(source: string, copy: string): string | null {
  const before = stamps(source);
  if (before.reduce((size, file) => size + (file?.size ?? 0n), 0n) > BigInt(MAX_SNAPSHOT_BYTES)) {
    throw new ReplaySourceRefused("SOURCE_TOO_LARGE");
  }
  if (!before[0]) {
    if (before.some(file => file !== null)) throw new ReplaySourceRefused("SOURCE_UNSAFE");
    return null;
  }
  for (const [index, name] of SNAPSHOT_FILES.entries()) {
    const stat = before[index];
    if (!stat) continue;
    let bytes: Buffer | null;
    try {
      bytes = readContainedOrNull(source, `.amc/${name}`, Number(stat.size));
    } catch {
      if (stamps(source)[index]?.identity !== stat.identity) throw new ReplaySourceRefused("SOURCE_CHANGED");
      throw new ReplaySourceRefused("SOURCE_UNSAFE");
    }
    if (bytes === null || BigInt(bytes.length) !== stat.size) throw new ReplaySourceRefused("SOURCE_CHANGED");
    try {
      writeFileSync(join(copy, name), bytes, { flag: "wx", mode: 0o600 });
    } catch {
      throw new ReplaySourceRefused("REPLAY_SNAPSHOT_UNAVAILABLE");
    }
  }
  if (stamps(source).some((stat, i) => stat?.identity !== before[i]?.identity)) {
    throw new ReplaySourceRefused("SOURCE_CHANGED");
  }
  // SQLite builds its own coordination index from committed frames in the copied WAL.
  return join(copy, SNAPSHOT_FILES[0]);
}

function selectAuthority(workspace: string, input: ReplaySourceInput): { authority: Authority; trust: TrustContext } {
  let pem: string;
  try {
    pem = boundProviderKey(workspace, "ledger-row")?.publicKeyPem
      ?? readContained(workspace, ".amc/keys/monitor_ed25519.pub", 64 * 1024).toString("utf8");
  } catch {
    throw new ReplaySourceRefused("SOURCE_AUTHORITY_REJECTED");
  }
  const fingerprint = sha256Hex(pem);
  const keyId = signingKeyId(pem);
  if (keyId === null) throw new ReplaySourceRefused("SOURCE_AUTHORITY_REJECTED");
  const explicit = input.expectedMonitorFingerprint;
  if (explicit !== undefined && explicit !== fingerprint) throw new ReplaySourceRefused("MONITOR_PIN_MISMATCH");
  let trust: TrustContext;
  try {
    trust = loadTrustContext({
      trustLists: input.trustLists, trustRoots: input.trustRoots,
      env: { ...process.env, AMC_EXPECTED_MONITOR_FINGERPRINT: undefined }
    });
  } catch {
    throw new ReplaySourceRefused("SOURCE_TRUST_LIST_INVALID");
  }
  const pin: TrustPin = { keyId, purposes: ["ledger-row"], origin: explicit !== undefined ? "--expect-monitor" : "source workspace" };
  if (explicit !== undefined) trust = withPins(trust, [pin]);
  const admitted = admitKey({ publicKeyPem: pem, purpose: "ledger-row", signature: "session ledger root", context: trust });
  if (admitted.status === "admitted" && explicit !== undefined) {
    return { authority: { fingerprint, kind: "explicit-pin", trustListId: null }, trust };
  }
  if (admitted.status === "admitted" && admitted.listId !== null) {
    return { authority: { fingerprint, kind: "trust-list", trustListId: admitted.listId }, trust };
  }
  if (admitted.status !== "not-pinned") throw new ReplaySourceRefused("SOURCE_AUTHORITY_REJECTED");
  if (!input.allowSelfReported) throw new ReplaySourceRefused("SOURCE_AUTHORITY_REQUIRED");
  return {
    authority: { fingerprint, kind: "self-reported", trustListId: null },
    trust: withPins({ ...trust, mode: "workspace-self" }, [pin])
  };
}

/** Authenticate the source and retain its read-only view until the destination operation completes. */
export async function withReplaySource<T>(
  input: ReplaySourceInput,
  use: (source: { history: SessionEventHistory; replayWorkspace: string; authority: Authority }) => T | Promise<T>
): Promise<T> {
  const workspace = resolveWorkspace(input.workspace, true);
  const replayWorkspace = resolveWorkspace(input.replayWorkspace, false);
  if (contains(replayWorkspace, workspace) || contains(workspace, replayWorkspace)) {
    throw new ReplaySourceRefused("WORKSPACES_OVERLAP");
  }
  if (!isWorkspace(workspace)) throw new ReplaySourceRefused("SOURCE_NOT_WORKSPACE");
  if (!isWorkspace(replayWorkspace)) throw new ReplaySourceRefused("REPLAY_NOT_WORKSPACE");
  let copy: string;
  try {
    copy = mkdtempSync(join(replayWorkspace, ".amc-replay-source-"));
  } catch {
    throw new ReplaySourceRefused("REPLAY_SNAPSHOT_UNAVAILABLE");
  }
  try {
    let database: string | null;
    try {
      database = snapshotSqlite(workspace, copy);
    } catch (error) {
      if (error instanceof ReplaySourceRefused) throw error;
      throw new ReplaySourceRefused("SOURCE_UNSAFE");
    }
    return await withReadOnlyLedgerSnapshot(workspace, database, () => withEphemeralHighWater(copy, () => {
      const { authority, trust } = selectAuthority(workspace, input);
      const history = loadSessionEventHistoryWithTrust({
        workspace, sessionId: input.sessionId, requireSealed: true,
        expectedMonitorFingerprint: input.expectedMonitorFingerprint
      }, trust);
      if (history.verification.trustRoot.monitorFingerprint !== authority.fingerprint) {
        throw new ReplaySourceRefused("SOURCE_CHANGED");
      }
      return use({ history, replayWorkspace, authority });
    }));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
