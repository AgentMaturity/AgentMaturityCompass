import { readHighWater, recordHighWater, workspaceScope } from "../../src/keys/highWater.js";
import { rotateMonitorKeyInVault } from "../../src/keys/purposeKeys.js";
import { acceptOlderLedgerHead } from "../../src/session/ledgerHeadAcceptance.js";
import { workspaceIdentity } from "../../src/session/ledgerHeadAnchor.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";

/**
 * HP-56: a new ledger-row key (a provider binding, a rotation) changes the workspace identity this machine anchored at
 * the path, and verification reads it as not clean until a person accepts it. Tests that bind a key on purpose accept it
 * here (agent markers stay cleared until the test unstubs its environment), as the owner would with `amc session accept-head --reason`, with a terminal and no agent marker.
 */
export async function acceptHeadAsPerson(workspace: string, reason: string): Promise<void> {
  clearAgentMarkersForTest();
  const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  try { await acceptOlderLedgerHead(workspace, reason, async () => true); }
  finally {
    if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
}

/**
 * A ledger-row rotation whose head anchor was not carried: the rotation completes, then this machine's path record is put
 * back to the identity it left, which is the state a crash before the last step of the carry leaves (and the state a
 * rotation without the old key's signature reaches). Verification then reads `head-anchor-identity-changed`.
 */
export function rotateWithoutCarry(workspace: string, passphrase: string): void {
  const from = workspaceIdentity(workspace);
  rotateMonitorKeyInVault(workspace, passphrase);
  const key = `ledger-head-path:${workspaceScope(workspace)}`;
  if (!recordHighWater(key, (readHighWater(key)?.sequence ?? 0) + 1, from)) throw new Error("fixture: the path record could not be put back");
}
