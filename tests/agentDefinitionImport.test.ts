/** The helpers of Claude Code in made-up folders: what comes along, what stays, and that nothing gets more than AMC gives. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claudeHelpers, type ClaudeHelper } from "../src/agent/agentDefinitionImport.js";
import { readWorkspaceAgentDefinitions } from "../src/agent/agentDefinitions.js";
import { handleHelperKindsRoute } from "../src/api/helperKindsRouter.js";
import type { ApiRouteContext } from "../src/api/index.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { openLedger } from "../src/ledger/ledger.js";
import type { LocalOwner } from "../src/studio/localOwner.js";
import { isOwnerPath } from "../src/studio/nativeAdmission.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { callRoute } from "./helpers/routeCall.js";

let base = "", workspace = "", claude = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-claude-helpers-")));
  [workspace, claude] = [join(base, "ws"), join(base, "home", ".claude")];
  for (const folder of [join(workspace, ".claude", "agents"), join(claude, "agents")]) mkdirSync(folder, { recursive: true });
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_CLAUDE_HOME: claude, AMC_VAULT_PASSPHRASE: "claude-helpers-fixture", AMC_TRUST_WORKSPACE: "1" })) vi.stubEnv(name, value);
});
afterEach(() => { rmSync(base, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const put = (file: string, top: string, body = "Do the work.", home = false): string => {
  const text = `---\n${top}\n---\n\n${body}\n`;
  writeFileSync(join(home ? claude : join(workspace, ".claude"), "agents", file), text);
  return text;
};
const look = (): ClaudeHelper[] => claudeHelpers(workspace, { claude });
const why = (one: ClaudeHelper): Record<string, string> => Object.fromEntries(one.leftOut.map(({ what, why: reason }) => [what, reason]));

test("a normal file keeps its name, its words, its tools, its steps and its skills", () => {
  const text = put("reviewer.md", "name: reviewer\ndescription: Checks a text.\ntools: Read, Grep, Edit, Bash\nmaxTurns: 40\nskills: [house-style]\ncolor: blue\nmodel: inherit", "Read it.\nName each mistake.");
  expect(look()).toEqual([{ from: ".claude/agents/reviewer.md", sha256: sha256Hex(Buffer.from(text)), problem: null, leftOut: [],
    kind: { name: "reviewer", description: "Checks a text.", body: "Read it.\nName each mistake.", tools: ["fs.read", "grep", "fs.edit", "bash"], maxSteps: 40, minutes: null, permissionMode: null, skills: ["house-style"] } }]);
});

test("what AMC does not have is left out, each with a sentence", () => {
  put("all.md", "name: All In One\ndescription: Does everything.\ntools:\n  - Read\n  - Bash(git log, git diff:*)\n  - mcp__github__issue\n  - Task\n  - Telepathy\nmodel: opus\nhooks:\n  Stop: []\nmemory: user\nmaxTurns: 900\nskills: good-one, bad/one\nnewLine: x");
  const [one] = look();
  expect(one!.kind).toMatchObject({ name: "all-in-one", tools: ["fs.read"], maxSteps: 256, skills: ["good-one"] });
  expect(why(one!)).toEqual({
    "Bash(git log, git diff:*)": "Here it had a limit that AMC cannot keep, so AMC leaves the whole tool out.", mcp__github__issue: "A helper gets no tool programs of its own in AMC.",
    Task: "A helper in AMC sends out no helpers.", Telepathy: "AMC has no tool of this name.", "Its own AI": "A helper works with the AI of the chat.",
    hooks: "Hooks start programs on their own. AMC copies none of them.", memory: "A helper in AMC begins without a memory.", "Most steps": "256 are the most in AMC.",
    "bad/one": "AMC has no skills with a name like this.", newLine: "AMC does not know this line." });
});

test.each(["bypassPermissions", "dontAsk", "auto"])("work without asking (%s) never arrives", mode => {
  put("free.md", `name: free\ndescription: Asks nobody.\npermissionMode: ${mode}`);
  const [one] = look();
  expect(one!.kind!.permissionMode).toBeNull();
  expect(why(one!)).toEqual({ "When it asks you": "This helper wanted to work without asking. AMC leaves that out." });
});

test("a tool that was taken away stays away", () => {
  put("a.md", "name: a\ndescription: Only looks.\ndisallowedTools: Write, Edit, Bash(rm:*)");
  put("b.md", "name: b\ndescription: Only looks.\ntools: Read, Bash\ndisallowedTools: Bash");
  // The sentence with the colon is no YAML, so AMC cannot be sure what the list below says.
  put("c.md", "name: c\ndescription: Use it so: always\ndisallowedTools:\n  - Bash");
  const [a, b, c] = look();
  expect(a!.kind!.tools).toEqual(["fs.read", "ls", "glob", "grep", "web_fetch", "web_search", "todo", "skill.load"]);
  expect(b!.kind!.tools).toEqual(["fs.read"]);
  expect(c).toMatchObject({ kind: null, problem: "AMC could not read the lines at its top." });
});

test("a broken file stops only itself, and a link is not followed", () => {
  writeFileSync(join(base, "outside.md"), "---\nname: outside\ndescription: Not yours.\n---\nsecret words\n");
  symlinkSync(join(base, "outside.md"), join(workspace, ".claude", "agents", "link.md"));
  writeFileSync(join(workspace, ".claude", "agents", "broken.md"), "No lines at the top.");
  put("empty.md", "name: empty\ndescription: Has no words.", "");
  put("far.md", "name: far\ndescription: Works elsewhere.\ntools: mcp__a__b");
  put("key.md", "name: key\ndescription: Holds a key.", `Use sk-ant-api03-${"a1B2".repeat(24)}.`);
  put("long.md", `name: long\ndescription: "${"word ".repeat(200)}"`);
  put("sentence.md", "name: sentence\ndescription: Use it when somebody says: check this");
  rmSync(join(claude, "agents"), { recursive: true });
  symlinkSync(base, join(claude, "agents"));
  const found: Record<string, ClaudeHelper> = Object.fromEntries(look().map(one => [one.from.split("/").at(-1), one]));
  expect(Object.fromEntries(Object.entries(found).map(([name, one]) => [name, one.problem]))).toEqual({
    "link.md": "AMC could not read it. It may be a link, or longer than 64 KB.", "broken.md": "AMC could not read the lines at its top.", "empty.md": "Write what this helper does.",
    "far.md": "It works only with tools that AMC does not give to a helper.", "key.md": expect.stringMatching(/^It holds what looks like a key \(line \d\), so AMC leaves it there\.$/),
    agents: "AMC could not open this folder. It may be a link, and AMC follows none.", "long.md": null, "sentence.md": null });
  expect(JSON.stringify(found)).not.toMatch(/secret words|sk-ant/);
  expect(found["long.md"]!.kind!.description.length).toBeLessThanOrEqual(512);
  expect(found["sentence.md"]!.kind!.description).toBe("Use it when somebody says: check this");
});

test("the owner looks first, a name that is taken gets a number, and the audit log holds both fingerprints", async () => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  put("critic.md", "name: critic\ndescription: Looks for weak points.");
  const mine = put("critic.md", "name: critic\ndescription: Looks at my letters.", "Read my letters.", true);
  const owner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async () => undefined };
  const send = async (method: string, path = "", body?: unknown, who: LocalOwner | null = owner) => {
    const context = { ...(who ? { workspace } : {}), nativeTasks: { ...(who ? { owner: who } : {}), executionAllowed: () => true } as NativeTaskApiContext, revalidateAuthority: () => true } as ApiRouteContext;
    return callRoute((pathname, verb, req, res) => handleHelperKindsRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/helper-kinds${path}`, body);
  };
  expect(isOwnerPath("/api/v1/helper-kinds/claude-code")).toBe(true);
  expect((await send("GET", "/claude-code", undefined, null)).status).toBeGreaterThanOrEqual(400);
  const { found } = (await send("GET", "/claude-code")).json!.data as { found: ClaudeHelper[] };
  expect(found.map(({ from, kind }) => [from, kind!.name])).toEqual([[".claude/agents/critic.md", "critic"], ["~/.claude/agents/critic.md", "critic-2"]]);
  expect(readWorkspaceAgentDefinitions(workspace).definitions.size).toBe(0);
  const { kind, sha256 } = found[1]!;
  expect(sha256).toBe(sha256Hex(Buffer.from(mine)));
  expect((await send("POST", "", { seen: null, from: "0".repeat(64), kind })).status).toBe(409);
  const saved = await send("POST", "", { seen: null, from: sha256, kind });
  expect(saved.status).toBe(200);
  expect(readWorkspaceAgentDefinitions(workspace).definitions.get("critic-2")).toMatchObject({ description: "Looks at my letters." });
  expect(readFileSync(join(claude, "agents", "critic.md"), "utf8")).toBe(mine);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>).filter(row => row.auditType === "HELPER_KIND_SAVED");
    expect(rows).toMatchObject([{ helper: "critic-2", copiedFrom: sha256, sha256: (saved.json!.data as { sha256: string }).sha256 }]);
  } finally { ledger.close(); }
}, 60_000);
