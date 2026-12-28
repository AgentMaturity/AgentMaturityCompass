import { describe, expect, test } from "vitest";
import { details } from "../../../src/console/assets/agentPage/details.js";
import { selected } from "../../../src/console/assets/agentPage/facts.js";
import { agentName } from "../../../src/console/assets/chat/taskAddress.js";
import { withStudio } from "../withStudio.js";
import { states } from "./pageStates.js";
import { BUSY_MAC, picture } from "./standIn.js";

describe("the name of an agent", () => {
  test("only an owner changes it, and an agent of a plan keeps the name of the plan", () => {
    const shown = (more: object = {}) => { const s = { ...states()[0]!, ...more }; return String(details(s, selected(s)) || ""); };
    expect(shown()).toContain("Change its name");
    expect(shown({ me: { userId: "two", username: "B", roles: ["OPERATOR"] } })).toBe("");
    const plan = shown({ projects: { projects: [{ projectId: "p", agentId: "agent0", name: "Letters", stage: "aspire" }] } });
    expect(plan).toContain("The name comes from its plan.");
    expect(plan).not.toContain("Change its name");
  });
  test("the chat calls the first agent by its name as soon as it has one", () => {
    expect(["Default Agent", "Anna", undefined].map(name => agentName("default", [{ agentId: "default", agentName: name }]))).toEqual(["", "Anna", ""]);
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an owner gives the agent of a real Studio another name", () => withStudio(async (page, base) => {
  await page.goto(base + "/console/agent?agent=default");
  await page.getByRole("button", { name: "Change its name" }).click();
  const box = page.getByRole("dialog"), name = box.getByLabel("Name", { exact: true });
  await name.fill(" ");
  await box.getByRole("button", { name: "Save" }).click();
  await box.getByText("Write a name first.").waitFor();
  expect(await box.getByLabel("Notes end after days").isVisible()).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await name.evaluate(input => Math.round(input.getBoundingClientRect().width - input.closest("form")!.parentElement!.getBoundingClientRect().width))).toBe(0);
  await picture(page, "agent-details");
  await page.setViewportSize({ width: 1440, height: 900 });
  await name.fill("Anna");
  await name.press("Enter");
  await page.locator("#main").getByText("Saved. AMC signed the change.").waitFor();
  await expect.poll(() => page.locator("h1").innerText()).toContain("Anna");
  await page.reload();
  await expect.poll(() => page.locator("#agentDetails").innerText()).toContain("Anna");
}), BUSY_MAC);
