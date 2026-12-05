import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { personaDigest, personaRefusal } from "../../src/evolve/evolvePatch.js";

/** Exercise a new tab under the selected span's existing browser session, then return its URL for the revocation check. */
export async function exerciseTracePromptEditor(page: Page, workspace: string, reviewerToken: string, downloadPath: string) {
  const editor = await page.context().newPage();
  const link = await page.getByRole("link", { name: "Open prompt playground" }).getAttribute("href");
  assert.ok(link);
  const url = new URL(link, page.url());
  await editor.goto(url.href);
  await editor.getByRole("heading", { name: "Prompt playground" }).waitFor();
  const candidate = editor.getByLabel("Candidate template");
  assert.equal(await candidate.inputValue(), "");
  assert.ok(!(await editor.content()).includes("RAW_BROWSER_FIXTURE"));
  const baseline = editor.getByLabel("Baseline template");
  const variables = editor.getByLabel("Variables as a JSON object");
  await baseline.fill("Answer the question.\nHelp {{team}}.");
  await candidate.fill("Answer the question.\nHelp {{team}} with <b id=render-test>care</b>.");
  const preview = editor.getByRole("button", { name: "Compare prompts" });
  const submit = async () => {
    const response = editor.waitForResponse(r => r.url() === url.href && r.request().method() === "POST");
    await preview.press("Enter");
    return response;
  };
  assert.equal((await submit()).status(), 422);
  await editor.getByRole("status").filter({ hasText: "team" }).waitFor();
  await variables.fill(JSON.stringify({ team: "the support team" }));
  const checked = await submit();
  assert.equal(checked.status(), 200);
  const result = await checked.json();
  const expected = "Answer the question.\nHelp the support team with <b id=render-test>care</b>.";
  assert.equal(result.candidate, expected);
  assert.equal(result.firstChangedLine, 2);
  await editor.locator("#candidate-preview").getByText(expected, { exact: true }).waitFor();
  assert.equal(await editor.locator("#render-test").count(), 0);
  assert.equal(result.candidateSha256, personaDigest(expected));

  const [download] = await Promise.all([
    editor.waitForEvent("download"), editor.getByRole("button", { name: "Download candidate text" }).press("Enter"),
  ]);
  await download.saveAs(downloadPath);
  assert.deepEqual(readFileSync(downloadPath), Buffer.from(expected, "utf8"));
  assert.equal(personaRefusal(workspace, "assistant", readFileSync(downloadPath, "utf8")), null);
  await candidate.fill("overwrite");
  await editor.getByLabel("Open a local candidate text file").setInputFiles(downloadPath);
  await editor.getByRole("status").filter({ hasText: "Opened local candidate text." }).waitFor();
  assert.equal(await candidate.inputValue(), expected);
  const replay = await (await submit()).json();
  assert.equal(replay.candidateSha256, result.candidateSha256);

  const outside = new URL(url);
  outside.searchParams.set("project", "other-team");
  assert.equal((await editor.request.get(outside.href)).status(), 403);
  const reviewer = await editor.context().browser()!.newContext();
  try {
    await reviewer.addCookies([{ name: "amc_session", value: reviewerToken, url: url.origin }]);
    assert.equal((await reviewer.request.get(url.href)).status(), 403);
  } finally { await reviewer.close(); }
  const post = { baseline: "", candidate: "candidate", variables: {} };
  assert.equal((await editor.request.post(url.href, { data: post })).status(), 403);
  const proof = (await checked.request().allHeaders())["x-amc-native-csrf"]!;
  const headers = { origin: url.origin, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": proof };
  const invalid = await editor.request.post(url.href, { headers, data: { ...post, tools: ["tool"] } });
  assert.equal(invalid.status(), 422);
  const budget = await editor.request.post(url.href, {
    headers, data: { ...post, candidate: "{{x}}".repeat(512), variables: { x: "page".repeat(80) } },
  });
  assert.equal(budget.status(), 422);
  return async () => {
    assert.equal((await submit()).status(), 403);
    await editor.getByRole("status").filter({ hasText: "authorized" }).waitFor();
    assert.equal(await editor.locator("#comparison").isVisible(), false);
    assert.equal((await editor.reload())?.status(), 403);
    await editor.close();
  };
}
