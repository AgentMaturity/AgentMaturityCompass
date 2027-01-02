import { randomBytes } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { isActionClass } from "../governor/actionCatalog.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { containedExists, ensureContainedDir, listContainedDir, readContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { secretEquals } from "../utils/secretEquals.js";
import type { AgentTokenGrant, AgentTokenGrantSource, AgentTokenRecord } from "./studioState.js";

const STUDIO = ".amc/studio";
const DIR = STUDIO + "/agent.tokens";
const META_VERSION = 2;
const HEX = /^[a-f0-9]{64}$/;

type Entry = { staticGrantId: string; id: string; digest: string; stamp: string; record: AgentTokenRecord };
type Index = { stamp: string; byId: Map<string, Entry>; byPrefix: Map<string, Entry[]> };
const indexes = new Map<string, Index>();

function files(id: string) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,229}$/.test(id)) throw new Error("Invalid agent token name.");
  const token = `${DIR}/${id}.token`;
  return { token, meta: token + ".meta.json" };
}

export function tokenPaths(workspace: string, id: string) {
  const { token, meta } = files(id);
  return { tokenPath: join(workspace, token), metaPath: join(workspace, meta) };
}

function stamp(path: string, directory = false): string {
  const s = lstatSync(path, { bigint: true });
  if (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) throw new Error("Unsafe agent token storage.");
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join("/");
}

function pairStamp(workspace: string, id: string) {
  const { tokenPath, metaPath } = tokenPaths(workspace, id);
  return stamp(tokenPath) + ":" + stamp(metaPath);
}

function locked<T>(workspace: string, operation: () => T): T {
  const root = ensureContainedDir(workspace, STUDIO);
  return withControlFileLock({ root, name: "agent-tokens", operation });
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function load(workspace: string, id: string): Entry {
  const { token, meta } = files(id);
  const before = pairStamp(workspace, id);
  const value = readContained(workspace, token, 256).toString("utf8").trim();
  const details = JSON.parse(readContained(workspace, meta, 65536).toString("utf8"));
  if (!details || details.agentId !== id || before !== pairStamp(workspace, id)) throw new Error("Invalid agent token metadata.");
  const legacy = HEX.test(value);
  const digest = legacy ? sha256Hex(value) : value.startsWith("sha256:") ? value.slice(7) : "";
  if (!HEX.test(digest) || (!(legacy && details.tokenSha256 === undefined) && !secretEquals(details.tokenSha256, digest)))
    throw new Error("Agent token and grant do not match.");
  if (legacy) {
    // The cross-process lock prevents migration from undoing a concurrent rotation. Either step is restartable.
    writeContained(workspace, meta, JSON.stringify({ ...details, tokenSha256: digest }, null, 2), 0o600);
    writeContained(workspace, token, "sha256:" + digest + "\n", 0o600);
  }
  const current = details.v === META_VERSION && details.grantedBy && typeof details.grantedBy === "object";
  const record: AgentTokenRecord = {
    scopes: list(details.scopes),
    executeActionClasses: current ? list(details.executeActionClasses).filter(isActionClass) : [],
    grantedBy: current ? details.grantedBy as AgentTokenGrantSource : {
      kind: "legacy-unconditional", reason: "agent token meta predates action-class grants (v1); re-issue the token"
    }
  };
  const staticGrantId = sha256Hex(JSON.stringify([id, digest, record]));
  return { id, digest, record, staticGrantId, stamp: legacy ? pairStamp(workspace, id) : before };
}

export function mintToken(workspace: string, id: string, grant: () => AgentTokenGrant, rotate: boolean):
  AgentTokenRecord & { tokenPath: string; token?: string } {
  const { token, meta } = files(id);
  const key = resolve(workspace);
  const tokenPath = join(workspace, token);
  return locked(workspace, () => {
    indexes.delete(key);
    if (!rotate && containedExists(workspace, token)) return { ...load(workspace, id).record, tokenPath };
    const { scopes, executeActionClasses, grantedBy } = grant();
    const bearer = randomBytes(32).toString("hex");
    const digest = sha256Hex(bearer);
    const details = { v: META_VERSION, agentId: id, issuedTs: Date.now(), tokenSha256: digest, scopes, executeActionClasses, grantedBy };
    // A partial rotation has no matching grant and cannot authorize requests.
    writeContained(workspace, token, "sha256:" + digest + "\n", 0o600);
    writeContained(workspace, meta, JSON.stringify(details, null, 2), 0o600);
    return { ...load(workspace, id).record, tokenPath, token: bearer };
  });
}

function rebuild(key: string): Index {
  return locked(key, () => {
    const byId = new Map<string, Entry>();
    const byPrefix = new Map<string, Entry[]>();
    for (const file of listContainedDir(key, DIR)) {
      if (!file.endsWith(".token")) continue;
      try {
        const entry = load(key, file.slice(0, -6));
        byId.set(entry.id, entry);
        const prefix = entry.digest.slice(0, 12);
        const bucket = byPrefix.get(prefix) ?? [];
        bucket.push(entry);
        byPrefix.set(prefix, bucket);
      } catch {
        // Old interrupted writes can leave a usable bearer with no readable grant. Retire it under the same lock.
        try {
          const { token } = files(file.slice(0, -6));
          const old = readContained(key, token, 256).toString("utf8").trim();
          if (HEX.test(old)) {
            writeContained(key, token, "disabled:sha256:" + sha256Hex(old) + "\n", 0o600);
            process.stderr.write(`Disabled incomplete credential ${file}. Rotate it or use a lease.\n`);
          }
        } catch { /* Unsafe or inaccessible paths are never followed. */ }
      }
    }
    const index = { stamp: stamp(join(key, DIR), true), byId, byPrefix };
    if (indexes.size >= 64) indexes.delete(indexes.keys().next().value!);
    indexes.set(key, index);
    return index;
  });
}

/** Load and migrate valid legacy pairs before Studio starts accepting requests. */
export function prepareAgentTokenIndex(workspace: string): void {
  const key = resolve(workspace);
  indexes.delete(key);
  if (existsSync(join(key, DIR))) rebuild(key);
}

/** Atomic replacement changes the directory stamp. Edits in place are checked on the matching pair. */
function lookup(workspace: string, select: (index: Index) => Entry | undefined): Entry | undefined {
  const key = resolve(workspace);
  try {
    const dir = join(key, DIR);
    const cached = indexes.get(key);
    const index = cached?.stamp === stamp(dir, true) ? cached : rebuild(key);
    const entry = select(index);
    if (!entry) return undefined;
    if (entry.stamp === pairStamp(key, entry.id) && index.stamp === stamp(dir, true)) return entry;
    return select(rebuild(key));
  } catch {
    indexes.delete(key);
    return undefined;
  }
}

export function indexedGrant(workspace: string, id: string) {
  const entry = lookup(workspace, index => index.byId.get(id));
  if (!entry) throw new Error(`Agent token missing or invalid for ${id}. Rotate it or use a lease.`);
  return { ...structuredClone(entry.record), staticGrantId: entry.staticGrantId };
}

export function matchAgent(workspace: string, token: string) {
  if (!HEX.test(token)) return null;
  const digest = sha256Hex(token);
  const entry = lookup(workspace, index => {
    const matches = index.byPrefix.get(digest.slice(0, 12))?.filter(candidate => secretEquals(digest, candidate.digest));
    return matches?.length === 1 ? matches[0] : undefined;
  });
  return entry ? { agentId: entry.id, staticGrantId: entry.staticGrantId, ...structuredClone(entry.record) } : null;
}
