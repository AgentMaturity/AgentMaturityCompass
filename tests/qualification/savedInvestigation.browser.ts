/** Run with node --import tsx/esm tests/qualification/savedInvestigation.browser.ts. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import {
  addUser,
  createSession,
  initUsersConfig,
} from "../../src/auth/authApi.js";
import {
  issueLeaseForCli,
  ensureLeaseRevocationStore,
} from "../../src/leases/leaseCli.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import {
  saveTraceInvestigation,
  traceInvestigationPath,
} from "../../src/watch/traceInvestigation.js";
import { projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { openTraceInvestigation, investigationHtml } from "../../src/watch/traceInvestigation.js";
import { initWorkspace } from "../../src/workspace.js";

const root = mkdtempSync(join(tmpdir(), "amc-saved-trace-"));
const workspace = join(root, "workspace");
process.env.AMC_VAULT_PASSPHRASE = "saved-study-fixture-vault";
process.env.AMC_CONTROL_CHECKPOINT_DIR = join(root, "checkpoints");
process.env.AMC_HOME = join(root, "home");
let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const scope = { projectId: "support", agentId: "assistant" };
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({
    workspace,
    username: "bootstrap",
    password: "fixture-bootstrap-secret",
  });
  const owner = addUser({
    workspace,
    username: "owner",
    password: "fixture-owner-password",
    roles: ["OWNER"],
  });
  const viewer = addUser({
    workspace,
    username: "reader",
    password: "fixture-reader-password",
    roles: ["VIEWER"],
  });
  const { token } = createSession({ workspace, user: viewer });
  const grant = { ...scope, subjectUserId: viewer.userId };
  await changeProjectTraceGrant(
    workspace,
    { action: "issue", ...grant, expiresMs: Date.now() + 120000 },
    () => owner.userId
  );
  ensureLeaseRevocationStore(workspace);
  const lease = issueLeaseForCli({
    workspace,
    agentId: scope.agentId,
    ttl: "10m",
    scopes: "hook:observe",
    routes:
      "/hooks/otlp/v1/traces," +
      projectionLeaseRoute(scope.projectId, { retrievalRanks: true }),
    models: "*",
    rpm: 100,
    tpm: 1,
  });
  server = await startStudioApiServer({
    workspace,
    host: "127.0.0.1",
    port: 0,
    token: "fixture-admin",
  });
  const ids = ["1".repeat(16), "2".repeat(16)];
  const rows = ids.map((spanId, index) => ({
    name: "Synthetic",
    traceId: "3".repeat(32),
    spanId,
    parentSpanId: index ? ids[0] : undefined,
    status: { code: 2 },
    attributes: [
      { key: "openinference.span.kind", value: { stringValue: "RETRIEVER" } },
      {
        key: "retrieval.documents.0.document.content",
        value: { stringValue: "PRIVATE_DOCUMENT_FIXTURE" },
      },
      {
        key: "retrieval.documents.3.document.score",
        value: { doubleValue: 0 },
      },
    ],
  }));
  const ingest = await fetch(server.url + "/v1/traces", {
    method: "POST",
    headers: { "content-type": "application/json", "x-amc-lease": lease.token },
    body: JSON.stringify({
      resourceSpans: [{ scopeSpans: [{ spans: rows }] }],
    }),
  });
  assert.equal(ingest.status, 200);
  const id = saveTraceInvestigation(workspace, "Failed spans", {
    ...scope,
    status: "error",
    limit: 1,
  }, ["parent","tokens","duration"]);
  const reopened = openTraceInvestigation(workspace, scope, id);
  const offline = investigationHtml(reopened.view, reopened.page);
  assert.ok(offline.includes("Reported total tokens") && !offline.includes("PRIVATE_DOCUMENT_FIXTURE"));
  assert.throws(() => saveTraceInvestigation(workspace, "invalid", scope, ["tokens","tokens"]));
  const url = new URL(traceInvestigationPath(scope, id), server.url + "/");
  browser = await chromium.launch();
  const context = await browser.newContext();
  await context.addCookies([
    { name: "amc_session", value: token, url: server.url },
  ]);
  const page = await context.newPage();
  assert.equal((await page.goto(url.href))?.status(), 200);
  assert.deepEqual(await page.getByRole("columnheader").allTextContents(), ["Span evidence","Parent","Reported total tokens","Duration (ms)"]);
  await page.getByRole("link", { name: "Next page" }).press("Enter");
  const originalPage = page.url();
  assert.ok(new URL(originalPage).searchParams.has("cursor"));
  for (const spanId of [...ids].reverse()) {
    await page.getByRole("link", { name: spanId, exact: true }).press("Enter");
    const ranks = page.getByRole("table", {
      name: "Retrieved documents in source order",
    });
    assert.deepEqual(await ranks.getByRole("cell").allTextContents(), [
      "Unavailable",
      "0",
    ]);
    assert.ok(!(await page.content()).includes("PRIVATE_DOCUMENT_FIXTURE"));
    await page
      .getByRole("link", { name: "Return to investigation results" })
      .press("Enter");
    const current = new URL(page.url());
    assert.equal(current.href.split("#")[0], originalPage);
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      ids[1]
    );
  }
  await changeProjectTraceGrant(
    workspace,
    { action: "revoke", ...grant },
    () => owner.userId
  );
  assert.equal((await page.reload())?.status(), 403);
  console.log(
    "PASS Chromium saved investigation, pagination, keyboard span and parent navigation, restored focus and grant revocation."
  );
} finally {
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
