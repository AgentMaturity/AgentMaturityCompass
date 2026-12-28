import { expect, test } from "vitest";
import { commandEnd } from "../src/tools/commandEnd.js";

test.each([
  ["rg --invalid-argument . 2>/dev/null", 2],
  ["find . -unknown 2>/dev/null", 1],
  ["rg text . 2>/dev/null", 2]
] as const)("reports the failure when %s gives no reason", (command, exitCode) => {
  expect(commandEnd({ args: { command }, exitCode, output: "" })).toEqual({ words: "it gave no output", fine: false });
});

test("explains a search that reports the closed folder", () => {
  expect(commandEnd({ args: { command: "rg text ." }, exitCode: 2, output: "rg: ./.amc: Permission denied" }))
    .toEqual({ words: "it found nothing, and left out the folder .amc, which is closed for commands", fine: true });
});

test("the checks page distinguishes stopped checks from completed checks", async () => {
  const { checksView } = await import("../src/console/assets/changes/checks.js");
  for (const state of ["not-run", "stopped", "waits", "left-out"]) {
    const result = String(checksView({ running: false, list: [{ title: "Check", state, seconds: 1 }] }));
    expect(result).not.toContain("ran on the files");
    expect(result).not.toContain("Your check passed.");
  }
  expect(String(checksView({ running: false, list: [] }))).not.toContain("checks passed");
});
