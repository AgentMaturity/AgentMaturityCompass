/**
 * Where this machine files a session start's verified mark (sessionStartMark.ts) in its high-water store. Split out so
 * the delegated ledger writer (src/keys/operationalUsageFloor.ts) can read the same mark without the start's verifier.
 *
 * The key names the workspace identity, the head anchor epoch (so `amc session accept-head` starts over), a clock
 * counter (so a mark dated in the future can be replaced after a full pass), the store's first row and a digest of the
 * start's trust (a new pin, distrust or revocation starts over).
 */
import { readHighWater, workspaceScope } from "../keys/highWater.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { readHeadMark, workspaceIdentity } from "./ledgerHeadAnchor.js";

export function trustDigest(trust: TrustContext): string {
  return sha256Hex(canonicalize({
    pins: trust.explicitPins.map(pin => `${pin.keyId}:${[...pin.purposes].sort().join(",")}`).sort(),
    distrust: trust.distrust.map(entry => `${entry.keyId}:${entry.distrustedFrom ?? "always"}`).sort()
  }));
}

/**
 * Marks only rise, so a mark recorded while the clock was ahead cannot be lowered. After a full pass under the current
 * clock re-established everything such a mark claims, the start raises this counter, which files later marks under a new
 * key. Only that full pass raises it; an incremental pass never does.
 */
export const clockKey = (workspace: string, identity: string) => `session-start-clock:sqlite:${workspaceScope(workspace)}:${identity.slice(0, 32)}`;

export function markKeys(workspace: string, trust: TrustContext, genesis: string): { rows: string; sessions: string; full: string; summary: string } {
  const identity = workspaceIdentity(workspace), { epoch } = readHeadMark(workspace, "sqlite", identity);
  const clock = readHighWater(clockKey(workspace, identity))?.sequence ?? 0;
  const base = `session-start-verified-v2:sqlite:${workspaceScope(workspace)}:${identity.slice(0, 32)}#${epoch}~${clock}:${genesis.slice(0, 16)}:${trustDigest(trust).slice(0, 16)}`;
  return { rows: `${base}:rows`, sessions: `${base}:sessions`, full: `${base}:full`, summary: `${base}:summary` };
}
