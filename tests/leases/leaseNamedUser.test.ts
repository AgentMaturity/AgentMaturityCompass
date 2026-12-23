import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { checkLease } from "../../src/actions/authorize.js";
import { addUser, initUsersConfig, revokeUser, setUserRoles } from "../../src/auth/authApi.js";
import type { UserRecord } from "../../src/auth/userSchema.js";
import { issueChildLease, issueSessionLease } from "../../src/leases/delegatedLease.js";
import { revokeLeaseForCli, verifyLeaseForCli } from "../../src/leases/leaseCli.js";
import { issueLeaseToken } from "../../src/leases/leaseSigner.js";
import type { LeasePayload } from "../../src/leases/leaseSchema.js";
import { revokedLeaseIdSet } from "../../src/leases/leaseStore.js";
import { verifyLeaseToken } from "../../src/leases/leaseVerifier.js";
import { newWorkspace } from "../catalog/l0/workspaces.js";

/** A lease issued for a user is that user's authority: it verifies only while they are active in a users.yaml that verifies. */
const ENDED = "lease refused: the user it was issued for is not an active user";
const UNKNOWN = "lease refused: the user list cannot be verified, so the user this lease was issued for cannot be checked";
const password = "named-user-fixture-Passw0rd!";
let workspace = "", person: UserRecord, colleague: UserRecord;

const base = { ttlMs: 3_600_000, scopes: ["toolhub:execute" as const], routeAllowlist: ["/native-task"], modelAllowlist: ["*"], maxTokensPerMinute: 10,
  maxRequestsPerMinute: 10, maxCostUsdPerDay: null, agentId: "default" };
const lease = (userId?: string, extra: { ttlMs?: number } = {}) =>
  issueLeaseToken({ workspace, ...base, ...extra, ...(userId ? { principal: { userId } } : {}) }).token;
const verify = (token: string) => verifyLeaseToken({ workspace, token, revokedLeaseIds: revokedLeaseIdSet(workspace) });
const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as LeasePayload;
const usersFile = () => join(workspace, ".amc", "users.yaml");
const switchOff = () => revokeUser({ workspace, username: person.username });

beforeEach(() => {
  workspace = newWorkspace("amc-lease-named-user-");
  initUsersConfig({ workspace, username: "first-owner", password });
  person = addUser({ workspace, username: "second-owner", roles: ["OWNER"], password });
  colleague = addUser({ workspace, username: "third-owner", roles: ["OWNER"], password });
}, 120_000);

describe("a lease that names a user", () => {
  it("ends when the user is switched off, and so do the leases handed on from it", () => {
    const own = lease(person.userId), other = lease(colleague.userId);
    const session = issueSessionLease({ workspace, ...base, principalKey: `LOCAL_USER:${person.userId}` }).token;
    const child = issueChildLease(workspace, session, { runAs: "helper" });
    expect(child).not.toBe(session);
    for (const token of [own, session, child, other]) expect(verify(token)).toMatchObject({ ok: true });
    switchOff();
    for (const token of [own, session, child]) expect(verify(token)).toMatchObject({ ok: false, error: ENDED });
    expect(verify(other)).toMatchObject({ ok: true });
    expect(verifyLeaseForCli({ workspace, token: own })).toMatchObject({ ok: false, error: ENDED });
    expect(checkLease({ workspace, agentId: "default" }, own)).toMatchObject({ ok: false, failures: ["principal_unresolved"] });
  });

  it("is refused for a user the list does not hold and while the list does not verify", () => {
    const own = lease(person.userId);
    expect(verify(lease("user_nobody"))).toMatchObject({ ok: false, error: ENDED });
    writeFileSync(usersFile(), `${readFileSync(usersFile(), "utf8")}# edited\n`);
    expect(verify(own)).toMatchObject({ ok: false, error: UNKNOWN });
    expect(checkLease({ workspace, agentId: "default" }, own)).toMatchObject({ ok: false, failures: ["authority_store_unavailable"] });
    rmSync(usersFile());
    expect(verify(own)).toMatchObject({ ok: false, error: UNKNOWN });
    for (const words of [ENDED, UNKNOWN]) expect(words).not.toMatch(new RegExp(`${person.username}|${person.userId}`));
  });

  it("keeps working after a role change, and every other refusal keeps its reason", () => {
    const own = lease(person.userId), short = lease(person.userId, { ttlMs: 60_000 });
    setUserRoles({ workspace, username: person.username, roles: ["VIEWER"] });
    expect(verify(own)).toMatchObject({ ok: true });
    switchOff();
    const [payload, signature] = own.split(".") as [string, string];
    expect(verify(`${payload}.${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`)).toMatchObject({ ok: false, error: "signature verification failed" });
    const now = Date.now;
    try {
      Date.now = () => now() + 120_000;
      expect(verify(short)).toMatchObject({ ok: false, error: "lease expired" });
    } finally { Date.now = now; }
    const { leaseId } = payloadOf(own);
    revokeLeaseForCli({ workspace, leaseId, reason: "left", token: own });
    expect(revokedLeaseIdSet(workspace).has(leaseId)).toBe(true);
    expect(verify(own)).toMatchObject({ ok: false, error: "lease revoked" });
  });
});

it("a lease that names no one does not read the user list", () => {
  const unnamed = lease();
  switchOff();
  expect(verify(unnamed)).toMatchObject({ ok: true });
  writeFileSync(usersFile(), "not a user list");
  expect(verify(unnamed)).toMatchObject({ ok: true });
  rmSync(usersFile());
  expect(verify(unnamed)).toMatchObject({ ok: true });
});
