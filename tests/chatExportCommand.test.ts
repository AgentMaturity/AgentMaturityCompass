/** `/export` in the terminal chat: the page is written and checked by the same functions as in the shell. No AI. */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { parseSessionExportFile } from "../src/cli-session-export-commands.js";
import { buildSessionExport, verifySessionExport } from "../src/observability/sessionExport.js";
import { renderSessionExportHtml } from "../src/observability/sessionExportHtml.js";
import { defaultOpsPolicy, opsPolicyPath } from "../src/ops/policy.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { seedChat } from "./helpers/recordedChat.js";
import { amcEnds, amcPrints, asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", at = { project: "", home: "" };
/** Stands between writing and checking: what somebody does to the page. */
let meanwhile = (_path: string): void => {};
const has = (argv: readonly string[], flag: string) => argv.includes(flag), after = (argv: readonly string[], word: string) => argv[argv.indexOf(word) + 1]!;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-export-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test"); vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" }); trustFolderForTest(at.project);
  meanwhile = () => {};
  amcPrints(argv => {
    if (has(argv, "verify-export")) {
      const path = after(argv, "verify-export"), { doc, error } = parseSessionExportFile(path, readFileSync(path, "utf8"));
      const checked = verifySessionExport(doc, { expectedFingerprint: after(argv, "--expect-monitor"), acceptUnverifiableContent: has(argv, "--accept-unverifiable-content") });
      return JSON.stringify({ ...checked, ok: checked.ok && error === null });
    }
    if (!has(argv, "export")) return undefined;
    const doc = buildSessionExport({ workspace: at.project, sessionId: after(argv, "export"), includeContent: has(argv, "--include-content"), decryptContent: has(argv, "--decrypt-content") });
    writeFileSync(after(argv, "--out"), renderSessionExportHtml(doc), { mode: 0o600 });
    meanwhile(after(argv, "--out"));
    return JSON.stringify({ monitorKeyFingerprint: doc.monitorKeyFingerprint });
  });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const seed = (more: Parameters<typeof seedChat>[4] = {}) => seedChat(at.project, "old", "The March invoice", "It is twelve.", more);
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", session: "old" });
const file = (name: string) => join(at.project, name);

test("after a yes the page holds the words, passes its check, and the code and the limit are said", async () => {
  seed();
  const { said, problems } = await chat("/export report.html", "y");
  expect(problems).toEqual([]);
  const page = readFileSync(file("report.html"), "utf8");
  expect(page).toContain("It is twelve.");
  if (process.platform !== "win32") expect(statSync(file("report.html")).mode & 0o777).toBe(0o600);
  expect(said).toContain("The page will hold every word of this chat, and whoever gets the file can read it.");
  expect(said).toMatch(/amc session verify-export "report\.html" --expect-monitor [0-9a-f]{64}/);
  expect(said).toContain("Send the code on another way than the file.");
  expect(said).toContain("does not notice when its last steps were cut off");
  expect(said).not.toContain("missing in the page");
}, 60_000);

test("n writes nothing; without a name the page gets one with the time; a name may stand outside the folder", async () => {
  seed();
  expect((await chat("/export report", "n")).said).toContain("Nothing was written.");
  expect(existsSync(file("report.html"))).toBe(false);
  expect((await chat("/export", "y")).said).toMatch(/project\/chat-\d{4}-\d\d-\d\d-\d{4}\.html/);
  expect((await chat(`/export "${join(root, "my report.html")}"`, "y")).problems).toEqual([]);
  expect(existsSync(join(root, "my report.html"))).toBe(true);
}, 60_000);

test("a file that is there, a sealed file, another ending and a missing folder are refused before anything is asked", async () => {
  seed(); writeFileSync(file("report.html"), "mine");
  const { problems, said } = await chat("/export report.html", "/export chat.json", "/export chat.pdf", "/export no/such/a.html");
  expect(problems.filter(line => line !== "failed")).toEqual(["report.html exists. Choose another name.",
    "A sealed file needs a chat that is closed for good. The page can be checked too: /export report.html",
    "The page needs a name that ends in .html, as in /export report.html.", `There is no folder ${file("no/such")}. Nothing was written.`]);
  expect(said).not.toContain("The page will hold");
  expect(readFileSync(file("report.html"), "utf8")).toBe("mine");
}, 60_000);

test("missing texts are counted, a changed page is never called checked, and a refused export says so", async () => {
  seed();
  meanwhile = path => {
    const doc = buildSessionExport({ workspace: at.project, sessionId: "old", includeContent: true, decryptContent: true });
    const content = Object.fromEntries(Object.keys(doc.content!).map(id => [id, { unavailable: "vault is locked" }]));
    writeFileSync(path, renderSessionExportHtml({ ...doc, content }));
  };
  expect((await chat("/export a.html", "y")).said).toMatch(/\d+ texts of this chat are missing in the page, because AMC could not read them\. Is this folder locked\? amc vault unlock opens it\./);
  meanwhile = path => { writeFileSync(path, readFileSync(path, "utf8").replaceAll("twelve", "eleven")); };
  const changed = await chat("/export b.html", "y");
  expect(changed.problems).toContain("AMC could not check this page, so do not send it. /verify checks the record of this chat.");
  expect(changed.said).not.toContain("session verify-export");
  amcEnds(argv => has(argv, "export") ? 1 : undefined);
  expect((await chat("/export c.html", "y")).problems).toContain("AMC did not write the page.");
}, 60_000);

test("a folder that keeps its words locked gets a page without them, and the question says so", async () => {
  seed();
  const policy = defaultOpsPolicy();
  writeFileSync(opsPolicyPath(at.project), YAML.stringify({ ...policy, opsPolicy: { ...policy.opsPolicy, encryption: { ...policy.opsPolicy.encryption, ledgerEncryptionEnabled: true } } }));
  const { said, problems } = await chat("/export report.html", "y");
  expect(problems).toEqual([]);
  expect(said).toContain("The rules of this folder keep the words of its chats locked");
  expect(readFileSync(file("report.html"), "utf8")).not.toContain("It is twelve.");
}, 60_000);
