import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { registerSessionRewindCommand } from "../src/cli-session-rewind-command.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runSentences } from "../src/evidence/recordSentences.js";
import { kindOf, whoOf } from "../src/evidence/recordWords.js";
import type { SandboxBackend } from "../src/sandbox/sandboxTypes.js";
import { chosenFiles, commit, commitInTerminal } from "../src/setup/chat-commands/commit.js";
import { changeSettings, resetSettings } from "../src/settings/settingsStore.js";
import { commitChange, commitPlan, type CommitPlace } from "../src/toolhub/commitChange.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { filesFolder, inOut, type FilesFolder } from "./helpers/chatWithFiles.js";

/** `/commit` and `amc session commit` on a chat with real signed rows. The fence is made up, so this also runs where there is none. */
let f: FilesFolder, chat = "", home = "";
const git = (...args: string[]): string => execFileSync("git", args, { cwd: f.workspace, encoding: "utf8" }).trim();
const backend: SandboxBackend = { kind: "seatbelt", available: () => ({ ok: true }), async run(command, cwd, policy) {
  const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8", env: { ...process.env, GIT_DIR: undefined } });
  return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout, stderr: done.stderr, writableRoots: policy.writableRoots };
} };
const rows = () => { const ledger = openLedger(f.workspace); try { return ledger.getAllEvents().filter(({ meta_json }) => meta_json.includes('"COMMIT_')).map(({ payload_inline }) => JSON.parse(payload_inline!)); } finally { ledger.close(); } };
const place = (): CommitPlace => ({ workspace: f.workspace, sessionId: chat, person: THIS_COMPUTER, backend });
async function talk(answers: (string | null)[], words = ""): Promise<string[]> {
  const heard: string[] = [], say = (line: string) => { heard.push(line); };
  await commitInTerminal(words, { workspace: f.workspace, sessionId: chat, say, log: say, question: async (prompt) => { heard.push(prompt); return answers.shift() ?? null; } }, backend);
  return heard;
}

beforeAll(async () => {
  clearAgentMarkersForTest();
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-commit-home-")));
  f = filesFolder();
  chat = await f.chat([["fs.write", { path: inOut("menu.md"), content: "soup\n" }], ["fs.write", { path: inOut("list.md"), content: "milk\n" }]]);
}, 180_000);
beforeEach(() => {
  vi.stubEnv("HOME", home); vi.stubEnv("XDG_CONFIG_HOME", undefined);
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Meera Shah\n\temail = meera@example.test\n");
  rmSync(join(f.workspace, ".git"), { recursive: true, force: true });
  git("init", "-q", ".");
  writeFileSync(join(f.workspace, "mine.txt"), "x\n");
  resetSettings(THIS_COMPUTER, { workspace: f.workspace });
});
afterEach(() => { process.exitCode = undefined; vi.restoreAllMocks(); });
afterAll(() => { f.close(); rmSync(home, { recursive: true, force: true }); });

test("/commit shows the files, asks for the words and makes the commit of what this chat changed", async () => {
  changeSettings(THIS_COMPUTER, { "code.commit-line": "An AI helped with this change.", "code.commit-record": true }, { workspace: f.workspace });
  const before = rows().length, heard = (await talk(["", "Plan the week", "commit"])).join("\n");
  expect(heard).toMatch(/\* workspace\/output\/list\.md \(new\)[\s\S]*\* workspace\/output\/menu\.md \(new\)/);
  expect(heard).toContain("This commit holds 2 files, in the name of Meera Shah <meera@example.test>:");
  expect(heard).toMatch(/Commit [a-f0-9]{10} is made\. Nothing was sent anywhere\./);
  expect(git("show", "--name-only", "--format=%B").split("\n").filter(Boolean)).toEqual(["Plan the week", "An AI helped with this change.", `AMC-Record: ${chat}`, inOut("list.md"), inOut("menu.md")]);
  const [asked, done] = rows().slice(before);
  expect(asked).toMatchObject({ auditType: "COMMIT_INTENDED", files: 2, line: true, record: true, by: { how: "terminal-no-sign-in" } });
  expect(done).toMatchObject({ auditType: "COMMIT_BY_PERSON", files: 2, commit: git("rev-parse", "HEAD"), intendedEventId: expect.any(String) });
  expect(JSON.stringify([asked, done]), "no words, no path, no address").not.toMatch(/Plan the week|menu\.md|list\.md|meera@/);
  for (const type of ["COMMIT_INTENDED", "COMMIT_BY_PERSON", "COMMIT_NOT_MADE"]) { expect(kindOf(type, {})).toBe("change"); expect(whoOf(type, done, true)).toBe(done.by.user); expect(runSentences).toHaveProperty(type); }
});

