import { realpathSync } from "node:fs";
import { workspaceOwnKeyIds } from "../claims/evidenceProvenance.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { collectValidationArtifacts } from "./validationArtifacts.js";
import { captureValidationEvidenceKeys } from "./validationEvidenceKeys.js";
import { captureValidationLedgerSnapshot, ensureValidationInputsStable } from "./validationSessionStore.js";
import { collectValidationSessions } from "./validationSessions.js";
import type { ValidationCollection, ValidationInput } from "./validationControlEvidence.js";

export async function collectValidationEvidence(input: ValidationInput): Promise<ValidationCollection> {
  const workspace = realpathSync(input.workspace);
  const authority = input.validationAuthority ?? captureValidationEvidenceKeys(workspace);
  const scoped = { ...input, workspace, validationAuthority: authority };
  const unchanged = ensureValidationInputsStable(workspace);
  const snapshot = captureValidationLedgerSnapshot(workspace);
  let session: ValidationCollection, artifacts: ValidationCollection;
  try {
    session = await collectValidationSessions(scoped, snapshot?.ledger ?? null);
    artifacts = collectValidationArtifacts(scoped, snapshot?.ledger ?? null);
    unchanged();
  } finally {
    snapshot?.close();
  }
  const ledger = authority.evidenceKeys.find(key => key.purpose === "ledger-row");
  const mappingContext = ledger?.refusal === null ? {
    workspaceId: workspaceIdFromDirectory(workspace), since: input.since, now: input.now,
    monitorKeys: [authority.publicKey("ledger-row")],
    reader: () => ({ trustList: authority.trust, ownKeyIds: workspaceOwnKeyIds(workspace) })
  } : undefined;
  return {
    verified: [...session.verified, ...artifacts.verified],
    unverifiable: [...session.unverifiable, ...artifacts.unverifiable],
    served: session.served ?? [],
    servedUnattributed: session.servedUnattributed ?? 0,
    mappingContext
  };
}
