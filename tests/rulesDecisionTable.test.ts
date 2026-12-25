import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";
import { agentRulesPath } from "../src/governor/agentRules.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { switchRules } from "../src/governor/workingRules.js";
import { governorOutcomes } from "../src/governor/yesOutcomes.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import type { ActionClass } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { agentCall, ONLY_READS, OWNER_ONE, OWNER_TWO, SENDING_TOOLS, sentMessages, STARTED_IT, switchOn, type SendingTool, type Voter } from "./helpers/agentCall.js";

/**
 * What really happens to one call of AMC's own agent: every kind of action, in every kind of workspace, under every set of
 * answers. Each cell makes a real call with the real guards and looks at the file or the message, not at a status.
 */
const dirs: string[] = [];
afterAll(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** Who answers. */
const ANSWERS = {
  "nobody": [],
  "somebody without the right": [ONLY_READS],
  "the person who started the agent": [STARTED_IT],
  "one other person": [OWNER_ONE],
  "the person who started the agent and one other": [STARTED_IT, OWNER_ONE],
  "two other people": [OWNER_ONE, OWNER_TWO],
} as const satisfies Readonly<Record<string, readonly Voter[]>>;
type Answers = keyof typeof ANSWERS;
const ANY = Object.keys(ANSWERS) as Answers[];
const ONE_YES: readonly Answers[] = ["the person who started the agent", "one other person", "the person who started the agent and one other", "two other people"];
const TWO_OTHERS: readonly Answers[] = ["two other people"];

const init = (dir: string, flag: string): void => {
  const run = spawnSync(process.execPath, [resolve("dist/cli.js"), "init", flag], { cwd: dir, encoding: "utf8",
    env: { ...process.env, AMC_VAULT_REMEMBER: "0", AMC_BOOTSTRAP_OWNER_USERNAME: "table-owner", AMC_BOOTSTRAP_OWNER_PASSWORD: "table-owner-password" } });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
};
const madeEarlier = (dir: string): void => { initWorkspace({ workspacePath: dir }); writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" }); };
/** The owner looks at what changes, and signs that. */
const switchedOn = async (dir: string): Promise<void> => {
  const owner = { workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, set: "working" } as const;
  expect(await switchRules({ ...owner, approve: (await switchRules(owner)).digest })).toMatchObject({ signed: true });
};
/** An owner made the rules stricter for this one agent. */
const everyKind = (rule: "ASK_FIRST" | "NEVER") => Object.fromEntries(ACTION_CLASSES.map((kind) => [kind, rule])) as Record<ActionClass, typeof rule>;
const ownRules = async (dir: string, rule: "ASK_FIRST" | "NEVER"): Promise<void> => {
  await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null, wish: { agentId: "default", actions: everyKind(rule), dailyLimits: {}, folder: null } });
};
/** How the workspace is made, and with which answers a call of each kind really happens there. A kind that is not named never happens. */
const WORKSPACES: Readonly<Record<string, { readonly make: (dir: string) => void | Promise<void>; readonly happens: Partial<Record<ActionClass, readonly Answers[]>> }>> = {
  "a new workspace": { make: (dir) => { initWorkspace({ workspacePath: dir, startingRules: true }); }, happens: { READ_ONLY: ANY, WRITE_LOW: ONE_YES, WRITE_HIGH: TWO_OTHERS } },
  "amc init --coding": { make: (dir) => init(dir, "--coding"), happens: { READ_ONLY: ANY, WRITE_LOW: ONE_YES, WRITE_HIGH: ONE_YES } },
  "amc init --regulated": { make: (dir) => init(dir, "--regulated"), happens: { READ_ONLY: ANY } },
  "a workspace of an earlier version": { make: madeEarlier, happens: { READ_ONLY: ANY } },
  "a workspace of an earlier version after an owner switched the working rules on": { make: async (dir) => { madeEarlier(dir); await switchedOn(dir); },
    happens: { READ_ONLY: ANY, WRITE_LOW: ONE_YES, WRITE_HIGH: TWO_OTHERS } },
  "a regulated workspace after an owner switched the working rules on": { make: async (dir) => { init(dir, "--regulated"); await switchedOn(dir); },
    happens: { READ_ONLY: ANY, WRITE_LOW: ONE_YES, WRITE_HIGH: TWO_OTHERS } },
  "an agent that asks first for everything, in a new workspace": { make: async (dir) => { initWorkspace({ workspacePath: dir, startingRules: true }); await ownRules(dir, "ASK_FIRST"); },
    happens: { READ_ONLY: ONE_YES, WRITE_LOW: ONE_YES, WRITE_HIGH: TWO_OTHERS } },
  "an agent that asks first for everything, after amc init --coding": { make: async (dir) => { init(dir, "--coding"); await ownRules(dir, "ASK_FIRST"); },
    happens: { READ_ONLY: ONE_YES, WRITE_LOW: ONE_YES, WRITE_HIGH: ONE_YES } },
  // A stricter rule never lets a kind run that the workspace only simulates.
  "an agent that asks first for everything, in a workspace of an earlier version": { make: async (dir) => { madeEarlier(dir); await ownRules(dir, "ASK_FIRST"); }, happens: { READ_ONLY: ONE_YES } },
  "an agent that never does anything, in a new workspace": { make: async (dir) => { initWorkspace({ workspacePath: dir, startingRules: true }); await ownRules(dir, "NEVER"); }, happens: {} },
  "an agent whose own rules were changed after signing, in a new workspace": { make: async (dir) => {
    initWorkspace({ workspacePath: dir, startingRules: true });
    await ownRules(dir, "ASK_FIRST");
    writeFileSync(agentRulesPath(dir, "default"), readFileSync(agentRulesPath(dir, "default"), "utf8").replaceAll(/^ {2}[A-Z_]+: ASK_FIRST\n/gm, ""));
  }, happens: {} },
};

