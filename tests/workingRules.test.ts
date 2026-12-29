import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { handleComplianceRoute } from "../src/api/complianceRouter.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import * as policyStore from "../src/governor/actionPolicyStore.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { governorOutcomes } from "../src/governor/yesOutcomes.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { codingActionPolicy } from "../src/setup/starterProfiles.js";
import { missingWorkingRules, starterToolsText, startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { defaultToolsConfig, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import * as toolsStore from "../src/toolhub/toolhubValidators.js";
import type { ActionClass } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { installObservedRun } from "./helpers/actionPolicyFixtures.js";
import { agentCall, OWNER_ONE, OWNER_TWO, sentMessages, switchOn } from "./helpers/agentCall.js";
import { callRoute } from "./helpers/routeCall.js";

/** An owner of a workspace that AMC made before a yes worked switches the working rules on, and back. */
const ROUTE = "/api/v1/policy/working-rules";
const dirs: string[] = [];
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "working-rules"); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** A workspace as every version before this one made it: tools off, and a yes that only simulates. */
const earlier = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-working-rules-"))); dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  mkdirSync(join(dir, "workspace", "output"), { recursive: true });
  return dir;
};
const TOOLS = "tools.yaml", POLICY = "action-policy.yaml";
const bytes = (workspace: string, file: string): string => readFileSync(join(workspace, ".amc", file), "utf8");
interface KindRow { readonly actionClass: ActionClass; readonly now: string; readonly then: string; readonly tools: readonly string[] }
interface Answer { readonly status: number; readonly code?: string; readonly error?: string; readonly data?: {
  readonly signed: boolean; readonly set: string; readonly digest: string; readonly eventId?: string; readonly kinds: readonly KindRow[]; readonly added: readonly string[];
  readonly removed: readonly string[]; readonly openRequestsThatEnd: number; readonly words: readonly string[] } }
const press = async (workspace: string, body: Record<string, unknown>): Promise<Answer> => {
  const answer = await callRoute((path, method, req, res, dir) => handleComplianceRoute(path, method, req, res, dir, () => true, "owner-1"), workspace, "POST", ROUTE, body);
  return { status: answer.status, ...(answer.json as object) } as Answer;
};
/** Reads what changes, and signs exactly that. */
const sign = async (workspace: string, set: "working" | "previous"): Promise<Answer> => {
  const seen = await press(workspace, { set });
  expect(seen, JSON.stringify(seen)).toMatchObject({ status: 200, data: { signed: false, set } });
  const signed = await press(workspace, { set, approve: seen.data!.digest });
  expect(signed, JSON.stringify(signed)).toMatchObject({ status: 201, data: { signed: true, set, digest: seen.data!.digest } });
  return signed;
};
const refused = ({ status, code, error }: Answer) => [status, code, error];
const CHANGED = [409, "RULES_CHANGED", "The rules changed while you read this. Look at the changes again."];
const NOTHING = [409, "NOTHING_TO_CHANGE", "There is nothing to switch on."];
const NO_EARLIER = [409, "NO_WAY_BACK", "There are no earlier rules to go back to."];
const LATER_CHANGE = [409, "NO_WAY_BACK", "The rules were changed again after the switch, so AMC does not put the old ones back."];
const NOT_TRUSTED = [409, "RULES_NOT_TRUSTED", "AMC could not check the rules of this workspace, so it changed nothing."];
const STOPPED = [409, "SWITCH_STOPPED", "The switch stopped half-way. Look at the changes again, then finish it or go back."];
/** Every file under `.amc` with its content and time, to see that nothing was written. */
const everything = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? everything(join(dir, entry.name))
  : /-(?:shm|wal)$/.test(entry.name) ? [] : [`${join(dir, entry.name)} ${statSync(join(dir, entry.name)).mtimeMs} ${sha256Hex(readFileSync(join(dir, entry.name)))}`]).sort();
/** One change to a file and one message, each with enough yeses. */
const tries = async (workspace: string, name: string): Promise<{ saved: boolean; sent: boolean }> => {
  await agentCall({ workspace, tool: "fs.write", args: { path: `workspace/output/${name}.txt`, content: name }, voters: [OWNER_ONE] });
  await agentCall({ workspace, tool: "test.send", args: { text: name }, voters: [OWNER_ONE, OWNER_TWO] });
  return { saved: existsSync(join(workspace, `workspace/output/${name}.txt`)), sent: sentMessages(workspace).includes(name) };
};
const yesRuns = (workspace: string): ActionClass[] => governorOutcomes(workspace).outcomes.filter((row) => row.afterYes === "runs").map((row) => row.actionClass);