test("the last question of the chat is the first line, and anything but commit changes nothing", async () => {
  const before = rows().length, { first } = await commitPlan(place());
  expect(first.length).toBeLessThanOrEqual(72);
  expect(first).toMatch(/^\{"tool":"fs\.write"/);
  expect((await talk(["all", "", "yes"])).at(-1)).toBe("No commit was made.");
  expect((await talk(["9"])).at(-1)).toBe("That is no number of the list. No commit was made.");
  expect(rows()).toHaveLength(before);
  expect(chosenFiles([{ mine: false, closed: false }, { mine: true, closed: true }], "all")).toHaveLength(1);
  expect(chosenFiles([{ mine: false, closed: false }, { mine: true, closed: false }], "1, 2")).toHaveLength(2);
});

test("what stands in the way comes first, with a command to copy", async () => {
  writeFileSync(join(home, ".gitconfig"), "");
  expect(await talk([])).toEqual([expect.stringContaining("Git does not know your name yet."), expect.stringContaining("user.name"), expect.stringContaining("user.email")]);
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = M\n\temail = m@example.test\n[commit]\n\tgpgsign = true\n");
  expect((await talk([""], "Plan the week")).slice(-2)).toEqual([expect.stringContaining("AMC does not touch that key."), `  git --literal-pathspecs add --intent-to-add -- ${inOut("list.md")} ${inOut("menu.md")} && git --literal-pathspecs commit -m 'Plan the week' -- ${inOut("list.md")} ${inOut("menu.md")}`]);
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = M\n\temail = m@example.test\n");
  changeSettings(THIS_COMPUTER, { "code.commit-line": "Reviewed by Sam" }, { workspace: f.workspace });
  expect((await talk([])).join()).toContain("It may not say that a person checked the change. Change it in Settings");
  const plan = await commitPlan(place());
  await expect(commitChange(place(), { files: plan.files.filter(({ mine }) => mine), message: "x" }, undefined, async () => true)).rejects.toThrow("It may not say that a person checked the change.");
});

test("a commit that Git refuses leaves a row that says so", async () => {
  writeFileSync(join(f.workspace, ".git", "HEAD.lock"), "");
  const before = rows().length;
  await expect(talk(["", "Plan the week", "commit"])).rejects.toThrow("Git did not make the commit.");
  expect(rows().slice(before).map(({ auditType }) => auditType)).toEqual(["COMMIT_INTENDED", "COMMIT_NOT_MADE"]);
});

test("a program that an AI started makes no commit, and the command says why", async () => {
  expect(commit).toMatchObject({ name: "commit", changes: true });
  vi.stubEnv("CLAUDECODE", "1");
  try { await expect(talk([])).rejects.toThrow("Only a person at a terminal can make a commit here"); } finally { vi.stubEnv("CLAUDECODE", undefined); }
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  const said: string[] = [], here = vi.spyOn(process, "cwd").mockReturnValue(f.workspace);
  vi.spyOn(console, "error").mockImplementation((line: string) => { said.push(line); });
  const program = new Command().exitOverride();
  registerSessionRewindCommand(program.command("session"));
  await program.parseAsync(["node", "amc", "session", "commit", "-m", "x"]);
  here.mockRestore();
  expect(said.join()).toContain("stdin is not a terminal. No commit was made.");
  expect(process.exitCode).toBe(1);
});

import { existsSync } from "node:fs";
import * as processes from "../src/exec/runProcess.js";
import { pullRequest, sendBranch, UNSURE } from "../src/toolhub/sendBranch.js";

test.each(["sent", "refused", "timeout"])("sending a branch to a bare repository records the outcome (%s)", async outcome => {
  const server = realpathSync(mkdtempSync(join(tmpdir(), "amc-remote-")));
  const audit = () => {
    const ledger = openLedger(f.workspace);
    try {
      return ledger.getAllEvents().filter(row => row.meta_json.includes('"BRANCH_')).map(row =>
        ({ id: row.id, ...JSON.parse(row.payload_inline!) as { auditType: string; intendedEventId?: string } }));
    } finally { ledger.close(); }
  };
  const before = audit().length, privateDirs = new Set<string>();
  const run = processes.runProcess, oldDir = process.env.GIT_DIR;
  try {
    git("init", "--bare", "-q", server);
    git("symbolic-ref", "HEAD", "refs/heads/week");
    git("add", "mine.txt");
    git("commit", "-qm", "Plan the week");
    git("remote", "add", "origin", "https://github.com/clinic/notes.git");

    const draft = await pullRequest(f.workspace, chat, { backend });
    expect(draft.send).toMatchObject({ commits: 1, there: false, problem: null });
    const shown = { ...draft.place!, branch: "week", commit: git("rev-parse", "HEAD") };
    expect(await sendBranch(place(), shown, undefined, async () => false)).toBeNull();
    expect(audit()).toHaveLength(before);
    // Keep every transport call local. The two URL checks still see the address in the draft.
    vi.spyOn(processes, "runProcess").mockImplementation(spec => {
      if (spec.argv[0] !== "git" || !spec.cwd.includes("send-branch-")) return run(spec);
      privateDirs.add(spec.cwd);
      expect(spec.env.GIT_DIR).toBeUndefined();
      const transport = spec.argv.some(arg => ["fetch", "ls-remote", "push"].includes(arg));
      if (!transport) return run(spec);
      const push = spec.argv.includes("push");
      if (push && outcome === "timeout") {
        const child = run({ ...spec, argv: ["git", "--version"] });
        return { ...child, done: child.done.then(result => ({ ...result, terminatedBy: "timeout" as const })) };
      }
      expect(spec.argv).toContain("there");
      const argv = spec.argv.map(arg => arg === "there" ? server : arg);
      const action = argv.findIndex(arg => ["fetch", "ls-remote", "push"].includes(arg));
      argv.splice(action, 0, "-c", "protocol.file.allow=always", "-c", "protocol.https.allow=never", "-c", "protocol.ssh.allow=never");
      if (push && outcome === "refused") argv.splice(argv.indexOf("push") + 1, 0, "--receive-pack=false");
      return run({ ...spec, argv });
    });
    process.env.GIT_DIR = join(home, "other.git");
    const sent = sendBranch(place(), shown, undefined, async () => true);
    if (outcome === "sent") {
      await expect(sent).resolves.toMatchObject({ commit: shown.commit, there: false, record: expect.any(String) });
      expect(execFileSync("git", ["--git-dir", server, "rev-parse", "refs/heads/week"], { encoding: "utf8" }).trim()).toBe(shown.commit);
    } else await expect(sent).rejects.toThrow(outcome === "timeout" ? UNSURE : /server|Git/);
    const events = audit().slice(before);
    expect(events.map(row => row.auditType)).toEqual(["BRANCH_SEND_INTENDED", ...(outcome === "timeout" ? [] : [outcome === "sent" ? "BRANCH_SENT_BY_PERSON" : "BRANCH_NOT_SENT"])]);
    if (outcome !== "timeout") expect(events[1]!.intendedEventId).toBe(events[0]!.id);
    expect(privateDirs.size).toBe(1);
    for (const path of privateDirs) expect(existsSync(path)).toBe(false);
  } finally {
    if (oldDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldDir;
    vi.restoreAllMocks();
    rmSync(server, { recursive: true, force: true });
  }
}, 60_000);
