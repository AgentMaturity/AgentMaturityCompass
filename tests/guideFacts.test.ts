import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const source = read("src/console/assets/app.js");
const guide = read("docs/CONSOLE.md");

test.each([
  ["Leases", "revocation list signature", "revocationSignatureValid", "expiry, revoke"],
  ["Drift", "run a drift check", "driftCheck", "freeze lift flow"],
  ["Tools (ToolHub)", "pending intents", "/toolhub/pending-intents", "receipt verify actions"],
  ["Budgets", "JSON configuration", "budgetsDraft", "usage vs limits"]
])("%s describes the available console action", (page, current, feature, stale) => {
  const row = guide.split("\n").find(line => line.startsWith("- **" + page + "**"));
  expect(source).toContain(feature);
  expect(row).toContain(current);
  expect(guide).not.toContain(stale);
});

test("review dates are scoped and the playground theme is described separately", () => {
  const statement = read("website/accessibility.html");
  const last = statement.match(/Last reviewed: (\d{4}-\d\d-\d\d)/)?.[1];
  expect(last).toBeTruthy();
  expect(read("docs/ACCESSIBILITY.md")).toContain("separate review on " + last);
  expect(statement).not.toContain("website is dark only");
  expect(statement).toContain("playground also offers a light theme");
});

test("the Python guide, guide menu and bare invocation avoid superseded claims", () => {
  expect(read("platform/README.md")).not.toMatch(/158 .{0,90}modules/);
  expect(read("website/docs/docs.js").split("const INTERNAL_DOCS")[0]).not.toContain("REAL_PEOPLE_COUNCIL");
  expect(read("src/repl/replCli.ts")).not.toContain("wire bare");
  expect(read("src/cli.ts")).toContain("frontDoor");
});