describe("an owner switches the working rules on, and back", () => {
  it("an old workspace: AMC first says what changes and writes nothing; once signed, a yes works, and the way back is the same action", async () => {
    const dir = earlier(), before = everything(join(dir, ".amc")), old = [bytes(dir, TOOLS), bytes(dir, POLICY)];
    const { status, data } = await press(dir, { set: "working" });
    expect(status).toBe(200);
    expect(everything(join(dir, ".amc")), "looking writes nothing").toEqual(before);
    const off = "It does not run. No tool works here until an owner switches the working rules on.";
    expect(data!.kinds).toEqual([
      { actionClass: "READ_ONLY", now: off, then: "It runs on its own.", tools: ["fs.read", "ls", "glob", "grep", "todo", "plan", "plan_exit", "ask_user", "amc_look", "skill.load", "delegate"] },
      { actionClass: "WRITE_LOW", now: off, then: "It asks first. One person says yes, then it runs.", tools: ["fs.write", "fs.edit"] },
      { actionClass: "WRITE_HIGH", now: off, tools: [], then: "It asks first. Two people say yes, then it runs. A person who started the agent while signed in does not count."
        + " Too few people here may say yes, so it cannot run yet. Invite someone. No tool of this kind is switched on here." },
    ]);
    expect([data!.added, data!.removed]).toEqual([["todo", "plan", "plan_exit", "ask_user", "amc_look", "skill.load", "delegate"], ["apply_patch", "bash", "git.status", "git.commit", "git.push", "http.fetch", "process.spawn"]]);
    expect(data!.openRequestsThatEnd).toBe(0);
    expect(data!.words).toEqual([
      `Reading (fs.read, ls, glob, grep, todo, plan, plan_exit, ask_user, amc_look, skill.load, delegate). Until now: ${off} From now on: It runs on its own.`,
      `Saving or changing a file (fs.write, fs.edit). Until now: ${off} From now on: It asks first. One person says yes, then it runs.`,
      `Sending, deleting or running a command. Until now: ${off} From now on: ${data!.kinds[2]!.then}`,
      "Sending, deleting or running a command no longer needs a ticket from an owner.",
      "AMC replaces the list of tools with its newest one, because nobody had changed the old one."
        + " No longer offered: apply_patch, bash, git.status, git.commit, git.push, http.fetch, process.spawn. New: todo, plan, plan_exit, ask_user, amc_look, skill.load, delegate.",
      "The AI may then read and search every file of this folder without a question.", "The AI may then change every file of this folder after a yes.", "Files that usually hold secrets are closed.",
      "An AI may then start a skill by itself, among those that a person accepted.",
      "AMC refuses to write what looks like a key into a file.",
      "New in the list: the to-do list of the AI, its plan and its questions. They change no file.",
      "New in the list: an AI may look at what AMC knows about its agent, in numbers. It changes nothing there.",
      "A chat that is open now may have to be started again, because the list of tools changes.",
    ]);

    const signed = await press(dir, { set: "working", approve: data!.digest });
    expect(signed).toEqual({ status: 201, ok: true, data: { signed: true, set: "working", digest: data!.digest, eventId: expect.any(String), words: data!.words } });
    expect(bytes(dir, TOOLS)).toBe(YAML.stringify(startingToolsConfig()));
    expect(yesRuns(dir)).toEqual(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"]);
    expect(refused(await press(dir, { set: "working" })), "switched on once").toEqual(NOTHING);
    const secret = await agentCall({ workspace: dir, tool: "fs.write", args: { path: ".env", content: "x" }, voters: [OWNER_ONE] });
    expect([secret.asked, existsSync(join(dir, ".env"))]).toEqual([[], false]);
    const call = await agentCall({ workspace: dir, tool: "fs.write", args: { path: "workspace/output/yes.txt", content: "yes" }, voters: [OWNER_ONE] });
    expect([call.outcome, readFileSync(join(dir, "workspace/output/yes.txt"), "utf8")]).toEqual(["OK", "yes"]);

    // The firewall cannot be taken away again, so the old list with its shell must not come back either.
    const back = await sign(dir, "previous");
    expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual([YAML.stringify(startingToolsConfig()), old[1]]);
    expect(policyStore.verifiedActionPolicy(dir)?.digest).toBe(sha256Hex(old[1]!));
    expect(back.data!.words).toContain("Tools that only read go on working, and the list of tools stays. AMC cannot go back to a workspace where no tool works.");
    expect(yesRuns(dir)).toEqual(["READ_ONLY"]);
    expect((await tries(dir, "after going back")).saved).toBe(false);
    expect(refused(await press(dir, { set: "previous" }))).toEqual(NO_EARLIER);
    await sign(dir, "working");
    expect(yesRuns(dir), "and on again").toEqual(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"]);
  }, 240_000);

  const REACH = /then (?:lets the AI )?(?:read|search|change)|hold secrets/, reach = async (dir: string, set: "working" | "previous" = "working") => (await press(dir, { set })).data!.words.filter((line) => REACH.test(line));
  it("says from where to where the AI reaches further, and whether AMC asks, before the owner signs it", async () => {
    const dir = earlier();
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    writeFileSync(join(dir, "diary.txt"), "private\n");
    const read = async () => await agentCall({ workspace: dir, tool: "fs.read", args: { path: "diary.txt" }, voters: [OWNER_ONE] });
    expect((await read()).content).toContain("not in allowlist");
    const { data } = await press(dir, { set: "working" });
    expect(data!.kinds.map((row) => row.actionClass), "reading was free before and stays free, so no line of a kind says it").not.toContain("READ_ONLY");
    expect(await reach(dir)).toEqual(["The AI may then read and search every file of this folder without a question, not only ./workspace/.",
      "The AI may then change every file of this folder after a yes, not only ./workspace/output/.", "Files that usually hold secrets are closed."]);
    await sign(dir, "working");
    expect(await read()).toMatchObject({ asked: [], content: expect.stringContaining("private") as unknown });
    expect(await reach(dir, "previous"), "the way back reaches less far").toEqual([]);
  }, 240_000);

  it("names the wider reach too while work is stopped, and when a yes runs no change here", async () => {
    const stopped = earlier(), without = earlier(), tried = earlier(), nobody = earlier(), policy = defaultActionPolicy(), { approvalPolicy } = defaultApprovalPolicy();
    for (const dir of [stopped, tried, nobody]) writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    for (const workspace of [stopped, without]) createFreezeIncident({ workspace, agentId: "default", ruleId: "test-stop", previousRunId: "first", currentRunId: "second",
      deltas: { overallDrop: 1, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 0 }, actionClasses: ["READ_ONLY", "WRITE_LOW"], reason: "test" });
    initActionPolicy(tried, { ...policy, actions: policy.actions.map((rule) => rule.actionClass === "WRITE_LOW" ? { ...rule, allowExecute: false } : rule) });
    initApprovalPolicy(nobody, { approvalPolicy: { ...approvalPolicy, actionClasses: { ...approvalPolicy.actionClasses, WRITE_LOW: { ...approvalPolicy.actionClasses.WRITE_LOW!, requiredApprovals: 0 } } } });
    const change = "The list of tools then lets the AI change every file of this folder, not only ./workspace/output/.", closed = "Files that usually hold secrets are closed.";
    expect(await reach(stopped)).toEqual(["The list of tools then lets the AI read and search every file of this folder, not only ./workspace/.", change, closed]);
    expect(await reach(without), "no tool worked here until now").toEqual(["The list of tools then lets the AI read, search and change every file of this folder.", closed]);
    for (const dir of [tried, nobody]) expect(await reach(dir)).toEqual(["The AI may then read and search every file of this folder without a question, not only ./workspace/.", change, closed]);
  }, 240_000);

  it("names the places of a list that somebody wrote, once its tools begin to work, and claims no closed file", async () => {
    const dir = earlier(), { tools } = defaultToolsConfig(), only = (name: string, place: string) => ({ ...tools.allowedTools.find((tool) => tool.name === name)!, allow: { paths: [place] } });
    toolsStore.initToolsConfig(dir, { tools: { ...tools, allowedTools: [only("fs.read", "./**"), only("grep", "./reports/**"), only("fs.edit", "./drafts/*.md")] } });
    expect(await reach(dir)).toEqual(["The AI may then read every file of this folder without a question.", "The AI may then search ./reports/ without a question.", "The AI may then change ./drafts/*.md after a yes."]);
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    expect(await reach(dir), "with the firewall on it reaches these places already").toEqual([]);
    const other = earlier();
    toolsStore.initToolsConfig(other, { tools: { ...tools, allowedTools: [{ ...only("fs.edit", "./drafts/*.md"), actionClass: "WRITE_HIGH" }] } });
    expect(await reach(other), "under another kind AMC does not say who is asked").toEqual(["The list of tools then lets the AI change ./drafts/*.md."]);
  }, 240_000);

  it("says that secret files are closed only when every tool for files keeps away from them, also a search without names of its own", async () => {
    const dir = earlier(), { tools } = startingToolsConfig(), closed = "Files that usually hold secrets are closed.";
    const rows = tools.allowedTools.map((tool) => tool.name === "grep" ? { ...tool, deny: undefined } : tool);
    for (const [names, says] of [[["grep"], false], [["grep", "fs.write"], false], [["grep", "fs.read"], true], [["fs.read"], true]] as const) {
      toolsStore.initToolsConfig(dir, { tools: { ...tools, allowedTools: rows.filter((tool) => (names as readonly string[]).includes(tool.name)) } });
      const words = await reach(dir);
      expect(words[0], names.join()).toContain("every file of this folder without a question");
      expect(words.includes(closed), names.join()).toBe(says);
    }
  }, 240_000);

  it("keeps a list of tools that somebody wrote, and every value that is stricter", async () => {
    const dir = earlier(), policy = defaultActionPolicy();
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    switchOn(dir, ["test.send"]); // the owner wrote this list: it still offers grep and a shell
    initActionPolicy(dir, { ...policy, actions: policy.actions.map((rule) => rule.actionClass === "WRITE_LOW" ? { ...rule, allowExecute: false } : rule) });
    const old = [bytes(dir, TOOLS), bytes(dir, POLICY)], { data } = await press(dir, { set: "working" });
    expect(data!.kinds.map((row) => row.actionClass)).toEqual(["WRITE_HIGH"]);
    expect(data!.kinds[0]!.tools).toEqual(["bash", "process.spawn", "test.send"]);
    expect([data!.added, data!.removed]).toEqual([[], []]);
    await sign(dir, "working");
    expect(bytes(dir, TOOLS)).toBe(old[0]);
    expect(await tries(dir, "stricter")).toEqual({ saved: false, sent: true });
    await sign(dir, "previous");
    expect([bytes(dir, TOOLS), bytes(dir, POLICY)], "byte for byte").toEqual(old);
    expect(await tries(dir, "back again")).toEqual({ saved: false, sent: false });
  }, 240_000);

  /** The files as earlier versions wrote them. */
  const DEFAULT_LISTS = "tests/fixtures/default-tool-lists";
  it.each(readdirSync(DEFAULT_LISTS))("a default list of an earlier version that nobody touched gives way to the newest one (%s)", (file) => {
    const written = readFileSync(join(DEFAULT_LISTS, file), "utf8"), tools = toolsConfigSchema.parse(YAML.parse(written));
    const after = (text: string) => missingWorkingRules({ policy: defaultActionPolicy(), tools, toolsDigest: sha256Hex(text), approvals: defaultApprovalPolicy(), firewall: true })?.tools;
    expect(after(written)).toEqual(startingToolsConfig());
    expect(after(`${written}# mine\n`), "one line more, and somebody wrote it").toBe(tools);
  });

  it.each(readdirSync("tests/fixtures/coding-tool-lists"))("an untouched coding list keeps its shell, question rules and sites and gains the missing tools (%s)", (file) => {
    const written = readFileSync(join("tests/fixtures/coding-tool-lists", file), "utf8"), tools = toolsConfigSchema.parse(YAML.parse(written));
    const after = (text: string) => missingWorkingRules({ policy: codingActionPolicy(), tools, toolsDigest: sha256Hex(text), approvals: defaultApprovalPolicy(), firewall: true });
    const { tools: next, kinds } = after(written)!, added = ["ls", "glob", "grep", "skill.load", "job_start", "job_list", "job_output", "job_kill", "todo", "plan", "plan_exit", "ask_user", "amc_look", "delegate"];
    expect(kinds).toEqual([]);
    const missing = added.filter(name => !tools.tools.allowedTools.some(tool => tool.name === name));
    const kept = next.tools.allowedTools.filter(({ name }) => !missing.includes(name));
    if (file === "2026-12-28.yaml") {
      expect(written).toBe(starterToolsText({ spillRead: true, search: true, record: true, look: true, hide: true, looking: "lines" }));
      expect(missing).toEqual(["delegate"]);
    } // the file tools close more usual names of secret files
    expect(kept).toEqual(tools.tools.allowedTools.map((tool) => ({ ...tool, ...(tool.name === "bash" && { nativeSandbox: { ...tool.nativeSandbox, homeReading: "closed" } }), ...(tool.name.startsWith("fs.") && { deny: { ...tool.deny, paths: expect.arrayContaining(tool.deny!.paths!) as unknown } }) })));
    expect(next.tools.allowedTools.map(({ name }) => name).sort()).toEqual([...tools.tools.allowedTools.map(({ name }) => name), ...missing].sort());
    expect(after(`${written}# mine\n`), "one line more, and somebody wrote it").toBeNull();
  });

  it("a folder with yesterday's starting list is offered the new tools, in words that say what the AI may do", async () => {
    const dir = earlier();
    initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    writeFileSync(join(dir, ".amc", TOOLS), readFileSync(join(DEFAULT_LISTS, "2026-12-23.yaml")));
    toolsStore.signToolsConfig(dir);
    const { data } = await press(dir, { set: "working" });
    expect([data!.kinds, data!.added, data!.removed]).toEqual([[], ["grep", "todo", "plan", "plan_exit", "ask_user", "amc_look", "skill.load", "delegate"], []]);
    expect(data!.words).toEqual(["AMC adds to the list of tools: grep, todo, plan, plan_exit, ask_user, amc_look, skill.load, delegate. Nobody had changed the list.",
      "The AI may then search every file of this folder without a question.", "Files that usually hold secrets are closed.",
      "An AI may then start a skill by itself, among those that a person accepted.",
      "AMC refuses to write what looks like a key into a file.",
      "New in the list: the to-do list of the AI, its plan and its questions. They change no file.",
      "New in the list: an AI may look at what AMC knows about its agent, in numbers. It changes nothing there.",
      "A chat that is open now may have to be started again, because the list of tools changes."]);
    await sign(dir, "working");
    writeFileSync(join(dir, "plain.txt"), "a price\n");
    // No question and no refusal. What it finds is in searchTools.test.ts: the search needs the built program.
    const found = await agentCall({ workspace: dir, tool: "grep", args: { pattern: "price", path: "." }, voters: [OWNER_ONE] });
    expect(found.asked).toEqual([]);
    expect(found.content).toMatch(/grepWorker|plain\.txt/);
    await sign(dir, "previous");
    expect(bytes(dir, TOOLS)).toBe(readFileSync(join(DEFAULT_LISTS, "2026-12-23.yaml"), "utf8"));
  }, 240_000);

  it("a coding folder signs the search in, keeps its shell and the note at the top of its list, and can go back", async () => {
    const dir = earlier(), before = readFileSync("tests/fixtures/coding-tool-lists/2026-12-23.yaml", "utf8");
    initActionPolicy(dir, codingActionPolicy());
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    writeFileSync(join(dir, ".amc", TOOLS), before);
    toolsStore.signToolsConfig(dir);
    const { data } = await press(dir, { set: "working" });
    expect([data!.kinds, data!.added, data!.removed]).toEqual([[], ["ls", "glob", "grep", "skill.load", "job_start", "job_list", "job_output", "job_kill", "todo", "plan", "plan_exit", "ask_user", "amc_look", "delegate"], []]);
    await sign(dir, "working");
    const current = starterToolsText({ spillRead: true, search: true, record: true, look: true, helpers: true });
    const header = before.slice(0, before.indexOf("\ntools:"));
    expect(bytes(dir, TOOLS)).toBe(header + current.slice(current.indexOf("\ntools:")));
    expect(toolsStore.loadVerifiedToolsConfigSnapshot(dir).config?.tools.allowedTools.find(({ name }) => name === "bash")?.nativeSandbox).toMatchObject({ kind: "os-native", writableDirectories: ["."] });
    await sign(dir, "previous");
    expect(bytes(dir, TOOLS)).toBe(before);
  }, 240_000);

  it("where one person alone may approve everything, sending stays as it is", async () => {
    const dir = earlier(), rules = defaultApprovalPolicy(), one = { ...rules.approvalPolicy.actionClasses.WRITE_LOW! };
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    switchOn(dir, ["test.send"]);
    initApprovalPolicy(dir, { approvalPolicy: { ...rules.approvalPolicy, actionClasses: { ...rules.approvalPolicy.actionClasses, WRITE_HIGH: one } } });
    const { data } = await press(dir, { set: "working" });
    expect(data!.kinds.map((row) => row.actionClass)).toEqual(["WRITE_LOW"]);
    expect(data!.words).toContain("Sending, deleting or running a command stays as it is, because the approval rules here do not ask two different people for it.");
    await sign(dir, "working");
    expect(await tries(dir, "one person")).toEqual({ saved: true, sent: false });
  }, 240_000);

  it("names an agent that did it on its own because of its score, and now asks", async () => {
    const dir = earlier(), policy = defaultActionPolicy();
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    initActionPolicy(dir, { ...policy, actions: policy.actions.map((rule) => ({ ...rule, requireAssurancePacks: {} })),
      riskTierDefaults: { ...policy.riskTierDefaults, medium: { requireSandboxForExecute: false } } });
    installObservedRun(dir, "letter-writer");
    const { data } = await press(dir, { set: "working" });
    expect(data!.words).toContain("letter-writer does this on its own today, because of its score: saving or changing a file. From now on it asks first."
      + " Through ToolHub AMC then only simulates it, and for programs with AMC's hooks it refuses it.");
    await sign(dir, "working");
    const { data: back } = await press(dir, { set: "previous" });
    expect(back!.words).toContain("letter-writer then does this on its own again, because of its score: saving or changing a file.");
  }, 240_000);
});

describe("AMC signs only what the owner saw", () => {
  it("is about the workspace, whatever the stricter rules of one agent say", async () => {
    const dir = earlier(), before = await press(dir, { set: "working" });
    await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null,
      wish: { agentId: "default", actions: { WRITE_LOW: "NEVER", READ_ONLY: "ASK_FIRST" }, dailyLimits: {}, folder: null } });
    expect(before).toMatchObject({ status: 200, data: { signed: false } });
    expect(await press(dir, { set: "working" })).toEqual(before);
  });

  it("a changed file, a wrong digest and a second owner in the same moment", async () => {
    const dir = earlier(), seen = (await press(dir, { set: "working" })).data!.digest;
    expect(refused(await press(dir, { set: "working", approve: "a".repeat(64) }))).toEqual(CHANGED);
    expect((await press(dir, { set: "working", approve: "yes" })).status).toBe(400);
    expect((await press(dir, { set: "working", also: "this" })).status).toBe(400);
    expect((await press(dir, { set: "everything" })).status).toBe(400);
    const policy = defaultActionPolicy();
    initActionPolicy(dir, { ...policy, actions: policy.actions.map((rule) => rule.actionClass === "WRITE_HIGH" ? { ...rule, allowExecute: false } : rule) });
    const signed = [bytes(dir, TOOLS), bytes(dir, POLICY)];
    expect(refused(await press(dir, { set: "working", approve: seen })), "somebody signed other rules in between").toEqual(CHANGED);
    expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual(signed);
    const again = (await press(dir, { set: "working" })).data!.digest;
    const both = await Promise.all([press(dir, { set: "working", approve: again }), press(dir, { set: "working", approve: again })]);
    expect(both.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(refused(both.find((answer) => answer.status === 409)!)).toEqual(CHANGED);
    expect(yesRuns(dir)).toEqual(["READ_ONLY", "WRITE_LOW"]);
  }, 240_000);

  it("rules, a record or a saved copy that does not verify", async () => {
    const dir = earlier(), policy = bytes(dir, POLICY);
    writeFileSync(join(dir, ".amc", POLICY), policy.replace("requireExecTicket: true", "requireExecTicket: false"));
    expect(refused(await press(dir, { set: "working" }))).toEqual(NOT_TRUSTED);
    writeFileSync(join(dir, ".amc", POLICY), policy);
    writeFileSync(join(dir, ".amc", TOOLS), `${bytes(dir, TOOLS)}\n# changed\n`);
    expect(refused(await press(dir, { set: "working" }))).toEqual(NOT_TRUSTED);
    toolsStore.initToolsConfig(dir, defaultToolsConfig());
    await sign(dir, "working");

    const copy = join(dir, ".amc", "rule-copies", `${sha256Hex(policy)}.yaml`), kept = readFileSync(copy, "utf8");
    expect(kept).toBe(policy);
    writeFileSync(copy, kept.replace("allowExecute: false", "allowExecute: true"));
    const now = bytes(dir, POLICY), changedCopy = [409, "RULES_NOT_TRUSTED", "AMC could not check its copy of the earlier rules, so it changed nothing."];
    expect(refused(await press(dir, { set: "previous" }))).toEqual(changedCopy);
    rmSync(copy);
    expect(refused(await press(dir, { set: "previous" }))).toEqual(changedCopy);
    writeFileSync(copy, kept);
    const ledger = openLedger(dir);
    try { ledger.db.prepare("UPDATE evidence_events SET payload_inline = replace(payload_inline, '\"firewallMade\":true', '\"firewallMade\":false') WHERE payload_inline LIKE '%RULES_SWITCH_STARTED%'").run(); } finally { ledger.close(); }
    expect(refused(await press(dir, { set: "previous" })), "a record somebody changed").toEqual(NOT_TRUSTED);
    expect(bytes(dir, POLICY)).toBe(now);
  }, 240_000);

  it("without a key that can sign, nothing changes", async () => {
    const dir = earlier(), before = [bytes(dir, TOOLS), bytes(dir, POLICY)], approve = (await press(dir, { set: "working" })).data!.digest;
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(refused(await press(dir, { set: "working", approve }))).toEqual([409, "RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing."]);
    vi.stubEnv("AMC_NO_SIGN", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    lockVault(dir);
    expect(refused(await press(dir, { set: "working", approve }))).toEqual([423, "VAULT_LOCKED", "The vault is locked. Unlock it, then try again."]);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "working-rules");
    expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual(before);
    expect(refused(await press(dir, { set: "previous" })), "no row says that a switch began").toEqual(NO_EARLIER);
    expect((await press(dir, { set: "working", approve })).status).toBe(201);
  }, 240_000);

  it("rules that somebody changed after the switch stay", async () => {
    const dir = earlier();
    expect(refused(await press(dir, { set: "previous" }))).toEqual(NO_EARLIER);
    await sign(dir, "working");
    switchOn(dir, ["test.send"]);
    const later = [bytes(dir, TOOLS), bytes(dir, POLICY)];
    expect(refused(await press(dir, { set: "previous" }))).toEqual(LATER_CHANGE);
    expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual(later);
  }, 240_000);

  it("a switch that stops half-way can be taken back, or finished, and still remembers the first rules", async () => {
    const stop = () => {
      const real = policyStore.prepareActionPolicyPair;
      vi.spyOn(policyStore, "prepareActionPolicyPair").mockImplementationOnce(async (...args) => ({ ...await real(...args), publishWithLockHeld() { throw new Error("disk full"); } }));
    };
    const half = async (dir: string, set: "working" | "previous"): Promise<void> => {
      const seen = (await press(dir, { set })).data!.digest;
      stop();
      expect(refused(await press(dir, { set, approve: seen }))).toEqual(STOPPED);
    };
    const old = earlier(), before = [bytes(old, TOOLS), bytes(old, POLICY)];
    writeRuntimeFirewallPolicy({ workspace: old, mode: "warn" });
    await half(old, "working");
    expect([bytes(old, TOOLS), bytes(old, POLICY)], "the safer list is in place, the yes does not work yet").toEqual([YAML.stringify(startingToolsConfig()), before[1]]);
    await sign(old, "previous");
    expect([bytes(old, TOOLS), bytes(old, POLICY)]).toEqual(before);

    await half(old, "working");
    await sign(old, "working");
    expect(yesRuns(old)).toEqual(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"]);
    await sign(old, "previous");
    expect([bytes(old, TOOLS), bytes(old, POLICY)], "the first rules, not those of the half switch").toEqual(before);
  }, 240_000);

  it.each(["previous", "working"] as const)("a switch that stops between a file and its signature refuses every call, until the owner signs %s", async (then) => {
    const dir = earlier(), before = [bytes(dir, TOOLS), bytes(dir, POLICY)], seen = (await press(dir, { set: "working" })).data!.digest;
    const real = toolsStore.prepareToolsConfigPair;
    vi.spyOn(toolsStore, "prepareToolsConfigPair").mockImplementationOnce(async (...args) => ({ ...await real(...args), publish() {
      writeFileSync(join(dir, ".amc", TOOLS), args[1]!);
      throw new Error("the computer went off");
    } }));
    expect(refused(await press(dir, { set: "working", approve: seen }))).toEqual(STOPPED);
    expect(governorOutcomes(dir).outcomes[0]!.sentence).toBe("It does not run, because AMC could not check the rules. An owner has to look at them.");
    await sign(dir, then);
    if (then === "previous") expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual(before);
    expect(toolsStore.loadVerifiedToolsConfigSnapshot(dir).signatureValid).toBe(true);
    expect(yesRuns(dir)).toEqual(then === "previous" ? [] : ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"]);
  }, 240_000);

  it("a question asked under the old rules ends, and a chat that is open works on under the new ones", async () => {
    const dir = earlier();
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    switchOn(dir, ["test.send"]);
    const before = await press(dir, { set: "working" });
    expect(before.data!.openRequestsThatEnd).toBe(0);
    let ends = 0;
    const asked = await agentCall({ workspace: dir, tool: "test.send", args: { text: "old question" }, answerWith: async () => {
      const { data } = await press(dir, { set: "working" });
      ends = data!.openRequestsThatEnd;
      expect(data!.words.at(-1)).toBe("One open question ends, because it was asked under the old rules. The agent has to ask again.");
      expect(refused(await press(dir, { set: "working", approve: before.data!.digest }))).toEqual(CHANGED);
      expect((await press(dir, { set: "working", approve: data!.digest })).status).toBe(201);
    }, voters: [OWNER_ONE, OWNER_TWO] });
    expect([ends, asked.outcome, sentMessages(dir)]).toEqual([1, "DENIED", []]);
    await sign(dir, "previous");
    const open = await agentCall({ workspace: dir, tool: "fs.write", args: { path: "workspace/output/open.txt", content: "open" }, voters: [OWNER_ONE],
      onceOpen: async () => { await sign(dir, "working"); } });
    expect([open.outcome, readFileSync(join(dir, "workspace/output/open.txt"), "utf8")]).toEqual(["OK", "open"]);
  }, 240_000);
});

describe("only a signed-in owner of this workspace", () => {
  it("no other role, no admin token, no other page, and nobody without the proof of the page", async () => {
    const dir = earlier(), admin = "working-rules-admin", password = "working-rules-password";
    const ana = initUsersConfig({ workspace: dir, username: "ana", password }).owner;
    const others = (["AUDITOR", "APPROVER", "OPERATOR", "VIEWER"] as const).map((role) => addUser({ workspace: dir, username: role.toLowerCase(), password, roles: [role] }));
    const api = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token: admin });
    const before = [bytes(dir, TOOLS), bytes(dir, POLICY)];
    const send = async (headers: Record<string, string>, body: Record<string, unknown>) => {
      const response = await fetch(api.url + ROUTE, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      const text = await response.text();
      return { status: response.status, ...(text.startsWith("{") ? JSON.parse(text) as object : {}) } as Answer;
    };
    const as = (user: typeof ana, extra: Record<string, string> = {}): Record<string, string> => {
      const session = createSession({ workspace: dir, user });
      return { origin: api.url, cookie: `amc_session=${session.token}`, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload), ...extra };
    };
    try {
      const seen = await send(as(ana), { set: "working" });
      expect(seen.status).toBe(200);
      const approve = { set: "working", approve: seen.data!.digest };
      for (const user of others) expect((await send(as(user), approve)).status, user.username).toBe(403);
      expect((await send({ "x-amc-admin-token": admin }, approve)).status, "the admin token names no person").toBe(403);
      expect((await send({}, approve)).status).toBe(401);
      expect((await send(as(ana, { origin: "https://other.invalid" }), approve)).status).toBe(403);
      expect((await send(as(ana, { [NATIVE_CSRF_HEADER]: "0".repeat(64) }), approve)).status).toBe(403);
      expect([bytes(dir, TOOLS), bytes(dir, POLICY)]).toEqual(before);
      expect((await send(as(ana), approve)).status).toBe(201);
      expect(toolsStore.loadVerifiedToolsConfigSnapshot(dir).signatureValid).toBe(true);
    } finally { await api.close(); }
  }, 240_000);
});
