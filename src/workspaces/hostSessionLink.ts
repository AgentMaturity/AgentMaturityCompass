import { createHash, randomBytes } from "node:crypto";
import { canonicalize } from "../utils/json.js";
import { createHostSessionRow, getHostSessionRow } from "./hostDb.js";
import { issueHostSessionToken } from "./hostAuth.js";

type SessionRow = NonNullable<ReturnType<typeof getHostSessionRow>>;
export type HostSessionLink = { id: string; digest: string };

/** A child session can never extend its parent, inherit a different identity or outlive sign-out. */
export function hostSessionLink(row: Omit<SessionRow, "lastSeenTs" | "revoked">): HostSessionLink {
  const { sessionId, userId, authType, providerId, csrfToken, issuedTs, expTs } = row;
  const fixed = canonicalize({ sessionId, userId, authType, providerId, csrfToken, issuedTs, expTs });
  return { id: sessionId, digest: createHash("sha256").update(fixed).digest("hex") };
}

export function parentSessionCurrent(hostDir: string, userId: string, parent: HostSessionLink): boolean {
  const row = getHostSessionRow(hostDir, parent.id);
  return !!row && !row.revoked && row.userId === userId && Date.now() < row.expTs && hostSessionLink(row).digest === parent.digest;
}

export function issueTrackedHostSession(input: Parameters<typeof issueHostSessionToken>[0]) {
  const issued = issueHostSessionToken(input);
  const { nonce, userId, issuedTs, expiresTs } = issued.payload;
  createHostSessionRow({ hostDir: input.hostDir, sessionId: "local_" + nonce, userId, issuedTs, expTs: expiresTs,
    csrfToken: randomBytes(32).toString("hex"), authType: "LOCAL" });
  return issued;
}

export function legacyHostSessionLink(hostDir: string, payload: ReturnType<typeof issueHostSessionToken>["payload"]) {
  const row = getHostSessionRow(hostDir, "local_" + payload.nonce);
  if (!row || row.revoked || row.userId !== payload.userId || row.authType !== "LOCAL" || row.providerId !== null ||
      row.issuedTs !== payload.issuedTs || row.expTs !== payload.expiresTs || Date.now() >= row.expTs) return null;
  return hostSessionLink(row);
}
