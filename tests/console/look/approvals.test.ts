/// <reference types="node" />
import { expect, test } from "vitest";
import { BUSY_MAC, OWNER, startBrowser, withLook } from "./standIn.js";

test("a demo deep link never loads a real approval", async () => {
  const { loadScreen } = await import("../../../src/console/assets/approvals/page.js");
  const me = { userId: "local-demo", username: "demo", roles: ["VIEWER"] };
  expect(await loadScreen(me, { screen: "call", id: "apprreq_one" })).toEqual({ me, tab: "you", agent: "" });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
test("the demo opens the Home sample from Approvals", async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser, async ({ page, console: base }) => {
      await page.goto(base + "/approvals");
      await page.getByText("May I save this note?").waitFor();
      expect(await page.locator("#roleGateNote").count()).toBe(1);
      await page.getByRole("link", { name: "See an agent ask" }).click();
      await page.waitForURL("**/chat?agent=default&sample=1");
    }, {}, { me: { userId: "local-demo", username: "demo", roles: ["VIEWER"] } });
  } finally { await browser.close(); }
}, BUSY_MAC);

const now = Date.now();
const q = { id: "apprreq_one", kind: "call", status: "PENDING", agentId: "clinic", agentName: "Clinic", toolName: "fs.write",
  askedBy: { username: "Lena", you: false }, createdTs: now, expiresTs: now + 720000, required: 2, received: 0, decided: [],
  rolesAllowed: ["OWNER"], needsSignature: false, you: "decide", canDecide: ["owner", "Sam"], stopped: false, afterYes: "simulated" };
