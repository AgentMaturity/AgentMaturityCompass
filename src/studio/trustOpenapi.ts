import { flag, integer, number, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const label = { ...text, minLength: 1 };
const secret = { ...label, writeOnly: true, format: "password" };
const ttlHours = { ...number, exclusiveMinimum: 0 };
const claims = { type: "array", items: object({ dimension: text, score: number,
  level: { ...text, enum: ["L0", "L1", "L2", "L3", "L4", "L5"] },
  evidenceCount: integer, observedShare: { ...number, minimum: 0, maximum: 1 }, lastAssessedAt: number
}, ["dimension", "score", "level", "evidenceCount", "observedShare", "lastAssessedAt"]) };
const responses = { "400": { description: "Check required fields and values." } };

export function trustClaimOperations(): Paths {
  return protectedEndpoints("Trust claims", [
    { method: "GET", path: "/score/lane/safety-research/questions", summary: "List the questions in the safety research lane",
      data: object({ count: integer, questionIds: stringList }) },
    { method: "GET", path: "/score/trust/decay-presets", summary: "List industry settings for how scores age",
      data: object({ count: integer, presets: object({}) }) },
    { method: "POST", path: "/score/trust/create-claim", status: 201, summary: "State the latest trusted diagnostic score for an audience",
      description: "The score comes from a trusted diagnostic run in the workspace. The caller supplies the signing secret and identity fields. Anyone with that secret can sign, so the signature alone cannot establish an independent assessment.",
      body: object({ agentId: label, publicKeyHash: label, issuingWorkspace: label, audience: label, sharedSecret: secret,
        amcPassportId: label, ttlHours }, ["agentId", "publicKeyHash", "issuingWorkspace", "audience", "sharedSecret"]),
      responses: { ...responses, "409": { description: "No trusted diagnostic run is available." } } },
    { method: "POST", path: "/passport/trust-token/issue", status: 201, summary: "Sign claims supplied by the caller",
      description: "The caller supplies both the claims and the shared secret. Treat these statements as self-reported. The issuer can include the local workspace path when workspaceId is omitted.",
      body: object({ agentId: label, claims, secret, workspaceId: text, publicKeyHash: text, displayName: text, passportId: text,
        ttlHours }, ["agentId", "claims", "secret"]), responses,
      data: object({ version: text, tokenId: text, issuer: object({}), subject: object({}), claims, issuedAt: number,
        expiresAt: number, signature: text }) }
  ]);
}

const warning = { zeroKnowledge: { ...flag, const: false }, warning: text };
const demo = "Demonstration only. Use disposable synthetic inputs. ";
const unsound = demo + "This construction cannot establish a zero-knowledge proof. Never count it as evidence.";
export function privacyDemoOperations(): Paths {
  return protectedEndpoints("Privacy demonstrations", [
    { method: "POST", path: "/vault/zk/range-proof", summary: "View a simulated range statement", description: unsound,
      body: object({ value: number, threshold: number, agentId: text }, ["value", "threshold"]),
      data: object(warning, ["zeroKnowledge", "warning"]), responses },
    { method: "POST", path: "/vault/zk/verify", summary: "Inspect a simulated statement", description: unsound,
      body: object({ proof: object({}) }, ["proof"]),
      data: object({ ...warning, valid: flag }, ["valid", "zeroKnowledge", "warning"]), responses },
    { method: "POST", path: "/vault/zk/commitment", summary: "See how a commitment is represented",
      description: demo + "The response exposes the input and blinding factor.",
      body: object({ value: number }, ["value"]), data: object({ commitment: text, blindingFactor: text, value: text }), responses },
    { method: "POST", path: "/vault/zk/secret-share", summary: "Split a sample number into shares",
      description: demo + "All shares return to the same caller. Never supply real secrets.",
      body: object({ secret: number, threshold: integer, totalShares: integer }, ["secret", "threshold", "totalShares"]),
      data: object({ shares: { type: "array", items: object({ index: integer, value: text, partyId: text }) } }), responses }
  ]);
}
