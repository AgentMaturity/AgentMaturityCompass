import type { Page } from "@playwright/test";

/** Goes through the page of the five questions like a person in a hurry: it answers what is asked first, and puts the rest off. */
export async function fiveQuestions(page: Page, name: string, job = "Sort the letters of today."): Promise<void> {
  const first = page.getByRole("textbox", { name: "What should it do?" });
  await first.waitFor({ timeout: 20_000 });
  if (!(await first.inputValue()).trim()) {
    await first.fill(job);
    await page.getByRole("button", { name: "Technology", exact: true }).click();
  }
  await page.locator("[data-a4-q-next]").click();
  for (let at = 2; at <= 5; at += 1) {
    await page.getByRole("heading", { level: 1, name: `Question ${at} of 5.` }).waitFor();
    await page.getByRole("button", { name: "I do not know yet" }).click();
  }
  await page.getByRole("textbox", { name: "Its name" }).fill(name);
  const risk = page.getByRole("button", { name: "Low", exact: true });
  if (await risk.count()) await risk.click();
}
