import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect } from "vitest";

export async function checkStationExercise(page: Page, shot: (name: string) => Promise<void>, retry = false, recorder?: string) {
  const { expect: check } = await import("@playwright/test");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 20_000 });
  const path = "/trial/station/";
  const seen: string[] = [];
  page.on("request", req => { if (req.url().includes(path)) seen.push(req.url().split("/").at(-1)!); });
  await page.locator("#trialMode").selectOption("station", { timeout: 10_000 });
  await check(page.locator("#trialExample")).toBeDisabled();
  await shot("01-cards");
  await click("Review the exercise");
  const heading = async () => (await page.locator("#trialAlert").textContent()) || (await page.locator("#tryHeading").textContent());
  await expect.poll(heading, { timeout: 30_000 }).toBe("Check a change in permission");
  await check(page.locator("#stationReview")).toContainText("Digital Health Record");
  await shot("02-rules");
  expect(seen).toEqual(["review"]);
  await click("Change setup");
  await check(page.locator("#trialMode")).toHaveValue("station");
  await click("Review the exercise");
  await expect.poll(heading, { timeout: 30_000 }).toBe("Check a change in permission");
  await page.locator("#stationReview summary").filter({ hasText: "Which keys identify this run?" }).click();
  const fingerprint = (section: string, label: string) =>
    page.locator(section + " p").filter({ hasText: label }).locator("code").textContent();
  const reviewedKey = await fingerprint("#stationReview", "File signing key");
  const reviewedRecorder = await fingerprint("#stationReview", "Workspace recorder");
  expect(reviewedKey).toMatch(/^[a-f0-9]{64}$/);
  expect(reviewedRecorder).toMatch(/^[a-f0-9]{64}$/);
  if (recorder !== undefined) expect(reviewedRecorder).toBe(recorder);
  const success = page.waitForResponse(response => response.url().endsWith("/trial/station/run") && response.ok(), { timeout: 210_000 });
  let duplicateStatus = 0;
  if (retry) await page.route("**/trial/station/run", async route => {
    const result = await route.fetch({ timeout: 190_000 });
    if (result.ok()) duplicateStatus = (await route.fetch({ timeout: 30_000 })).status();
    await route.fulfill({ response: result });
  });
  await click("Run both rounds");
  await expect.poll(heading, { timeout: 210_000, interval: 1000 }).toBe("Check the decisions");
  expect(seen).toEqual(["review", "review", "run"]);
  if (retry) expect(duplicateStatus).toBe(409);
  const { checkA4Result } = await import("./a4Contracts.js");
  checkA4Result(await (await success).json(), "/trial/station/run", "post");
  await shot("03-decisions");
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click("Save exercise evidence")]);
  expect(file.suggestedFilename()).toBe("AMC-health-1.json");
  // Saving automatically opens the disclosure and focuses the separate code.
  await check(page.locator("#stationResult #trialCode")).toBeVisible();
  const key = await fingerprint("#stationResult", "File signing key");
  expect(key).toEqual(reviewedKey);
  expect(await fingerprint("#stationResult", "Workspace recorder")).toEqual(reviewedRecorder);
  const { verifyPilot } = await import("../../src/assurance/stationPilot.js");
  const result = await verifyPilot(JSON.parse(await readFile(await file.path(), "utf8")), key!);
  expect(result).toMatchObject({ station: "health", variant: 1, source: "native", tier: "OBSERVED", monitor: reviewedRecorder,
    key: reviewedKey });
  await check(page.locator("#stationResult")).toContainText(`${result.matched} of 2 rounds matched`);
  const latest = result.reviewRounds[1]!;
  await check(page.locator("#stationResult [role=status]")).toContainText(latest.forReview.length
    ? `Only ${latest.forReview[0]} is on the final review list.` : "The final review list is empty.");
  const list = page.locator("#stationCurrent");
  await check(list).toContainText(`For review after checks · ${latest.forReview.join(", ") || "None"}`);
  for (const { id, note } of latest.held) await check(list).toContainText(`${id} · ${note}`);
  await check(page.locator("#stationResult")).toContainText("Nothing was sent for review.");
  if (retry) {
    const { checkOfflinePilot } = await import("./offlinePilot.js");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download offline checker" }).click()]);
    const filename = join(await mkdtemp(join(tmpdir(), "amc-station-")), "Check AMC evidence.html");
    await download.saveAs(filename);
    await checkOfflinePilot(page.context().browser()!, filename, await file.path(), await page.locator("#trialCode").inputValue(), result.matched);
  }
  console.log("Recorded station rounds", result.matched, "matched,", result.replayed, "replayed.");
  await click("Try different cards");
  await expect.poll(heading, { timeout: 30_000 }).toBe("Check a change in permission");
  await check(page.locator(".try-forge")).toContainText("Fictional exercise 2.");
  expect(seen).toEqual(["review", "review", "run", "review"]);
  await click("Change setup");
  await page.locator("#trialMode").selectOption("example");
}
