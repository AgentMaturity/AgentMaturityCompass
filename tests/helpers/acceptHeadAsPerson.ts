import { acceptOlderLedgerHead } from "../../src/session/ledgerHeadAcceptance.js";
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
