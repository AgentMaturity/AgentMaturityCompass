import { expect, test, vi } from "vitest";
import { addressAction } from "../src/cli/modelsAddress.js";
import { openKey } from "../src/cli/ask/askRun.js";
import * as trials from "../src/experiments/nativeTrialRunner.js";
import * as changes from "../src/review/changeText.js";
import { runReview, type ReviewOptions } from "../src/review/reviewCommand.js";
import { askFolder, setUpFolder } from "./helpers/askFolder.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const here = askFolder(), key = "FIRM_AI_REVIEW_API_KEY";
const patch = "diff --git a/line.ts b/line.ts\n--- a/line.ts\n+++ b/line.ts\n@@ -1 +1 @@\n-one\n+two\n";

async function keepAddress(credential?: string) {
  here.person(true);
  await openKey(here.folder, true, () => { throw new Error("locked"); });
  trustFolderForTest(here.folder);
  await addressAction(here.folder, "ollama", here.ai.url, { yes: true, key: credential }, name => name);
}

async function review(options: ReviewOptions = {}, paths = ["-"]) {
  const out: string[] = [], errors: string[] = [];
  let code: number | undefined;
  here.person(true);
  here.ai.replies = [sent => `VERDICT ${/VERDICT ([0-9a-f]{32}) CLEAN/.exec(sent.messages[0]!.content)![1]} CLEAN`];
  await runReview(paths, { ai: "ollama/small", ...options }, { setUp: setUpFolder, readPipe: async () => patch,
    write: text => { out.push(text); }, error: line => { errors.push(line); }, exit: status => { code = status; } });
  return { code, out: out.join(""), errors: errors.join("\n") };
}

test("a review uses the address of this folder while an example still needs its own selection", async () => {
  await keepAddress();
  expect(() => trials.providerTrialRunner(here.folder, "default", { providerId: "ollama", model: "small" })).toThrow("An example or a test");
  const result = await review();
  expect(result.code, result.errors).toBe(0);
  expect(result.out).toContain("nothing to repair in 1 file");
  expect(here.ai.sent).toHaveLength(1);
  expect(here.ai.sent[0]!.messages.at(-1)!.content).toContain("+two");
});

test("a review uses the folder address for named changes and sends only the readable lines", async () => {
  await keepAddress();
  const closed = patch.replaceAll("line.ts", ".env").replace("+two", "+private");
  const binary = "diff --git a/pic b/pic\nBinary files a/pic and b/pic differ\n";
  vi.spyOn(changes, "changeFromGit").mockResolvedValue({ text: patch + closed + binary, unknown: ["untracked.ts"], more: false, tooLarge: [] });
  const result = await review({}, ["line.ts", ".env", "pic", "untracked.ts"]);
  expect(result.code, result.errors).toBe(0);
  expect(result.errors).toContain("Git does not know 1 new file");
  expect(result.errors).toContain("AMC sent nothing of 1 file");
  expect(result.errors).toContain("There are no lines to read in: pic.");
  expect(here.ai.sent).toHaveLength(1);
  const question = here.ai.sent[0]!.messages.at(-1)!.content;
  expect(question).toContain("+two");
  expect(question).not.toMatch(/private|\.env|untracked\.ts|File: pic/);
});

test("a review takes the key name and the address together", async () => {
  await keepAddress(key);
  vi.stubEnv(key, "local-review-sentinel");
  const start = vi.spyOn(trials, "providerTrialRunner");
  const result = await review({ json: true });
  expect(result.code, result.errors).toBe(0);
  expect(start.mock.calls[0]?.[2]).toMatchObject({ baseUrl: here.ai.url, credential: key });
  expect(here.ai.sent).toHaveLength(1);
  expect(JSON.stringify([result, here.ai.sent])).not.toContain("local-review-sentinel");
});

test("a different typed address or key is refused before the review starts", async () => {
  await keepAddress(key);
  vi.stubEnv(key, "local-review-sentinel");
  const other = here.ai.url.replace("127.0.0.1", "localhost");
  expect(await review({ baseUrl: other })).toMatchObject({ code: 1, errors: expect.stringContaining("Leave out --base-url.") });
  expect(await review({ credential: "FIRM_AI_OTHER_API_KEY" })).toMatchObject({ code: 1, errors: expect.stringContaining("Leave out --credential") });
  expect(here.ai.sent).toHaveLength(0);
});

test("a review uses the typed address when the folder names none", async () => {
  const result = await review({ baseUrl: here.ai.url });
  expect(result.code, result.errors).toBe(0);
  expect(here.ai.sent).toHaveLength(1);
});

test("a review uses the ordinary local route when no address or key is named", async () => {
  // Check the selection, then send the question to the stand-in on its own port.
  const run = trials.providerTrialRunner;
  const start = vi.spyOn(trials, "providerTrialRunner").mockImplementation((workspace, agentId, chosen, options) =>
    run(workspace, agentId, { ...chosen, baseUrl: here.ai.url }, options));
  const result = await review();
  expect(result.code, result.errors).toBe(0);
  const selection = start.mock.calls[0]![2];
  expect(selection.baseUrl).toBeUndefined();
  expect(selection.credential).toBeUndefined();
  expect(here.ai.sent).toHaveLength(1);
});
