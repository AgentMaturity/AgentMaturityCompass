/** Run with node --import tsx/esm tests/qualification/traceCaseHandoff.browser.ts and the Playwright Chromium install. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "@playwright/test";
import {
  addUser,
  createSession,
  initUsersConfig,
  revokeSessionByToken,
} from "../../src/auth/authApi.js";
import {
  showTraceCase,
  traceCaseInbox,
} from "../../src/casebooks/traceCaseReview.js";
import { editDataset } from "../../src/eval/datasetRevisions.js";
import {
  ensureLeaseRevocationStore,
  issueLeaseForCli,
} from "../../src/leases/leaseCli.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { exerciseTracePromptEditor } from "./tracePromptEditor.js";
import { initWorkspace } from "../../src/workspace.js";

async function tabTo(page: Page, element: Locator) {
  for (let i = 0; i < 30; ++i) {
    if (await element.evaluate((e) => e === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Expected keyboard target was unreachable");
}

const root = mkdtempSync(join(tmpdir(), "amc-review-handoff-"));
const workspace = join(root, "workspace");
process.env.AMC_VAULT_PASSPHRASE = "synthetic-review-handoff-only";
process.env.AMC_CONTROL_CHECKPOINT_DIR = join(root, "checkpoints");
process.env.AMC_HOME = join(root, "home");
let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const projectId = "support",
    agentId = "assistant",
    trace = "3".repeat(32),
    span = "4".repeat(16);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({
    workspace,
    username: "workspace-owner",
    password: "fixture-bootstrap-secret",
  });
  const person = (
    username: string,
    role: "OPERATOR" | "APPROVER" | "OWNER"
  ) => {
    const user = addUser({
      workspace,
      username,
      password: "fixture-local-password",
      roles: [role],
    });
    const { token } = createSession({ workspace, user });
    const path = join(root, username + ".token");
    writeFileSync(path, token, { mode: 0o600 });
    return { token, path, id: user.userId };
  };
  const owner = person("owner", "OWNER"),
    operator = person("operator", "OPERATOR");
  const first = person("first", "APPROVER"),
    second = person("second", "APPROVER");
  await changeProjectTraceGrant(
    workspace,
    {
      action: "issue",
      subjectUserId: operator.id,
      projectId,
      agentId,
      expiresMs: Date.now() + 300_000,
    },
    () => owner.id
  );
  const { revision } = editDataset(
    workspace,
    "support",
    "new",
    "create",
    () => {}
  );
  ensureLeaseRevocationStore(workspace);
  const { token } = issueLeaseForCli({
    workspace,
    agentId,
    ttl: "10m",
    scopes: "hook:observe",
    routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(projectId),
    models: "*",
    rpm: 100,
    tpm: 1,
  });
  server = await startStudioApiServer({
    workspace,
    host: "127.0.0.1",
    port: 0,
    token: "fixture-browser-admin",
  });
  const accepted = await fetch(server.url + "/v1/traces", {
    method: "POST",
    headers: { "content-type": "application/json", "x-amc-lease": token },
    body: JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  name: "RAW_BROWSER_FIXTURE",
                  traceId: trace,
                  spanId: span,
                  status: { code: 2 },
                },
              ],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(accepted.status, 200);
  browser = await chromium.launch();
  const context = await browser.newContext(),
    page = await context.newPage();
  await context.addCookies([
    { name: "amc_session", value: operator.token, url: server.url },
  ]);
  await page.goto(
    server.url + "/trace-investigation?project=support&agent=assistant"
  );
  await tabTo(page, page.getByRole("link", { name: span }));
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Open prompt playground" }).waitFor();
  const checkRevokedEditor = await exerciseTracePromptEditor(page, workspace, first.token, join(root, "candidate.txt"));
  const summary = page.locator("summary");
  await summary.waitFor();
  await tabTo(page, summary);
  await page.keyboard.press("Enter");
  const field = page.getByRole("textbox", {
    name: "Draft command for this span",
  });
  await tabTo(page, field);
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+A" : "Control+A"
  );
  const command = await field.evaluate((e) => {
    const t = e as HTMLTextAreaElement;
    return t.value.slice(t.selectionStart, t.selectionEnd);
  });
  assert.equal(command, await field.inputValue());
  assert.ok(command.startsWith("amc trace case draft"));
  assert.ok(!(await page.content()).includes("RAW_BROWSER_FIXTURE"));
  assert.ok(!command.includes(operator.token) && !command.includes(token));
  await tabTo(
    page,
    page.getByRole("link", { name: "Return to selected evidence" })
  );
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "source-evidence"
  );
  const prompt = join(root, "question with spaces.txt");
  writeFileSync(prompt, "How many days does the approved policy allow?\n", {
    mode: 0o600,
  });
  const cli = fileURLToPath(new URL("../../src/amc.ts", import.meta.url));
  const loader = createRequire(import.meta.url).resolve("tsx/esm");
  const env = {
    ...process.env,
    DATASET: "support",
    REVISION: revision,
    PROMPT_FILE: prompt,
    FIRST_REVIEWER: first.id,
    SECOND_REVIEWER: second.id,
    OPERATOR_SESSION: operator.path,
    CLI_FILE: cli,
    NODE_EXE: process.execPath,
    TS_LOADER: loader,
  };
  const rubricFile = join(root, "rubric file.json");
  const invoke = (typed = false) =>
    execFileSync(
      "/bin/sh",
      [
        "-c",
        'amc() { "$NODE_EXE" --import "$TS_LOADER" "$CLI_FILE" "$@"; }\n' +
          command + (typed ? ' --rubric-file "$RUBRIC_FILE"' : ""),
      ],
      { cwd: workspace, env: { ...env, RUBRIC_FILE: rubricFile }, encoding: "utf8", timeout: 60_000 }
    );
  await page.getByLabel("Dataset name").fill("support");
  const datasetHead = page.getByLabel("Dataset revision");
  await datasetHead.fill("0".repeat(64));
  await page
    .getByLabel("Redacted test question")
    .fill("How many days does the approved policy allow?\n");
  await page.getByLabel("First reviewer ID").fill(first.id);
  await page.getByLabel("Second reviewer ID").fill(second.id);
  const create = page.getByRole("button", {
    name: "Create draft and assign reviewers",
  });
  const submitDraft = () =>
    Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/trace-reviews/drafts") &&
          r.request().method() === "POST"
      ),
      create.press("Enter"),
    ]);
  const [stale] = await submitDraft();
  assert.equal(stale.status(), 409, await stale.text());
  await datasetHead.fill(revision);
  const [created] = await submitDraft();
  assert.equal(created.status(), 201, await created.text());
  const draft = await created.json();
  assert.equal(draft.created, true);
  await page
    .getByRole("status")
    .filter({ hasText: "Assigned draft " + draft.id })
    .waitFor();
  const sent = created.request();
  const draftHeaders = {
    "content-type": "application/json",
    cookie: "amc_session=" + operator.token,
    origin: server.url,
    "x-amc-native-intent": "task-workspace-v1",
    "x-amc-native-csrf": (await sent.allHeaders())["x-amc-native-csrf"]!,
  };
  const repeatDraft = (overrides: Record<string, string> = {}) =>
    fetch(sent.url(), {
      method: "POST",
      headers: { ...draftHeaders, ...overrides },
      body: sent.postData(),
    });
  for (const [data, code] of [
    [{ dataset: "../absent" }, 422],
    [{ rubricDefinition: { version: 1, subject: "span", type: "numeric", instruction: "Rate it", direction: "higher-is-better", minimum: 3, maximum: 1 } }, 422],
    [{ rubricDefinition: { version: 1, subject: "span", type: "categorical", instruction: "Classify it", direction: "nominal", categories: ["yes", " yes "] } }, 422],
    [{ dataset: "absent-dataset" }, 404],
    [
      {
        source: {
          ...sent.postDataJSON().source,
          eventId: sent
            .postDataJSON()
            .source.eventId.replace(/.$/, (c: string) =>
              c === "0" ? "1" : "0"
            ),
        },
      },
      404,
    ],
  ] as const) {
    const reply = await fetch(sent.url(), {
      method: "POST",
      headers: draftHeaders,
      body: JSON.stringify({ ...sent.postDataJSON(), ...data }),
    });
    assert.equal(reply.status, code, await reply.text());
  }
  assert.equal((await repeatDraft({ "x-amc-native-csrf": "" })).status, 403);
  assert.equal(
    (await repeatDraft({ origin: "https://other.invalid" })).status,
    403
  );
  assert.deepEqual(await (await repeatDraft()).json(), {
    ...draft,
    created: false,
  });

  assert.deepEqual(
    traceCaseInbox(workspace, first.path).items.map((r) => r.id),
    [draft.id]
  );
  assert.equal(JSON.parse(invoke()).created, false);
  const reviewUrl = server.url + "/trace-reviews";
  const openReviewer = async (identity: typeof first, id: string) => {
    const ctx = await browser!.newContext();
    await ctx.addCookies([
      { name: "amc_session", value: identity.token, url: server!.url },
    ]);
    const p = await ctx.newPage();
    await p.goto(reviewUrl);
    await tabTo(p, p.getByRole("link", { name: "Review " + id.slice(0, 12) }));
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name: "Review assigned case" }).waitFor();
    return p;
  };
  const left = await openReviewer(first, draft.id),
    right = await openReviewer(second, draft.id);
  const headers = {
    cookie: "amc_session=" + first.token,
    "content-type": "application/json",
    origin: server.url,
    "x-amc-native-intent": "task-workspace-v1",
  };
  assert.equal(
    (await fetch(reviewUrl, { method: "POST", headers, body: "{}" })).status,
    403
  );
  const csrf = await left.locator("form").getAttribute("data-csrf");
  assert.ok(csrf);
  assert.equal(
    (
      await fetch(reviewUrl, {
        method: "POST",
        headers: {
          ...headers,
          origin: "https://other.invalid",
          "x-amc-native-csrf": csrf,
        },
        body: "{}",
      })
    ).status,
    403
  );
  assert.equal(
    (
      await fetch(reviewUrl + "?case=" + draft.id, {
        headers: { cookie: "amc_session=" + owner.token },
      })
    ).status,
    404
  );
  assert.equal((await fetch(reviewUrl + "?case=" + draft.id)).status, 403);
  await tabTo(left, left.getByLabel("Independent reference answer"));
  await left.keyboard.type("Independent private answer");
  await tabTo(left, left.getByRole("button", { name: "Submit answer" }));
  await left.keyboard.press("Enter");
  await left
    .getByRole("status")
    .filter({ hasText: "Review submitted." })
    .waitFor();
  await tabTo(right, right.getByRole("button", { name: "Abstain" }));
  await right.keyboard.press("Enter");
  await right
    .getByRole("status")
    .filter({ hasText: "This case changed" })
    .waitFor();
  await right.reload();
  assert.ok(!(await right.content()).includes("Independent private answer"));
  await tabTo(right, right.getByRole("button", { name: "Abstain" }));
  await right.keyboard.press("Enter");
  await right
    .getByRole("status")
    .filter({ hasText: "Review submitted." })
    .waitFor();
  assert.equal(
    showTraceCase(workspace, owner.path, draft.id).status,
    "disputed"
  );
  assert.equal(traceCaseInbox(workspace, first.path).items.length, 0);

  const caseIds = new Set([draft.id]);
  let lastTypedBody: string | null = null;
  const rubric = {
    version: 1 as const,
    subject: "span" as const,
    instruction: "Judge only this question.",
  };
  for (const rubricDefinition of [
    {
      ...rubric,
      type: "numeric" as const,
      minimum: 0,
      maximum: 5,
      direction: "lower-is-better" as const,
    },
    {
      ...rubric,
      type: "categorical" as const,
      categories: ["suitable", "review", "needs\ncontext"],
      direction: "nominal" as const,
    },
  ]) {
    await page.reload();
    await page.locator("summary").press("Enter");
    await page.getByLabel("Dataset name").fill("support");
    await datasetHead.fill(revision);
    await page.getByLabel("Redacted test question").fill("How many days does the approved policy allow?\n");
    await page.getByLabel("First reviewer ID").fill(first.id);
    await page.getByLabel("Second reviewer ID").fill(second.id);
    const answerType = page.getByLabel("Answer type");
    await tabTo(page, answerType);
    await answerType.selectOption(rubricDefinition.type);
    await page.getByLabel("Rubric instruction").fill(rubricDefinition.instruction);
    if (rubricDefinition.type === "numeric") {
      await page.getByLabel("Minimum score").fill("6");
      await page.getByLabel("Maximum score").fill("5");
      await create.press("Enter");
      await page.getByRole("status").filter({ hasText: "minimum at or below" }).waitFor();
      await page.getByLabel("Minimum score").fill("0");
      await page.getByLabel("Score direction").selectOption(rubricDefinition.direction);
    } else {
      assert.ok(await page.getByLabel("Minimum score").isDisabled());
      await page.getByLabel("Category 1", { exact: true }).fill("suitable");
      await page.getByLabel("Category 2", { exact: true }).fill(" suitable ");
      await create.press("Enter");
      await page.getByRole("status").filter({ hasText: "distinct, nonblank" }).waitFor();
      await page.getByLabel("Category 2", { exact: true }).fill("review");
      await page.getByRole("button", { name: "Add category" }).press("Enter");
      await page.getByLabel("Category 3", { exact: true }).fill("needs\ncontext");
      await page.getByRole("button", { name: "Add category" }).press("Enter");
      await page.getByRole("button", { name: "Remove last category" }).press("Enter");
    }
    const [authored] = await submitDraft();
    assert.equal(authored.status(), 201, await authored.text());
    const typed = await authored.json();
    assert.ok(!caseIds.has(typed.id));
    caseIds.add(typed.id);
    lastTypedBody = authored.request().postData();
    assert.deepEqual(authored.request().postDataJSON().rubricDefinition, rubricDefinition);
    assert.deepEqual(showTraceCase(workspace, first.path, typed.id).rubric, rubricDefinition);
    writeFileSync(rubricFile, JSON.stringify(rubricDefinition), { mode: 0o600 });
    assert.deepEqual(JSON.parse(invoke(true)), { ...typed, created: false });
    const p = await openReviewer(first, typed.id);
    if (rubricDefinition.type === "numeric") {
      const number = p.getByRole("spinbutton");
      await tabTo(p, number);
      await p.keyboard.type("0");
      assert.equal(await number.inputValue(), "0");
    } else {
      const category = p.getByRole("combobox");
      await tabTo(p, category);
      await p.keyboard.press("s");
      assert.equal(await category.inputValue(), "suitable");
    }
    await tabTo(p, p.getByRole("button", { name: "Submit answer" }));
    await p.keyboard.press("Enter");
    await p.getByRole("status").filter({ hasText: /.+/ }).waitFor();
    assert.equal(
      await p.getByRole("status").innerText(),
      "Review submitted.",
      rubricDefinition.type
    );
    const mine = showTraceCase(workspace, first.path, typed.id);
    assert.ok("assignment" in mine);
    assert.deepEqual(
      mine.assignment?.label,
      rubricDefinition.type === "numeric"
        ? { kind: "numeric", value: 0 }
        : { kind: "category", value: "suitable" }
    );
    await p.context().close();
  }
  const assigned = traceCaseInbox(workspace, second.path).items[0]!;
  const recuse = await openReviewer(second, assigned.id);
  await tabTo(recuse, recuse.locator("summary"));
  await recuse.keyboard.press("Enter");
  await tabTo(recuse, recuse.getByLabel("Reason for recusal"));
  await recuse.keyboard.type("I authored this question.");
  await tabTo(recuse, recuse.getByRole("button", { name: "Record recusal" }));
  await recuse.keyboard.press("Enter");
  await recuse
    .getByRole("status")
    .filter({ hasText: "Recusal recorded." })
    .waitFor();
  assert.equal((await recuse.reload())?.status(), 404);
  const remaining = traceCaseInbox(workspace, second.path).items[0]!;
  const revoked = await openReviewer(second, remaining.id);
  revokeSessionByToken({ workspace, token: second.token });
  await tabTo(revoked, revoked.getByRole("button", { name: "Reject case" }));
  await revoked.keyboard.press("Enter");
  await revoked
    .getByRole("status")
    .filter({ hasText: "tracked local human session is required" })
    .waitFor();
  assert.equal((await revoked.reload())?.status(), 403);
  // A valid 64-choice rubric can exceed the smaller single-review input limit in UTF-8.
  const wideRubric = {
    ...rubric, type: "categorical", direction: "nominal",
    categories: Array.from({ length: 64 }, (_, i) => "界".repeat(252) + i),
  };
  const wideBody = JSON.stringify({
    ...sent.postDataJSON(), prompt: "質問".repeat(512), rubricDefinition: wideRubric,
  });
  assert.ok(Buffer.byteLength(wideBody) > 49152);
  const wide = await fetch(sent.url(), { method: "POST", headers: draftHeaders, body: wideBody });
  assert.equal(wide.status, 201, await wide.text());
  const tooLarge = await fetch(sent.url(), {
    method: "POST", headers: draftHeaders, body: " ".repeat(192 * 1024 + 1),
  });
  assert.equal(tooLarge.status, 413);
  for (const tab of [left, right, recuse, revoked]) await tab.context().close();
  await changeProjectTraceGrant(
    workspace,
    { action: "revoke", subjectUserId: operator.id, projectId, agentId },
    () => owner.id
  );
  await checkRevokedEditor();
  assert.ok(lastTypedBody);
  assert.equal((await fetch(sent.url(), { method: "POST", headers: draftHeaders, body: lastTypedBody })).status, 403);
  assert.equal((await repeatDraft()).status, 403);
  assert.equal((await page.reload())?.status(), 403);
  console.log(
    "PASS Chromium keyboard span selection, scoped draft handoff, duplicate retry, reviewer inbox, restored focus, independent blind answers, browser-authored numeric and categorical rubrics, duplicate CLI identity, source-bound prompt preview and UTF-8 export, numeric zero, categorical answer, stale form, origin, CSRF, recusal and revocation."
  );
} finally {
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
