import { join } from "node:path";
import { z } from "zod";
import { captureRawConfigPairForAsync, verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { getMode } from "../mode/mode.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { sha256Hex } from "../utils/hash.js";
import { pathExists } from "../utils/fs.js";

export const quietRequest = z.object({
  agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/),
  everyHours: z.number().int().min(1).max(168).nullable()
}).strict();
const rule = quietRequest.extend({ ownerId: z.string().min(1), signedAt: z.number().int().nonnegative() });
const signature = z.object({ signer: z.literal("auditor"), digestSha256: z.string().length(64),
  signature: z.string().min(1), signedTs: z.number() }).strict();
const file = (workspace: string, id: string) => join(workspace, ".amc", "quiet-" + id + ".json");

export async function saveQuietRule(workspace: string, agentId: string, everyHours: number | null, ownerId: string,
  revalidate: () => boolean): Promise<void> {
  const body = rule.parse({ agentId, everyHours, ownerId, signedAt: Date.now() });
  const pair = captureRawConfigPairForAsync(workspace, file(workspace, agentId), Buffer.from(JSON.stringify(body)), {
    beforePublish() {
      if (getMode(workspace) === "agent" || !revalidate()) throw new Error("Sign in as an owner to set this interval.");
    }
  });
  (await pair.prepare()).publish();
}

export interface QuietStatus {
  quietKnown: boolean;
  quiet: { everyHours: number; lastRecordTs: number | null; overdueSinceTs: number | null } | null;
}

/** No first record means no basis for claiming that an agent is late. */
export function quietStatus(workspace: string, agentId: string, lastRecordTs: number | null, now: number): QuietStatus {
  const none = { quiet: null, quietKnown: true };
  if (!quietRequest.shape.agentId.safeParse(agentId).success) return none;
  const path = file(workspace, agentId);
  try {
    if (!pathExists(path) && !pathExists(path + ".sig")) return none;
    const pair = captureOrgPairs([path]);
    const bytes = orgPairBytes(pair, path), sidecar = orgPairBytes(pair, path + ".sig");
    if (!bytes || !sidecar) throw new Error();
    const sig = signature.parse(JSON.parse(sidecar.toString("utf8")));
    const digest = sha256Hex(bytes);
    if (digest !== sig.digestSha256 || !verifyRawConfigSignature(workspace, digest, sig.signature)) throw new Error();
    const value = rule.parse(JSON.parse(bytes.toString("utf8")));
    if (value.agentId !== agentId) throw new Error();
    if (value.everyHours === null) return none;
    const due = lastRecordTs === null ? null : lastRecordTs + value.everyHours * 3_600_000;
    return { quietKnown: true, quiet: { everyHours: value.everyHours, lastRecordTs,
      overdueSinceTs: due !== null && now >= due ? due : null } };
  } catch { return { quietKnown: false, quiet: null }; }
}
