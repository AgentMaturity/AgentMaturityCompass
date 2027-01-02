import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { LeasePayload } from "../leases/leaseSchema.js";
import { boundedRead } from "../utils/boundedRead.js";
import { readContainedStream, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const keyPath = ".amc/trace-session-link.key";
export const sessionAttributes = Object.freeze(["session.id", "gen_ai.conversation.id", "conversation.id"]);
const linkedAttributes = Object.freeze([...sessionAttributes, "langsmith.metadata.thread_id"]);
export const sourceSessionPolicy = sha256Hex(canonicalize({
  version: 1, attributes: linkedAttributes, method: "hmac-sha256", input: "one-consistent-resource-or-span-string",
  scope: ["workspace", "project", "agent", "region", "traffic"], maxBytes: 1024,
}));
export const sourceSessionSchema = z.strictObject({
  policySha256: z.literal(sourceSessionPolicy), digest: z.string().regex(/^[0-9a-f]{64}$/)
});
type SourceSession = z.infer<typeof sourceSessionSchema>;

function readKey(workspace: string): Buffer | null {
  return readContainedStream(workspace, keyPath, (fd, stat) => {
    if (stat.size !== 32 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
      throw new Error("The conversation link key requires 32 private bytes.");
    }
    const bytes = boundedRead(fd, 32);
    if (bytes.length !== 32) throw new Error("Incomplete conversation link key.");
    return bytes;
  });
}

/** Only the issuer creates a key. A concurrent first issuer cannot replace one already in use. */
export function sessionKeyForLease(workspace: string): string {
  const existing = readKey(workspace);
  if (existing) return sha256Hex(existing);
  const key = randomBytes(32);
  writeContained(workspace, keyPath, key, 0o600, "create");
  return sha256Hex(key);
}

const identifier = z.strictObject({stringValue: z.string()});

/** Undefined denotes missing metadata. Null refuses an ambiguous or malformed link. */
function sessionId(resource: unknown, span: unknown): string | null | undefined {
  let value: string | undefined;
  for (const attributes of [resource, span]) {
    if (!Array.isArray(attributes)) continue;
    const seen = new Set<string>();
    for (const attribute of attributes) {
      if (!linkedAttributes.includes(attribute?.key)) continue;
      if (seen.has(attribute.key)) return null;
      seen.add(attribute.key);
      const result = identifier.safeParse(attribute.value);
      if (!result.success) return null;
      const id = result.data.stringValue;
      if (!id.trim() || Buffer.byteLength(id) > 1024 || (value !== undefined && value !== id)) return null;
      value = id;
    }
  }
  return value;
}

/** The receiver seal still covers a single upload. Only an explicit signed enrollment joins source conversations. */
export function sourceSessionLinker(workspace: string, lease: LeasePayload,
  enrollment: { projectId: string; region?: string; sessionKeyId?: string }) {
  if (!enrollment.sessionKeyId) return undefined;
  const key = readKey(workspace);
  if (!key || sha256Hex(key) !== enrollment.sessionKeyId) throw new Error("Conversation link key unavailable.");
  const scope = [sourceSessionPolicy, lease.workspaceId, enrollment.projectId, lease.agentId,
    enrollment.region ?? null, lease.claimKind ?? "unclassified"];
  return (resource: unknown, span: unknown): SourceSession | null | undefined => {
    const value = sessionId(resource, span);
    if (value == null) return value;
    const digest = createHmac("sha256", key).update(canonicalize([...scope, value])).digest("hex");
    return { policySha256: sourceSessionPolicy, digest };
  };
}
