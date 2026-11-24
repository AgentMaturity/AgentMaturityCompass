import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { regularFileStat, scanRegularFile } from "./fsRegularFile.js";

/**
 * The read-before-edit policy (P4.3).
 *
 * An agent may only edit a file it has read, and only while that file still
 * looks the way it did when it read it. Both halves matter and they defend
 * different things:
 *
 * READ FIRST defends against blind edits. An edit is a find-and-replace over
 * content the model believes is there; performed without reading, it is a
 * guess that either silently matches the wrong thing or fails confusingly.
 *
 * UNCHANGED SINCE defends against everything else. A path is not a stable
 * identity: it can be re-pointed by a symlink, replaced between two calls, or
 * written by another process while the agent was thinking. The recorded
 * content DIGEST is what makes the check about the file rather than the name.
 *
 * Scoped per agent. One agent reading a file must not authorise another's
 * edit — that would make the policy a property of the workspace rather than of
 * what this agent actually knows.
 *
 * A successful write or edit REFRESHES the observation to the version it just
 * produced, so create→edit and edit→edit chains do not demand a re-read of
 * content the agent itself just wrote. Requiring one would train an agent to
 * read reflexively, which defeats the policy by making it noise.
 */

export interface ReadRecord {
  readonly digest: string;
  readonly readAt: number;
  /** The 1-based line ranges shown of these bytes, or null when the whole file was (HP-13: the hint shows only these). */
  readonly seen?: SeenLines;
}

/** 1-based inclusive line ranges a model has been shown, or null for the whole file. */
export type SeenLines = readonly (readonly [number, number])[] | null;

export type EditVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

function digestOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Resolve a path to its real location.
 *
 * Keyed on the canonical path so `./a.txt` and `a.txt` are one entry rather
 * than two, and so a symlink and its target cannot be tracked as different
 * files. Falls back to the given path when the file does not exist yet, which
 * is the normal case for a write.
 */
function canonicalKey(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** HP-36 sixth review: the file's current digest as a held read verified it (null: absent), in place of a read by path. */
export interface LiveDigest { readonly current: string | null }

export class ReadBeforeEditLedger {
  private readonly reads = new Map<string, Map<string, ReadRecord>>();

  /** Record that `agentId` has seen the current contents of `path`. */
  recordRead(agentId: string, path: string, bytes: Buffer): void {
    this.recordReadDigest(agentId, path, digestOf(bytes));
  }

  /** Record a full-file digest obtained by a streamed read; `shown` is the line range it showed, null for all of it. */
  recordReadDigest(agentId: string, path: string, digest: string, shown: readonly [number, number] | null = null): void {
    const perAgent = this.reads.get(agentId) ?? new Map<string, ReadRecord>();
    const key = canonicalKey(path), earlier = perAgent.get(key);
    // Ranges add up only over the same bytes; any read of the whole file, or of other bytes, starts again.
    const same = earlier?.digest === digest;
    // A whole read of these bytes stays whole: a later partial read hides nothing the agent has seen.
    const seen: SeenLines = shown === null || (same && (earlier.seen ?? null) === null) ? null
      : same ? [...earlier.seen!, shown] : [shown];
    perAgent.set(key, { digest, readAt: Date.now(), seen });
    this.reads.set(agentId, perAgent);
  }

  /** HP-29: every file any agent of this toolset read or wrote, as real paths (at most `limit`). */
  touchedPaths(limit = 4096): string[] {
    return [...new Set([...this.reads.values()].flatMap(perAgent => [...perAgent.keys()]))].slice(0, limit);
  }

  /** The lines of the recorded bytes this agent has been shown (null: all of them). */
  seenLines(agentId: string, path: string): SeenLines {
    return this.reads.get(agentId)?.get(canonicalKey(path))?.seen ?? null;
  }

  /**
   * May this agent edit this file right now?
   *
   * Re-reads the file rather than trusting the recorded digest, because the
   * question is whether the file changed and only the file can answer that.
   */
  mayEdit(agentId: string, path: string, snapshotDigest?: string, live?: LiveDigest): EditVerdict {
    const key = canonicalKey(path);
    const record = this.reads.get(agentId)?.get(key);
    if (!record) {
      return { ok: false, reason: `edit requires reading "${path}" first — read the file, then retry` };
    }
    // Bind permission to the bytes used for planning as well as the live file.
    // Otherwise a change away from, and back to, the observation can authorize an unseen snapshot.
    if (snapshotDigest !== undefined && snapshotDigest !== record.digest) {
      return { ok: false, reason: `"${path}" changed since you read it — read it again, then retry` };
    }
    let current: string;
    try {
      // HP-36 sixth review: a confined call passes the digest its held read verified; nothing is read by path here.
      if (live !== undefined && live.current === null) throw Object.assign(new Error("absent"), { code: "ENOENT" });
      current = live !== undefined ? live.current! : scanRegularFile(key).digest;
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? `"${path}" no longer exists — read it again, then retry`
        : (error as Error).message;
      return { ok: false, reason };
    }
    if (current !== record.digest) {
      return { ok: false, reason: `"${path}" changed since you read it — read it again, then retry` };
    }
    return { ok: true };
  }

  /**
   * May this agent write this file?
   *
   * CREATING a file needs no prior read: there is nothing to have read, and
   * refusing would make the first write of every new file impossible.
   * OVERWRITING one does, for the same reason an edit does — a write over
   * content the agent has not seen is a blind destructive act, and the whole
   * point of the policy is that it cannot happen by accident.
   */
  mayWrite(agentId: string, path: string, snapshotDigest?: string, live?: LiveDigest): EditVerdict {
    try {
      if (live !== undefined ? live.current === null : regularFileStat(path) === null) return { ok: true };
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
    return this.mayEdit(agentId, path, snapshotDigest, live);
  }

  /**
   * Whether this agent has an observation for the file at all.
   *
   * Exists so a caller can tell "never read it" from "read it and it changed"
   * without re-deriving the digest.
   */
  hasObserved(agentId: string, path: string): boolean {
    return this.reads.get(agentId)?.has(canonicalKey(path)) === true;
  }

  /** Forget one agent's reads, e.g. when its session ends. */
  forget(agentId: string): void {
    this.reads.delete(agentId);
  }
}