const waiting = { evaluatedAt: new Date(now).toISOString(), person: OWNER, problems: [],
  sources: { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" }, items: [q] };
const ok = (data: unknown) => ({ status: 200, body: { ok: true, data } });

test("the earliest paper opens its own call, and history and search remain reachable", async () => {
  const browser = await startBrowser();
  try {
    for (const colorScheme of ["light", "dark"] as const) await withLook(browser, async ({ page, console: base, answers }) => {
      answers.instead = path => path === "/api/v1/console/waiting" ? ok({ ...waiting, items: [q,
        { ...q, id: "b", expiresTs: now + 86400000 }, { ...q, id: "c", expiresTs: now + 864000000 }] }) :
        path === "/approvals/requests/apprreq_one" ? { status: 200, body: detail } :
        path === "/approvals/requests" ? { status: 200, body: { agentId: "default", integrity: valid, returned: 0, totalMatched: 0, requests: [] } } :
        path.endsWith("/annotations") ? { status: 200, body: { schema: "amc.annotation-inbox/v1", items: [], next: null, unavailable: 0 } } : false;
      await page.goto(base + "/approvals");
      await page.getByRole("heading", { level: 1, name: "Three things need you.", exact: true }).waitFor();
      await page.locator(".d-time").first().waitFor();
      expect(await page.locator(".d-time").first().textContent()).toBe("12 minutes left");
      for (const width of [1440, 1366, 1024, 1920, 720]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.getByRole("button", { name: "You asked" }).click();
      await page.getByRole("heading", { level: 1, name: "You wait for 3 answers.", exact: true }).waitFor();
      await page.getByRole("button", { name: "Decided", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "What you decided.", exact: true }).waitFor();
      await page.getByText("Search and filter").click();
      await page.locator("#approvalSearch").click();
      await page.locator("#approvalActivityIntegrity").waitFor();
      await page.getByRole("button", { name: "For you" }).click();
      await page.locator(".d-q").first().press("Enter");
      await page.locator(".approval-call-lines").waitFor();
      expect(page.url()).toContain("approval=apprreq_one");
    }, { colorScheme });
  } finally { await browser.close(); }
}, BUSY_MAC);

const valid = { valid: true };
const detail = { status: "PENDING", request: { ...q, approvalRequestId: q.id, intentId: "apr_1", actionClass: "WRITE_HIGH",
  requireDistinctUsers: true, requiredApprovals: 2, initiator: "lena", riskTier: "high" }, requestIntegrity: valid, chainIntegrity: valid,
  contextIntegrity: valid, requestBindingDigestSha256: "a".repeat(64), requestDigestSha256: "b".repeat(64),
  quorum: { required: 2, received: 0, status: "PENDING" }, decisions: [], executionReady: false,
  call: { title: "Write note", folder: ".", lines: ["New file: note", "One", "Two"], complete: true, approveHere: true, digest: "e".repeat(64) } };

test("a yes and a no bind the reviewed fingerprint even under a workspace prefix", async () => {
  const browser = await startBrowser();
  try {
    for (const step of ["yes", "no"]) await withLook(browser, async ({ page, console: base, answers }) => {
      let answered = false;
      answers.instead = path => path.endsWith("/waiting") ? ok(answered ? { ...waiting, items: [] } : waiting) :
        path.endsWith(q.id) ? { status: 200, body: answered && step === "no" ?
          { ...detail, status: "DENIED", call: { unavailable: "no longer pending" } } : detail } : false;
      await page.route("**/decide", route => route.fulfill({ json: { approval: { approvalRequestId: q.id, status: step === "yes" ? "PENDING" : "DENIED",
        quorum: { required: 2, received: 1, status: "PENDING" } } } }));
      await page.goto(base.replace("/console", "/w/team/console") + "/approvals?approval=" + q.id);
      await page.getByText("Two", { exact: false }).first().waitFor();
      await page.locator(step === "yes" ? "[data-approve]" : "[data-deny]").click();
      await page.locator("#why").fill("<img src=x onerror=alert(1)>");
      const sent = page.waitForRequest(req => req.url().endsWith("/decide"));
      await page.locator('[data-place="approvals"] .count').first().waitFor();
      answered = true;
      await page.locator("#d-save").click();
      expect((await sent).postDataJSON()).toEqual({ reason: "<img src=x onerror=alert(1)>", decision: step === "yes" ? "APPROVE_EXECUTE" : "DENY",
        expectedRequestDigestSha256: detail.requestBindingDigestSha256 });
      await page.locator("#main").getByText(step === "yes" ? /One more person must/ : "You said no.").waitFor();
      await page.locator('[data-place="approvals"] .count').first().waitFor({ state: "detached" });
      if (step === "no") {
        await page.getByText("This request is closed. The record shows what happened.").waitFor();
        expect(await page.locator("#app h1").innerText()).toBe("Clinic wants to save a file");
        expect(await page.locator(".approval-call-lines").textContent()).toContain("New file: note");
      }
      expect(await page.locator("#app blockquote img").count()).toBe(0);
    });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("a plan needs a reason for a yes, a no and a request to change it", async () => {
  const browser = await startBrowser();
  const projectId = "a4p_" + "1".repeat(32), gateId = "a4gate_" + "2".repeat(32), specDigest = "c".repeat(64);
  const path = "/api/v1/a4/projects/" + projectId;
  const gate = { gateId, projectId, revisionNo: 4, gate: "direction", stage: "adapt", status: "PENDING", ts: now, expiresTs: now + 720000,
    requestedByKey: "LOCAL_USER:lena", bindingDigest: "d".repeat(64), intent: { specDigest, revisionNo: 4 }, excludedKeys: ["LOCAL_USER:lena"],
    decisions: [], quorum: { required: 2, approvals: 0 }, integrity: { bindingDigestValid: true, decisionsBound: true } };
  const readiness = { bindingDigest: "f".repeat(64), integrity: valid, gates: { direction: { ...gate, requestedSeq: 12, required: 2, approvals: 0 } },
    allowed: { decide: { allowed: true }, requestChanges: { allowed: true } } };
  try {
    for (const step of ["yes", "no", "change"]) await withLook(browser, async ({ page, console: base, answers }) => {
      const routes: Record<string, unknown> = {
        "/api/v1/console/waiting": { ...waiting, items: [{ ...q, kind: "gate", id: gateId, projectId, revisionNo: 4 }] },
        [path]: { projectId, revisionNo: 4, name: "Clinic", hold: false, members: [] },
        [path + "/gates"]: { gates: [gate] }, [path + "/readiness"]: readiness,
        [path + "/revisions/4/resolved"]: { projectId, revisionNo: 4, specDigest, spec: { job: "Check the letters" } },
        [path + "/trial/results"]: { projectId, items: [{ caseId: specDigest, status: "did-not-pass", revisionNo: 4, createdTs: now }] },
        [path + "/revisions"]: { revisions: [] }
      };
      answers.instead = (url, method) => method === "POST" ? ok({ projectId, seq: 13, kind: "GATE_DECIDED", replay: false }) : routes[url] ? ok(routes[url]) : false;
      await page.goto(base + "/approvals?project=" + projectId + "&gate=" + gateId);
      await page.getByText("Did not pass", { exact: true }).waitFor();
      await page.locator('[data-val="' + step + '"]').click();
      expect(await page.locator("#d-save").isDisabled()).toBe(true);
      await page.getByRole("button", { name: "Go back" }).click();
      await page.locator('[data-val="' + step + '"]').click();
      await page.locator("#why").fill("Check again.");
      const sent = page.waitForRequest(req => req.method() === "POST");
      await page.locator("#d-save").click();
      const request = await sent;
      expect(request.url()).toContain(path + "/gates/" + gateId + "/" + (step === "yes" ? "approve" : step === "no" ? "deny" : "request-changes"));
      expect(request.postDataJSON()).toMatchObject({ reason: "Check again.", expectedGateSeq: 12 });
      await page.locator("blockquote").first().waitFor();
    }, { viewport: { width: step === "change" ? 720 : 1440, height: 900 }, colorScheme: step === "yes" ? "light" : "dark" });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("a reader can decline an unavailable call through Studio and see the decision", async () => {
  const { withStudio } = await import("../withStudio.js");
  const { createApprovalForIntent } = await import("../../../src/approvals/approvalEngine.js");
  await withStudio(async (page, base, workspace) => {
    const { request } = createApprovalForIntent({ workspace, agentId: "default", intentId: "apr_example", toolName: "fs.write",
      actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: {} });
    await page.goto(base + "/console/approvals");
    await page.locator('[data-appr="' + request.approvalRequestId + '"] a').first().click();
    await page.locator("[data-deny]").waitFor();
    expect(await page.locator("[data-approve],[data-sim]").count()).toBe(0);
    await page.locator("[data-deny]").click();
    await page.locator("#why").fill("I cannot read the call.");
    await page.locator("#d-save").click();
    await page.locator("#main").getByText("You said no.", { exact: true }).waitFor();
    const view = await page.request.get(base + "/approvals/requests/" + request.approvalRequestId + "/view");
    expect(await view.json()).toMatchObject({ status: "DENIED", decisions: [{ reason: "I cannot read the call." }] });
  });
}, BUSY_MAC);

test("a changed signing statement never reaches the password step", async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser, async ({ page, console: base, answers }) => {
      const seen: string[] = [];
      answers.instead = (path, method) => {
        if (method === "POST" && path !== "/auth/here") seen.push(path);
        if (path.endsWith("/waiting")) return ok({ ...waiting, items: [{ ...q, needsSignature: true }] });
        if (path.endsWith("/signing-statement")) return { status: 200, body: { statement: "Another request",
          statementSha256: "2".repeat(64), requestBindingDigest: "3".repeat(64) } };
        return path.endsWith(q.id) ? { status: 200, body: detail } : false;
      };
      await page.goto(base + "/approvals?approval=" + q.id);
      await page.getByRole("button", { name: "Sign to decide" }).click();
      await page.locator('.approval-sign input[name="reason"]').fill("I read the whole call.");
      await page.getByRole("button", { name: "Show what I will sign" }).click();
      await page.locator("#main").getByText("It changed while you were reading. Open it again.").waitFor();
      expect(await page.locator("[type=password],[data-approve]").count()).toBe(0);
      expect(seen).toEqual([]);
    });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("keyboard navigation crosses a group in either direction and opens the focused request", async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser, async ({ page, console: base, answers }) => {
      const items = Array.from({ length: 1000 }, (_, i) => ({ ...q, id: "apprreq_" + i, expiresTs: q.expiresTs + i * 1000 }));
      answers.instead = path => {
        if (path.endsWith("/waiting")) return ok({ ...waiting, items });
        if (path.endsWith("/annotations")) return { status: 200, body: { items: [], next: null, unavailable: 0 } };
        if (path.endsWith("/outcomes")) return ok({ agentId: q.agentId, outcomes: [], canSwitchOn: false });
        const item = items.find(r => path.endsWith("/" + r.id));
        return item ? { status: 200, body: { ...detail, request: { ...detail.request, approvalRequestId: item.id, expiresTs: item.expiresTs } } } : false;
      };
      await page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
      await page.goto(base + "/approvals");
      await page.getByRole("button", { name: "Next group" }).press("Enter");
      const focused = () => page.locator("[data-appr]:has(.d-q:focus)").getAttribute("data-appr");
      expect(await focused()).toBe("apprreq_50");
      expect(await page.locator(".d-q").count()).toBe(50);
      await page.keyboard.press("k");
      expect(await focused()).toBe("apprreq_49");
      await page.keyboard.press("j");
      expect(await focused()).toBe("apprreq_50");
      await page.keyboard.press("Enter");
      await page.locator("[data-approve]").waitFor();
      expect(new URL(page.url()).searchParams.get("approval")).toBe("apprreq_50");
    }, { viewport: { width: 720, height: 900 } });
  } finally { await browser.close(); }
}, BUSY_MAC);
}

test("a Setup review puts the answers in words and keeps the raw values in closed details", async () => {
  const { gatePaper } = await import("../../../src/console/assets/approvals/gate.js");
  const answers = [{ questionId: "tools", value: ["fs.read", "ls"] }, { questionId: "autonomy", value: "act_with_approval" }];
  const gate = { gate: "direction", stage: "assemble", projectId: "p", revisionNo: 2, boundItems: ["raw-limit"] };
  const page = String(gatePaper({ head: { name: "Clinic" }, gate, readiness: {}, revision: { spec: { answers } } }));
  const [shown, detail] = page.split('<details class="d-more"><summary>Details for experts</summary>');
  expect(shown).toContain("Read files, List a folder");
  expect(shown).toContain("Use tools, and ask before a change");
  expect(shown).not.toMatch(/fs\.read|act_with_approval|raw-limit/);
  const fields = detail!.split("</details>")[0]!;
  for (const value of ["fs.read", "act_with_approval", "raw-limit"]) expect(fields).toContain(value);
});
