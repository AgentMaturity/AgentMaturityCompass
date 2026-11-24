import { workspaceOwnKeyIds } from "../claims/evidenceProvenance.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { collectValidationArtifacts } from "./validationArtifacts.js";
import { captureValidationEvidenceKeys } from "./validationEvidenceKeys.js";
import { collectValidationSessions } from "./validationSessions.js";
import type { ValidationCollection, ValidationInput } from "./validationControlEvidence.js";

export async function collectValidationEvidence(input: ValidationInput): Promise<ValidationCollection> {
  const authority = input.validationAuthority ?? captureValidationEvidenceKeys(input.workspace);
  const scoped = { ...input, validationAuthority: authority };
  const session = await collectValidationSessions(scoped);
  const artifacts = collectValidationArtifacts(scoped);
  const ledger = authority.evidenceKeys.find(key => key.purpose === "ledger-row");
  const mappingContext = ledger?.refusal === null ? {
    workspaceId: workspaceIdFromDirectory(input.workspace), since: input.since, now: input.now,
    monitorKeys: [authority.publicKey("ledger-row")],
    reader: () => ({ trustList: authority.trust, ownKeyIds: workspaceOwnKeyIds(input.workspace) })
  } : undefined;
  return {
    verified: [...session.verified, ...artifacts.verified],
    unverifiable: [...session.unverifiable, ...artifacts.unverifiable],
    mappingContext
  };
}
