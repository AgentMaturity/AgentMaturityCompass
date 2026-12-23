import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { publishWorkloadTrustConfig, workloadTrustConfigSchema } from "../../src/identity/workload/workloadTrust.js";
import { issueChildLease, issueSessionLease } from "../../src/leases/delegatedLease.js";
import { leaseRunIdentity } from "../../src/leases/leaseRunIdentity.js";
import { issueLeaseToken, type IssueLeaseInput } from "../../src/leases/leaseSigner.js";
import { inspectLeaseToken, verifyLeaseToken } from "../../src/leases/leaseVerifier.js";
import { revokedLeaseIdSet } from "../../src/leases/leaseStore.js";
import { newWorkspace } from "../catalog/l0/workspaces.js";

function fixture() {
  const workspace = newWorkspace("amc-lease-identity-");
  const { owner } = initUsersConfig({ workspace, username: "private-operator-name", password: "local-test-password-only" });
  const input: IssueLeaseInput = { workspace, agentId: "default", ttlMs: 3_600_000, scopes: ["toolhub:execute"],
    executeActionClasses: ["READ_ONLY", "WRITE_LOW"], routeAllowlist: ["/native-task"], modelAllowlist: ["*"],
    maxTokensPerMinute: 1000, maxRequestsPerMinute: 10, maxCostUsdPerDay: null };
  const identify = (token: string, check = verifyLeaseToken) => {
    const verified = check({ workspace, token, revokedLeaseIds: revokedLeaseIdSet(workspace) });
    expect(verified.ok, verified.error).toBe(true);
    const identity = leaseRunIdentity(workspace, verified.payload!, "x-amc-lease");
    const serialized = JSON.stringify(identity);
    expect(serialized).not.toMatch(/private-operator-name|"(?:source|provenance|claimKind)":/);
    for (const privatePart of token.split(".")) expect(serialized).not.toContain(privatePart);
    return identity;
  };
  return { workspace, input, userId: owner.userId, principalKey: `LOCAL_USER:${owner.userId}`, identify };
}

test("a verified parent and its child retain one triggering principal while the acting name changes", () => {
  const { workspace, input, userId, principalKey, identify } = fixture();
  const parent = issueSessionLease({ ...input, principalKey });
  const triggering = { kind: "human", identityProvider: "LOCAL_USER", subject: userId };
  expect(identify(parent.token)).toEqual({ schema: "amc.run-identity/v1",
    acting: { agentId: "default", runAs: "default", spiffeId: null }, triggering, triggeringBasis: "delegation-chain",
    credential: { type: "lease", version: 2, leaseId: parent.payload.leaseId, carrier: "x-amc-lease", delegationChainDigest: parent.chain!.digest } });
  const child = issueChildLease(workspace, parent.token, { runAs: "default/sub-1", allowedActionClasses: ["READ_ONLY"] });
  expect(identify(child)).toMatchObject({ triggering, triggeringBasis: "delegation-chain",
    acting: { agentId: "default", runAs: "default/sub-1", spiffeId: null } });
});

test("a declared service is distinct from a user", async () => {
  const { workspace, input, identify } = fixture();
  await publishWorkloadTrustConfig(workspace, workloadTrustConfigSchema.parse({ v: 1, services: ["svc-nightly"] }));
  const issued = issueSessionLease({ ...input, principalKey: null, serviceId: "svc-nightly" });
  expect(identify(issued.token)).toMatchObject({ triggering: { kind: "service", serviceId: "svc-nightly" }, triggeringBasis: "delegation-chain" });
});

test("private or credential-shaped identifiers are pseudonymized before recording", async () => {
  const { workspace, input, identify } = fixture();
  const privateId = "example.person@example.invalid";
  await publishWorkloadTrustConfig(workspace, workloadTrustConfigSchema.parse({ v: 1, services: [privateId] }));
  const service = issueSessionLease({ ...input, principalKey: null, serviceId: privateId });
  const identity = identify(service.token);
  expect(identity.triggering).toMatchObject({ kind: "service", serviceId: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
  expect(JSON.stringify(identity)).not.toContain(privateId);
  for (const userId of [privateId, "Example Person", "sk-test-should-never-reach-the-evidence"]) {
    // No user has these names, so the lease itself would not be admitted: only the record of it is checked here.
    const user = identify(issueLeaseToken({ ...input, principal: { userId } }).token, inspectLeaseToken);
    expect(user.triggering).toMatchObject({ kind: "user", subject: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
    expect(JSON.stringify(user)).not.toContain(userId);
  }
});

test("a version-one credential can name a local account without proving that it is human", () => {
  const { input, userId, identify } = fixture();
  expect(identify(issueLeaseToken({ ...input, principal: { userId } }).token)).toMatchObject({
    triggering: { kind: "user", identityProvider: "LOCAL_USER", subject: userId }, triggeringBasis: "lease-principal",
    credential: { version: 1, delegationChainDigest: null } });
  expect(identify(issueLeaseToken(input).token)).toMatchObject({ triggering: null, triggeringBasis: "none-named" });
});

test("a delegation record lost or replaced after verification never supplies a guessed principal", () => {
  const { workspace, input, principalKey, identify } = fixture();
  const parent = issueSessionLease({ ...input, principalKey });
  identify(parent.token);
  const path = join(workspace, ".amc/delegation/chains", parent.chain!.digest + ".json");
  renameSync(path, path + ".absent");
  const missing = { triggering: null, triggeringBasis: "delegation-chain-unavailable", acting: { runAs: "default" } };
  expect(leaseRunIdentity(workspace, parent.payload, null)).toMatchObject(missing);
  const swapped = structuredClone(parent.chain!);
  writeFileSync(path, JSON.stringify({ ...swapped, links: swapped.links.map(link =>
    ({ ...link, principal: { kind: "service", serviceId: "another-service" } })) }));
  expect(leaseRunIdentity(workspace, parent.payload, null)).toMatchObject(missing);
});
