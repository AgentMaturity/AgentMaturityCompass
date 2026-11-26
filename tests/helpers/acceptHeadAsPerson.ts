import { vi } from "vitest";
import { readHighWater, recordHighWater, workspaceScope } from "../../src/keys/highWater.js";
import { rotateMonitorKeyInVault } from "../../src/keys/purposeKeys.js";
import { acceptOlderLedgerHead } from "../../src/session/ledgerHeadAcceptance.js";
import { publishSessionQuarantine } from "../../src/session/sessionOrphanRepair.js";
import { workspaceIdentity } from "../../src/session/ledgerHeadAnchor.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";

/**
 * `amc session accept-head` as it runs at a terminal: no agent marker, a TTY on stdin, and the vault passphrase typed at
 * its own prompt (HP-56 review F2: never taken from AMC_VAULT_PASSPHRASE, which is unset for the call and put back).
 */
export async function acceptAtTerminal(workspace: string, reason: string,
  confirm: (lines: readonly string[]) => Promise<boolean> = async () => true): ReturnType<typeof acceptOlderLedgerHead> {
  clearAgentMarkersForTest();
  const passphrase = process.env.AMC_VAULT_PASSPHRASE ?? "";
  const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  try { return await acceptOlderLedgerHead(workspace, reason, confirm, { ask: async () => passphrase }); }
  finally {
    if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  }
}

/** `amc session verify --quarantine|--unquarantine` as it runs at a terminal, with the passphrase typed (see acceptAtTerminal). */
export async function quarantineAtTerminal(workspace: string, sessionId: string, action: "quarantine" | "unquarantine",
  options: Parameters<typeof publishSessionQuarantine>[3] = {}): ReturnType<typeof publishSessionQuarantine> {
  clearAgentMarkersForTest();
  const passphrase = process.env.AMC_VAULT_PASSPHRASE ?? "";
  const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  try { return await publishSessionQuarantine(workspace, sessionId, action, options, { ask: async () => passphrase }); }
  finally {
    if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  }
}

/** HP-56: a new ledger-row key (a provider binding, a rotation) changes the workspace identity; a person accepts it. */
export async function acceptHeadAsPerson(workspace: string, reason: string): Promise<void> {
  await acceptAtTerminal(workspace, reason);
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
