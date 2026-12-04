import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { createSession, addUser } from "../../src/auth/authApi.js";
import {
  ensureLeaseRevocationStore,
  issueLeaseForCli,
} from "../../src/leases/leaseCli.js";
import {
  issueSharedTraceReference,
  openSharedTraceReference,
  registerProjectTraceSharedReference,
} from "../../src/observability/projectTraceSharedReference.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import {
  listProjectedSpans,
  projectionLeaseRoute,
} from "../../src/watch/traceProjection.js";
import {
  AGENT,
  cleanupGovernanceFixtures,
  governanceFixture,
  loginAs,
} from "../governor/governanceFixture.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});

it("issues a single-source named reference and checks current scope, receipts, expiry and grant generation at open", async () => {
  const { workspace, ledger } = governanceFixture(),
    scope = { projectId: "first", agentId: AGENT };
  const owner = loginAs(workspace, "share-owner", ["OWNER"]),
    other = loginAs(workspace, "share-other", ["AUDITOR"]);
  const viewer = addUser({
    workspace,
    username: "share-viewer",
    roles: ["VIEWER"],
    password: "local-viewer-test-password",
  });
  const viewerToken = createSession({ workspace, user: viewer }).token,
    session = join(workspace, "..", "viewer.token");
  writeFileSync(session, viewerToken, { mode: 0o600 });
  ensureLeaseRevocationStore(workspace);
  const { token: lease } = issueLeaseForCli({
    workspace,
    agentId: AGENT,
    ttl: "10m",
    scopes: "hook:observe",
    rpm: 50,
    tpm: 10,
    routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(scope.projectId),
    models: "*",
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const span = {
      traceId: "b".repeat(32),
      spanId: "c".repeat(16),
      name: "raw-private-span-text",
    };
    const reply = await fetch(
      "http://127.0.0.1:" +
        (server.address() as { port: number }).port +
        "/v1/traces",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": lease },
        body: JSON.stringify({
          resourceSpans: [{ scopeSpans: [{ spans: [span] }] }],
        }),
      }
    );
    expect(reply.status).toBe(200);
    await reply.text();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  const row = listProjectedSpans(workspace, scope).spans[0]!;
  const source = {
    ...scope,
    eventId: row.eventId,
    eventHash: row.eventHash,
    leaseId: row.leaseId,
  };
  const args = {
    source,
    subjectUserId: viewer.userId,
    expiresMs: Date.now() + 90000,
  };
  const grant = (action: "issue" | "revoke") =>
    changeProjectTraceGrant(
      workspace,
      {
        action,
        ...scope,
        subjectUserId: viewer.userId,
        ...(action === "issue" ? { expiresMs: Date.now() + 120000 } : {}),
      },
      () => owner.userId
    );
  await expect(
    issueSharedTraceReference(workspace, owner.tokenFile, args)
  ).rejects.toThrow("unavailable");
  await grant("issue");
  await expect(
    issueSharedTraceReference(workspace, session, args)
  ).rejects.toThrow("unavailable");
  await expect(
    issueSharedTraceReference(workspace, owner.tokenFile, {
      ...args,
      expiresMs: Date.now() + 8 * 86400000,
    })
  ).rejects.toThrow("unavailable");
  for (const patch of [
    { eventHash: "0".repeat(64) },
    { leaseId: "another-lease" },
    { projectId: "second" },
  ]) {
    await expect(
      issueSharedTraceReference(workspace, owner.tokenFile, {
        ...args,
        source: { ...source, ...patch },
      })
    ).rejects.toThrow("unavailable");
  }
  process.chdir(workspace);
  const program = new Command().exitOverride();
  registerProjectTraceSharedReference(program.command("trace"));
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  await program.parseAsync([
    "node",
    "amc",
    "trace",
    "share",
    "issue",
    "--subject",
    viewer.userId,
    "--project",
    scope.projectId,
    "--agent",
    scope.agentId,
    "--lease",
    row.leaseId,
    "--event",
    row.eventId,
    "--event-hash",
    row.eventHash,
    "--expires",
    String(args.expiresMs),
    "--session-token-file",
    owner.tokenFile,
  ]);
  const { id } = JSON.parse(logs.mock.calls.at(-1)![0]);
  expect(id).toMatch(/^[a-f0-9]{64}$/);
  const path = join(workspace, ".amc", "shared-trace-references", id + ".json");
  const bytes = readFileSync(path, "utf8");
  for (const secret of [
    row.traceId,
    row.spanId,
    viewerToken,
    lease,
    "raw-private-span-text",
  ])
    expect(bytes).not.toContain(secret);
  await program.parseAsync([
    "node",
    "amc",
    "trace",
    "share",
    "open",
    id,
    "--session-token-file",
    session,
  ]);
  expect(JSON.parse(logs.mock.calls.at(-1)![0])).toMatchObject(source);
  for (const wrongSession of [owner.tokenFile, other.tokenFile])
    expect(() => openSharedTraceReference(workspace, wrongSession, id)).toThrow(
      "unavailable"
    );
  const altered = JSON.parse(bytes);
  altered.data.expiresMs += 5000;
  writeFileSync(path, JSON.stringify(altered));
  expect(() => openSharedTraceReference(workspace, session, id)).toThrow();
  writeFileSync(path, bytes);
  const clock = vi.spyOn(Date, "now").mockReturnValue(args.expiresMs);
  expect(() => openSharedTraceReference(workspace, session, id)).toThrow(
    "unavailable"
  );
  clock.mockRestore();
  await grant("revoke");
  expect(() => openSharedTraceReference(workspace, session, id)).toThrow(
    "unavailable"
  );
  await grant("issue");
  expect(() => openSharedTraceReference(workspace, session, id)).toThrow(
    "unavailable"
  );
  const next = await issueSharedTraceReference(
    workspace,
    owner.tokenFile,
    args
  );
  expect(next.id).not.toBe(id);
  expect(openSharedTraceReference(workspace, session, next.id)).toMatchObject(
    source
  );
  ledger.db
    .prepare("UPDATE evidence_events SET archived = 1 WHERE id = ?")
    .run(row.eventId);
  expect(() => openSharedTraceReference(workspace, session, next.id)).toThrow(
    "unavailable"
  );
}, 60000);
