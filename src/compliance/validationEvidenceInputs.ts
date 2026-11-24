import { collectValidationArtifacts } from "./validationArtifacts.js";
import { collectValidationSessions } from "./validationSessions.js";
import type { ValidationCollection, ValidationInput } from "./validationControlEvidence.js";

export function collectValidationEvidence(input: ValidationInput): ValidationCollection {
  const session = collectValidationSessions(input);
  const artifacts = collectValidationArtifacts(input);
  return {
    verified: [...session.verified, ...artifacts.verified],
    unverifiable: [...session.unverifiable, ...artifacts.unverifiable]
  };
}