let texts = 0;
/** One call; answers whether it really happened. */
async function happened(workspace: string, actionClass: ActionClass, answers: Answers): Promise<boolean> {
  const text = `call ${++texts}`, path = "workspace/output/note.txt", file = join(workspace, path);
  const call = (tool: string, args: Record<string, unknown>) => agentCall({ workspace, tool, args, voters: ANSWERS[answers] });
  if (actionClass === "READ_ONLY") {
    writeFileSync(file, text);
    return (await call("fs.read", { path })).content.includes(text);
  }
  if (actionClass === "WRITE_LOW") {
    await call("fs.write", { path: `workspace/output/${texts}.txt`, content: text });
    try { return readFileSync(join(workspace, `workspace/output/${texts}.txt`), "utf8") === text; } catch { return false; }
  }
  await call(Object.entries(SENDING_TOOLS).find(([, kind]) => kind === actionClass)![0], { text });
  return sentMessages(workspace).includes(text);
}

describe.each(Object.entries(WORKSPACES))("%s", (_name, { make, happens }) => {
  let dir = "";
  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-rules-table-")));
    dirs.push(dir);
    await make(dir);
    mkdirSync(join(dir, "workspace", "output"), { recursive: true });
    switchOn(dir, Object.keys(SENDING_TOOLS) as SendingTool[]);
  }, 120_000);

  it.each(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] as const)("%s", async (actionClass) => {
    // The last six never happen: no yes at all and the strongest yes are the two ends that show it.
    const tried = actionClass in happens || actionClass.startsWith("WRITE_") ? ANY : (["nobody", "two other people"] as const);
    const really: Answers[] = [];
    for (const answers of tried) if (await happened(dir, actionClass, answers)) really.push(answers);
    expect(really).toEqual(happens[actionClass] ?? []);
    // The answer AMC gives beforehand says the same.
    expect(governorOutcomes(dir, "default").outcomes.find((row) => row.actionClass === actionClass)?.afterYes === "runs").toBe(really.includes("two other people"));
  }, 180_000);
});
