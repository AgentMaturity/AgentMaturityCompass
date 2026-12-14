import { expect, test } from "vitest";
import { generateFrameworkGuide, listSupportedFrameworks } from "../../src/guide/frameworkGuide.js";

test.each(listSupportedFrameworks())("$id offers a real entry point and no imaginary package", ({ id }) => {
  const guide = generateFrameworkGuide(id);
  expect(JSON.stringify(guide)).not.toMatch(/@amc\/instrument|amc\.instrument|amc run --auto|--assurance live|AMC auto-instrumentation/);
  const quick = guide.quickWins.join("\n");
  expect(quick).toContain("amc quickscore --auto");
  expect(quick).toContain("amc adapters run --agent default --adapter generic-cli --");
  expect(quick).toContain("amc monitor start");
});
