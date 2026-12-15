import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { Ajv } from "ajv";
import {
  projectTraceSchemas,
  projectTraceEndpoints,
} from "../src/studio/projectTraceOpenapi.js";
import { expect, it, vi } from "vitest";
import {
  ensureLeaseRevocationStore,
  issueLeaseForCli,
} from "../src/leases/leaseCli.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { initWorkspace } from "../src/workspace.js";
import { createWorkspaceRecord, initHostDb } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import {
  identityInitCli,
  identityMappingAddCli,
  scimTokenCreateCli,
} from "../src/identity/identityCli.js";
import {
  loadIdentityConfig,
  saveIdentityConfig,
} from "../src/identity/identityConfig.js";
import { createIdentitySession } from "../src/identity/sessionStore.js";
import { registerHostedTraceReads } from "../src/identity/hostedTraceReadCommands.js";
import { hasProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import * as research from "../src/observability/projectTraceResearch.js";
import { loginAs } from "./governor/governanceFixture.js";

it("requires both live host and workspace sessions plus an exact signed host grant, including when SCIM revokes during research", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hosted-traces-")));
  const hostDir = join(root, "host"),
    workspaceId = "default",
    workspace = hostWorkspaceDir(hostDir, workspaceId);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", root);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "workspace-trace-passphrase");
  vi.stubEnv("AMC_HOST_VAULT_PASSPHRASE", "host-trace-passphrase");
  let router: Awaited<ReturnType<typeof startWorkspaceRouter>> | undefined;
  let release: (() => void) | undefined;
  try {
    initHostDb(hostDir);
    createWorkspaceRecord({ hostDir, workspaceId, name: "Hosted Trace" });
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const owner = loginAs(workspace, "trace-owner", ["OWNER"]);
    identityInitCli(hostDir);
    identityMappingAddCli({
      hostDir,
      group: "trace-members",
      workspaceId,
      roles: ["VIEWER"],
    });
    const config = loadIdentityConfig(hostDir);
    config.identity.scim.enabled = true;
    config.identity.scim.auth.requireHttps = false;
    saveIdentityConfig(hostDir, config);
    const token = scimTokenCreateCli({ hostDir, name: "trace-members" }).token;
    router = await startWorkspaceRouter({
      hostDir,
      host: "127.0.0.1",
      port: 0,
    });
    const origin = "http://127.0.0.1:" + router.port,
      base = origin + "/w/default",
      api = "/api/v1/trace-projections/";
    const scim = async (path: string, method: string, data: unknown) => {
      const res = await fetch(origin + "/host/scim/v2/" + path, {
        method,
        headers: {
          "content-type": "application/scim+json",
          authorization: "Bearer " + token,
        },
        body: JSON.stringify(data),
      });
      const body = await res.json();
      expect(res.ok, JSON.stringify(body)).toBe(true);
      return body;
    };
    const user = await scim("Users", "POST", {
      userName: "reader@example.test",
      displayName: "Reader",
      emails: [{ value: "reader@example.test", primary: true }],
    });
    const group = await scim("Groups", "POST", {
      displayName: "trace-members",
      members: [{ value: user.id }],
    });
    const signIn = async () => {
      const identity = createIdentitySession({
        hostDir,
        userId: user.id,
        authType: "OIDC",
        providerId: "fixture",
        ttlMinutes: 10,
      });
      const hostCookie = "amc_session=" + identity.token;
      const start = await fetch(base + "/console", {
        headers: { cookie: hostCookie },
        redirect: "manual",
      });
      expect(start.status).toBe(302);
      const scoped = start.headers
        .getSetCookie()
        .find((c) => c.startsWith("amc_session="))!
        .split(";")[0]!;
      return { hostCookie, scoped, cookie: scoped + "; " + hostCookie };
    };
    let session = await signIn();
    const params = "?agent=support-bot&project=support",
      list = api + "spans" + params;
    const get = (path: string, cookie = session.cookie) =>
      fetch(base + path, { headers: { cookie } });
    expect((await get(list)).status).toBe(403);
    const change = async (action: string) => {
      const cmd = new Command();
      registerHostedTraceReads(cmd);
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);
      try {
        await cmd.parseAsync(
          [
            "hosted-read",
            action,
            "--host-dir",
            hostDir,
            "--user",
            user.id,
            "--agent",
            "support-bot",
            "--project",
            "support",
            "--session-token-file",
            owner.tokenFile,
            ...(action === "issue"
              ? ["--expires-ms", String(Date.now() + 300000)]
              : []),
          ],
          { from: "user" }
        );
      } finally {
        cwd.mockRestore();
      }
    };
    await change("issue");
    expect(
      hasProjectTraceGrant(workspace, {
        subjectUserId: user.id,
        projectId: "support",
        agentId: "support-bot",
      })
    ).toBe(false);
    ensureLeaseRevocationStore(workspace);
    const lease = issueLeaseForCli({
      workspace,
      agentId: "support-bot",
      ttl: "10m",
      scopes: "hook:observe",
      routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute("support"),
      models: "*",
      rpm: 100,
      tpm: 1,
    }).token;
    const trace = "a".repeat(32),
      span = "b".repeat(16);
    const forwarded = await fetch(base + "/v1/traces", {
      method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": lease, "x-forwarded-for": "192.0.2.35" },
      body: "{}"
    });
    expect(forwarded.status).toBe(403);
    const sent = await fetch(base + "/v1/traces", {
      method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": lease },
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  { traceId: trace, spanId: span, name: "private trace name" },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const page = await get(list);
    expect(page.status, await page.clone().text()).toBe(200);
    expect(page.headers.get("x-amc-workspace-id")).toBe(workspaceId);
    const spans = (await page.json()).spans;
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ traceId: trace, spanId: span });
    const detail = await get(
      api +
        "span" +
        params +
        "&lease=" +
        spans[0].leaseId +
        "&event=" +
        spans[0].eventId
    );
    expect(detail.status).toBe(200);
    expect(await detail.text()).not.toContain("private trace name");
    const exported = await get(api + "export" + params);
    expect(exported.status).toBe(200);
    expect((await exported.json()).spans).toEqual(spans);
    expect((await get(list, session.scoped)).status).toBe(403);
    expect(
      (await get(list.replace("project=support", "project=another"))).status
    ).toBe(403);
    expect(
      (await get(list.replace("agent=support-bot", "agent=another"))).status
    ).toBe(403);
    const view = await get("/trace-investigation" + params);
    expect(view.status).toBe(200);
    expect(await view.text()).toContain("Open JSON report");
    expect((await get("/prompt-stages" + params)).status).toBe(403);
    expect(
      (
        await fetch(base + api + "grants", {
          method: "POST",
          headers: { cookie: session.cookie },
        })
      ).status
    ).toBe(403);
    const scan =
      api +
      "research" +
      params +
      "&job=coverage&from=1&until=2000&maxReceipts=2&traffic=unclassified&expectedKinds=TOOL";
    const result = await get(scan);
    expect(result.status, await result.clone().text()).toBe(200);
    const report = await result.json();
    const validate = new Ajv({ strict: false }).compile(
      projectTraceSchemas().ProjectTraceResearch!
    );
    expect(validate(report), JSON.stringify(validate.errors)).toBe(true);
    expect(
      projectTraceEndpoints()["/api/v1/trace-projections/research"]!.get!
        .responses
    ).toHaveProperty("429");
    expect(report).toMatchObject({
      workspaceId,
      job: "coverage",
      externalCostUsd: 0,
      examined: 0,
    });
    expect(
      (await get(scan.replace("job=coverage", "job=cost-anomaly"))).status
    ).toBe(400);
    await change("revoke");
    expect((await get(list)).status).toBe(403);
    await change("issue");
    const logout = await fetch(origin + "/host/api/auth/logout", {
      method: "POST",
      headers: { cookie: session.hostCookie },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.getSetCookie()).toEqual(expect.arrayContaining([
      expect.stringMatching(/^amc_host_session=;.*Max-Age=0/),
      expect.stringMatching(/^amc_session=;.*Max-Age=0/),
    ]));
    // Logout invalidates the parent identity before the workspace can check its trace grant.
    const signedOut = await get(list);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.text()).not.toMatch(/findings|support-bot|spans/i);
    session = await signIn();
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waited = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = research.runProjectTraceResearch;
    vi.spyOn(research, "runProjectTraceResearch").mockImplementationOnce(
      async (...args) => {
        const report = await original(...args);
        started();
        await waited;
        return report;
      }
    );
    const pending = get(scan);
    await Promise.race([
      running,
      pending.then((r) => {
        throw Error("Research failed to start: " + r.status);
      }),
    ]);
    await scim("Groups/" + group.id, "PATCH", {
      Operations: [
        { op: "remove", path: "members", value: [{ value: user.id }] },
      ],
    });
    release!();
    const denied = await pending;
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain("findings");
    expect([401, 403]).toContain((await get(list)).status);
  } finally {
    release?.();
    vi.restoreAllMocks();
    await router?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
