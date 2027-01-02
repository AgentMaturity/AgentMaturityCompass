import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSkillCatalog, resolveSkillCommand } from "../src/skills/skillCatalog.js";
import { parseSkillFrontmatter } from "../src/skills/skillFrontmatter.js";
import { renderSkillBody, tokenizeSkillArguments } from "../src/skills/skillArguments.js";
import { applySkillToolRestriction, prepareSkillTurn } from "../src/skills/skillTurn.js";
import { renderSkillContext } from "../src/skills/skillPrompt.js";
import { ToolRegistry, defineTool } from "../src/tools/toolRegistry.js";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
vi.mock("../src/skills/ready/texts.js", () => ({ READY_TASKS: [] })); // the tasks that come with AMC: tests/readyTasks.test.ts

/** SH-EXT-05: command files, YAML frontmatter fields, $ARGUMENTS and disallowed-tools. */
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function workspace(trust = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-commands-")));
  directories.push(root);
  mkdirSync(join(root, ".amc", "skills"), { recursive: true });
  mkdirSync(join(root, ".amc", "commands", "ops"), { recursive: true });
  if (trust) trustFolderForTest(root); // HP-19: skills load only from a folder this machine trusts (amc init folders already do)
  return root;
}
const file = (front: string, body: string) => `---\n${front}\n---\n${body}\n`;
const skillDir = (root: string, name: string, front: string, body: string, siblings: Record<string, string> = {}) => {
  mkdirSync(join(root, ".amc", "skills", name), { recursive: true });
  writeFileSync(join(root, ".amc", "skills", name, "SKILL.md"), file(front, body));
  for (const [sibling, text] of Object.entries(siblings)) writeFileSync(join(root, ".amc", "skills", name, sibling), text);
};

describe("frontmatter", () => {
  it("reads YAML block lists, booleans and the Claude field names", () => {
    const parsed = parseSkillFrontmatter(["name: deploy", "description: ship it", "argument-hint: '[env] [tag]'", "arguments:", "  - env", "  - tag",
      "disallowed-tools:", "  - bash", "  - fs.write", "allowed-tools: fs.read, grep", "model: claude-x", "user-invocable: false", "disable-model-invocation: true"].join("\n"));
    expect(parsed).toEqual({ fields: { name: "deploy", description: "ship it", argumentHint: "[env] [tag]", argumentNames: ["env", "tag"], disallowedTools: ["bash", "fs.write"],
      allowedTools: ["fs.read", "grep"], model: "claude-x", userInvocable: false, disableModelInvocation: true } });
  });
  it("reports a list that cannot be read instead of restricting nothing", () => {
    expect(parseSkillFrontmatter("name: a\ndescription: b\ndisallowed-tools: { bash: true }")).toEqual({ reason: "disallowed-tools must be a list or a string" });
    expect(parseSkillFrontmatter("name: a\ndescription: b\ndisallowed-tools:\n  - 'has space'")).toEqual({ reason: "disallowed-tools contains an item that is not a tool name" });
    for (const written of ["Disallowed-Tools: bash", "dis\u200ballowed-tools: bash", "'DISALLOWED-TOOLS': [bash]", "\u200b\"disallowed-tools\": bash.run", "description: a: b\n\"disallowed-tools: bash.run",
      "disallowed_tools: bash", "disallowedTools: bash", "Disallowed Tools: bash", "\uff44isallowed-tools: bash"])
      expect(parseSkillFrontmatter(`name: a\n${written}`), written).toEqual({ reason: "it has a setting that looks like disallowed-tools but is written in another way" });
    expect(parseSkillFrontmatter("name: a\ndis\u0430llowed-tools: bash"), "a Cyrillic letter that looks like an a").toEqual({ reason: "a field name mixes two alphabets" });
    expect(parseSkillFrontmatter("name: a\n\u0432\u0435\u0440\u0441\u0438\u044f: 2\npath: x\nTools: bash")).toEqual({ fields: { name: "a" } });
    expect(parseSkillFrontmatter("name: a\nOwner: front desk\n'disallowed-tools': bash")).toEqual({ fields: { name: "a", disallowedTools: ["bash"] } });
    expect(parseSkillFrontmatter("name: a\ndescription: Deploy: ships it\n\"disallowed-tools\": bash"), "a quoted name in a block YAML cannot read")
      .toEqual({ fields: { name: "a", description: "Deploy: ships it", disallowedTools: ["bash"] } });
    expect(parseSkillFrontmatter("name: a\nname: b")).toMatchObject({ reason: expect.stringContaining("not valid YAML") });
    expect(parseSkillFrontmatter("- a\n- b")).toEqual({ reason: "frontmatter must be a YAML mapping" });
  });
  it("reads the tools that a skill of Claude Code closes by the names of AMC, and closes the whole tool for a pattern", () => {
    const closed = (written: string) => parseSkillFrontmatter(`name: a\ndisallowed-tools: ${written}`);
    expect(closed("Write, Edit")).toEqual({ fields: { name: "a", disallowedTools: ["fs.write", "apply_patch", "fs.edit"] } });
    expect(closed("Bash(git push:*, rm *) fs.read")).toEqual({ fields: { name: "a", disallowedTools: ["bash", "fs.read"], closesWholeTools: true } });
    expect(closed("[NotebookEdit]"), "AMC has no such tool, so there is nothing to close").toEqual({ fields: { name: "a", disallowedTools: [] } });
    for (const broken of ["Bash(rm (x)", "(rm)", "Bash(rm *)x"]) expect(closed(broken), broken).toEqual({ reason: "disallowed-tools contains an item that is not a tool name" });
  });
  it("reads allowed-tools in every form other programs write, brackets included, and only reports it", () => {
    const tools = (written: string) => (parseSkillFrontmatter(`name: a\ndescription: b\nallowed-tools${written}`) as { fields: { allowedTools?: readonly string[] } }).fields?.allowedTools;
    expect(tools(": Bash(git:*) Bash(jq:*) Read"), "the open standard's own example").toEqual(["Bash(git:*)", "Bash(jq:*)", "Read"]);
    expect(tools(": Bash(git diff:*), Bash(echo a, b:*), Read")).toEqual(["Bash(git diff:*)", "Bash(echo a, b:*)", "Read"]);
    expect(tools(": [Bash(git add:*), 'Bash(npm run test:*)', mcp__github__get_issue]")).toEqual(["Bash(git add:*)", "Bash(npm run test:*)", "mcp__github__get_issue"]);
    expect(tools(":\n  - Bash(git diff:*)\n  - Read")).toEqual(["Bash(git diff:*)", "Read"]);
    expect(tools(":\n  - Bash(git log: --oneline)\n  - Bash(node -e \"f(x)\")"), "text YAML would read as a mapping").toEqual(["Bash(git log: --oneline)", "Bash(node -e \"f(x)\")"]);
    expect(parseSkillFrontmatter("name: a\nallowed-tools:\n  bash: true")).toEqual({ reason: "allowed-tools must be a list or a string" });
  });
  it("still reads the line-parser descriptions skills were written with when YAML cannot (skeptic: regression)", () => {
    expect(parseSkillFrontmatter("name: deploy\ndescription: Deploy: ships the app to prod")).toEqual({ fields: { name: "deploy", description: "Deploy: ships the app to prod" } });
    expect(parseSkillFrontmatter("name: x\ndescription: *important* tool")).toEqual({ fields: { name: "x", description: "*important* tool" } });
    expect(parseSkillFrontmatter("name: x\ndescription: #1 helper\ndisallowed-tools: [bash]")).toEqual({ fields: { name: "x", description: "#1 helper", disallowedTools: ["bash"] } });
    expect(parseSkillFrontmatter("name: x\ndescription: `code` and @mentions\narguments:\n  - a")).toEqual({ fields: { name: "x", description: "`code` and @mentions", argumentNames: ["a"] } });
    // The fallback does not reopen what both readers refuse: a repeated key, a block list under a broken line.
    expect(parseSkillFrontmatter("name: a\ndescription: *x\nname: b")).toMatchObject({ reason: expect.stringContaining("not valid YAML") });
  });
});

describe("command files", () => {
  it("discovers <name>.md and <ns>/<name>.md beside the skills root, with a default description", () => {
    const root = workspace();
    writeFileSync(join(root, ".amc", "commands", "review.md"), file("description: review a file\nargument-hint: '[path]'", "Review $0 carefully."));
    writeFileSync(join(root, ".amc", "commands", "ops", "deploy.md"), file("", "Deploy to $ARGUMENTS.\nSecond line."));
    writeFileSync(join(root, ".amc", "commands", "ops", "notes.txt"), "not a command");
    skillDir(root, "lint", "name: lint\ndescription: run the linter", "Lint.");
    const catalog = buildSkillCatalog([join(root, ".amc", "skills")]);
    expect(catalog.problems).toEqual([]);
    expect(catalog.skills.map(skill => [skill.name, skill.kind, skill.description])).toEqual([["lint", "skill", "run the linter"], ["ops:deploy", "command", "Deploy to $ARGUMENTS."], ["review", "command", "review a file"]]);
    expect(catalog.skills.find(skill => skill.name === "review")?.argumentHint).toBe("[path]");
    expect(resolveSkillCommand(catalog, "/ops:deploy staging now")).toMatchObject({ kind: "skill", rest: "staging now" });
    expect(resolveSkillCommand(catalog, "/ops:deplo")).toMatchObject({ kind: "unknown-skill", name: "ops:deplo" });
    expect(resolveSkillCommand(catalog, "/usr/bin/thing")).toEqual({ kind: "message" });
  });
  it("reads a command file with no frontmatter as all text, and never a damaged block as if it said nothing", () => {
    const root = workspace(), command = (name: string, text: string) => writeFileSync(join(root, ".amc", "commands", `${name}.md`), text);
    command("optimize", "\n## Look for slow code\nName the three slowest places in $ARGUMENTS.\n");
    command("unopened", "disallowed-tools: bash\n---\nBody.\n");
    command("unclosed", "---\ndisallowed-tools: bash\nBody.\n");
    command("blank-first", "\n---\ndisallowed-tools: bash\n---\nBody.\n");
    command("byte-mark", "\ufeff---\ndisallowed-tools: bash\n---\nBody.\n");
    command("empty", "\n");
    const catalog = buildSkillCatalog([join(root, ".amc", "skills")]);
    expect(catalog.skills.map(skill => [skill.name, skill.description, skill.body])).toEqual([["optimize", "Look for slow code", "\n## Look for slow code\nName the three slowest places in $ARGUMENTS.\n"]]);
    expect(catalog.problems.map(problem => [problem.name, problem.reason])).toEqual([
      ["blank-first", "no --- frontmatter block at the top of the file"], ["byte-mark", "no --- frontmatter block at the top of the file"],
      ["empty", "it has no description and no text"],
      ["unclosed", "no --- frontmatter block at the top of the file"], ["unopened", "no --- frontmatter block at the top of the file"]]);
  });
  it("refuses a command whose limits AMC would not read, however they are hidden, and still reads what is only text", () => {
    const root = workspace(), command = (name: string, text: string) => writeFileSync(join(root, ".amc", "commands", `${name}.md`), text);
    const damaged = {
      "after-comment": "<!-- used by the front desk -->\n---\ndisallowed-tools: bash.run\n---\nWrite the letter.\n",
      "after-comments": "\n<!-- one -->\n<!--\ntwo\n-->\r\n---\r\ndescription: x\r\n---\r\nWrite the letter.\r\n",
      "capitals": "Disallowed-Tools: bash.run\nWrite the letter.\n",
      "hidden-first": "\u200b---\ndescription: x\n---\nWrite the letter.\n",
      "hidden-inside": "dis\u200ballowed-tools: bash.run\nWrite the letter.\n",
      "in-open-comment": "<!--\n---\ndisable-model-invocation: true\n---\nWrite the letter.\n",
      "quoted": "\"disallowed-tools\": bash.run\nWrite the letter.\n",
      "quoted-once": "'user-invocable' : false\nWrite the letter.\n",
      "under-text": "Write the letter.\n\u2060 paths: letters/**\n"
    };
    const text = {
      "arguments": "Arguments: $ARGUMENTS\nWrite the letter.\n", "described": "description: letters\nWrite the letter.\n", "only-text": "Write the letter.\n",
      "ruled": "Write the letter.\n\n---\n\nThen stop.\n", "with-comment": "<!-- used by the front desk -->\nWrite the letter.\nPaths to look in: letters\n"
    };
    for (const [name, body] of Object.entries({ ...damaged, ...text })) command(name, body);
    const catalog = buildSkillCatalog([join(root, ".amc", "skills")]);
    expect(catalog.problems.map(problem => [problem.name, problem.reason])).toEqual(Object.keys(damaged).map(name => [name, "no --- frontmatter block at the top of the file"]));
    expect(catalog.skills.map(skill => [skill.name, skill.body])).toEqual(Object.entries(text));
  });
  it("refuses a frontmatter name that disagrees with the file, a collision with a skill in the same layer, and a bad name", () => {
    const root = workspace();
    writeFileSync(join(root, ".amc", "commands", "lint.md"), file("description: x", "Lint again."));
    writeFileSync(join(root, ".amc", "commands", "other.md"), file("name: different\ndescription: x", "Body."));
    writeFileSync(join(root, ".amc", "commands", "ops", `${"a".repeat(65)}.md`), file("description: x", "Body."));
    skillDir(root, "lint", "name: lint\ndescription: run the linter", "Lint.");
    const catalog = buildSkillCatalog([join(root, ".amc", "skills")]);
    expect(catalog.skills.map(skill => skill.name)).toEqual([]);
    expect(catalog.problems.map(problem => [problem.name, problem.reason])).toEqual([
      ["lint", "command name collides with a skill in the same layer"],
      [`ops:${"a".repeat(65)}`, "command name must be a slash-command segment, or ns:name, of at most 64 characters each"],
      ["other", "frontmatter name \"different\" does not match its file \"other\""]]);
  });
  it("a later layer's command overrides an earlier layer's skill of the same name", () => {
    const lower = workspace(), upper = workspace();
    skillDir(lower, "deploy", "name: deploy\ndescription: lower", "Lower.");
    writeFileSync(join(upper, ".amc", "commands", "deploy.md"), file("description: upper", "Upper."));
    const catalog = buildSkillCatalog([join(lower, ".amc", "skills"), join(upper, ".amc", "skills")]);
    expect(catalog.skills.map(skill => [skill.name, skill.description])).toEqual([["deploy", "upper"]]);
  });
});

describe("$ARGUMENTS", () => {
  it.each([
    ["a b", ["a", "b"]], ["\"error handling\" src/x.ts", ["error handling", "src/x.ts"]], ["'it''s' x", ["its", "x"]],
    ["say \"a \\\"quoted\\\" word\"", ["say", "a \"quoted\" word"]], ["  ", []], ["a\\ b", ["a b"]]
  ])("tokenizes %j", (rest, words) => { expect(tokenizeSkillArguments(rest)).toEqual(words); });
  it("substitutes in one pass with literal values", () => {
    const rendered = renderSkillBody("All: $ARGUMENTS\nFirst: $0 / $ARGUMENTS[1]\nNamed: $topic\nDir: ${AMC_SKILL_DIR} Ws: ${AMC_WORKSPACE}\nLiteral: \\$HOME $unknown $ARGUMENTSX",
      { rest: "\"$0 twice\" second", argumentNames: ["topic"], skillDirectory: "/ws/.amc/skills/s", workspace: "/ws" });
    expect(rendered.text).toBe("All: \"$0 twice\" second\nFirst: $0 twice / second\nNamed: $0 twice\nDir: /ws/.amc/skills/s Ws: /ws\nLiteral: $HOME $unknown $ARGUMENTSX");
    expect(rendered.substituted).toBe(true);
    expect(renderSkillBody("no placeholders", { rest: "x", workspace: "/ws" })).toMatchObject({ substituted: false, text: "no placeholders" });
    expect(() => renderSkillBody("$ARGUMENTS", { rest: "x".repeat(20_000), workspace: "/ws" })).toThrow(/exceed/);
    expect(() => renderSkillBody("$1", { rest: Array.from({ length: 40 }, (_, i) => `w${i}`).join(" "), workspace: "/ws" })).toThrow(/more than 32/);
  });
  it("tokenizes only when a placeholder needs words, never refuses the prompt itself, and leaves a bare /name's body as written (skeptic: regression)", () => {
    const forty = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
    // No placeholder: apostrophes, 40 words and 17 KB pass through untouched.
    for (const rest of ["don't write anything, just summarise", forty, "y".repeat(17_000)]) {
      expect(renderSkillBody("Read only.", { rest, workspace: "/ws" })).toMatchObject({ substituted: false, text: "Read only.", argumentsText: rest });
    }
    // $ARGUMENTS needs no words: an unbalanced quote is inserted as typed; the byte cap still bounds what is substituted.
    expect(renderSkillBody("Fix: $ARGUMENTS", { rest: "the user's login bug", workspace: "/ws" }).text).toBe("Fix: the user's login bug");
    expect(renderSkillBody("Fix: $ARGUMENTS", { rest: forty, workspace: "/ws" }).text).toBe(`Fix: ${forty}`);
    // $1 needs words: quotes that do not balance fall back to whitespace words instead of refusing.
    expect(renderSkillBody("First: $0, second: $1", { rest: "fix the user's bug", workspace: "/ws" }).text).toBe("First: fix, second: the");
    // A bare /awk keeps the author's $1.
    expect(renderSkillBody("Run awk '{print $1}' then $ARGUMENTS", { rest: "", workspace: "/ws" })).toMatchObject({ substituted: false, text: "Run awk '{print $1}' then $ARGUMENTS" });
    const root = workspace();
    skillDir(root, "readonly", "name: readonly\ndescription: no writes", "Read only.");
    expect(prepareSkillTurn({ workspace: root, prompt: "/readonly don't write anything, just summarise" })).toMatchObject({ ok: true, prompt: "don't write anything, just summarise" });
  });
  it("prepares a turn whose frame names the file, the arguments and the rendered text, and lists supporting files", () => {
    const root = workspace();
    skillDir(root, "review", "name: review\ndescription: review something\narguments: [focus]", "Focus on $focus in $1.\nSee checklist.md.", { "checklist.md": "- a\n- b" });
    const prepared = prepareSkillTurn({ workspace: root, prompt: "/review \"error handling\" src/x.ts" });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.prompt).toBe("\"error handling\" src/x.ts");
    const skill = prepared.loaded!;
    expect(skill.siblings).toEqual([{ name: "checklist.md", bytes: 7 }]);
    const text = renderSkillContext(skill, { text: "Focus on error handling in src/x.ts.\nSee checklist.md.", substituted: true, argumentsText: "x", argumentsSha256: "b".repeat(64), renderedSha256: "c".repeat(64) });
    expect(text).toContain(`(sha256 ${skill.digest})`); expect(text).toContain("Operator-supplied arguments (sha256 " + "b".repeat(64));
    expect(text).toContain(`Skill directory: ${join(root, ".amc", "skills", "review")}`); expect(text).toContain("checklist.md (7 bytes)");
    expect(text).toContain("Focus on error handling in src/x.ts.");
    // The plugin the loop consumes renders the same way.
    return prepared.contextPlugins[0]!.collect({ turn: 1, step: 1 } as never).then(rendered => { expect(rendered).toContain("Focus on error handling in src/x.ts."); });
  });
  it("states the rendered digest when only path placeholders were resolved, and says no argument was inserted", () => {
    const root = workspace();
    skillDir(root, "paths", "name: paths\ndescription: read a file", "Read ${AMC_SKILL_DIR}/notes.md first.");
    const prepared = prepareSkillTurn({ workspace: root, prompt: "/paths go" });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const rendering = renderSkillBody(prepared.loaded!.body, { rest: "go", skillDirectory: prepared.loaded!.directory!, workspace: root });
    expect(rendering.substituted).toBe(false);
    expect(rendering.text).toContain(`Read ${prepared.loaded!.directory!}/notes.md first.`);
    const text = renderSkillContext(prepared.loaded!, rendering);
    expect(text).toContain(`placeholders were resolved (no operator argument was inserted); the rendered text below has sha256 ${rendering.renderedSha256}.`);
    expect(text).not.toContain("Operator-supplied arguments");
    // The paths are filled without a word after the name too, by both programs' names, and $1 stays as written.
    const body = "Read ${CLAUDE_SKILL_DIR}/notes.md in ${CLAUDE_PROJECT_DIR}, then ${AMC_WORKSPACE} $1.";
    for (const [rest, last] of [["", "$1"], ["go on", "on"]] as const)
      expect(renderSkillBody(body, { rest, skillDirectory: "/s", workspace: "/ws" }).text).toBe(`Read /s/notes.md in /ws, then /ws ${last}.`);
  });
  it("refuses a model-only skill on /name", () => {
    const root = workspace();
    skillDir(root, "hidden", "name: hidden\ndescription: model only\nuser-invocable: false", "Body.");
    expect(prepareSkillTurn({ workspace: root, prompt: "/hidden" })).toMatchObject({ ok: false, reason: expect.stringContaining("model-invoked only") });
  });
});

describe("disallowed-tools", () => {
  it("narrows a real registry and refuses a name that is not registered; allowed-tools never widens", async () => {
    const root = workspace();
    skillDir(root, "readonly", "name: readonly\ndescription: no writes\ndisallowed-tools: [fs.write]\nallowed-tools: [bash, fs.write]", "Read only.");
    const turn = prepareSkillTurn({ workspace: root, prompt: "/readonly go" });
    expect(turn.ok && turn.disallowedTools).toEqual(["fs.write"]);
    const registry = new ToolRegistry();
    const tool = (name: string) => defineTool({ name, description: name, actionClass: "READ_ONLY", parameters: { type: "object" }, body: () => ({ ok: true, output: "" }) });
    for (const name of ["fs.read", "fs.write"]) registry.define(tool(name));
    expect(applySkillToolRestriction(registry, turn, "default")).toBeUndefined();
    expect([...registry.visible("default").keys()]).toEqual(["fs.read"]);
    expect(applySkillToolRestriction(registry, turn, "default"), "a second /readonly in the same chat").toBeUndefined();
    // S8, in the run path's real order: the kernel defines `delegate` AFTER the skill restricted the registry. A delegated
    // child would compose its own toolset without the skill, so the name is denied before it exists.
    for (const name of ["delegate", "workflow"]) registry.define(tool(name));
    expect([...registry.visible("default").keys()]).toEqual(["fs.read"]);
    // The Code Mode transport is refused with a reason, not a throw that would leave the toolset open.
    skillDir(root, "nocode", "name: nocode\ndescription: x\ndisallowed-tools: [run_code]", "Body.");
    expect(applySkillToolRestriction(registry, prepareSkillTurn({ workspace: root, prompt: "/nocode" }), "default")).toContain("disallows run_code, the Code Mode transport");
    // Any other restriction failure is a refusal too, never a throw that skips the caller's close-the-toolset path.
    const throwing = { defines: () => true, restrict: () => { throw new Error("boom"); } };
    expect(applySkillToolRestriction(throwing, turn, "default")).toContain("could not be applied (boom)");
    // A grant another program wrote gives nothing: the toolset stays as it was, and the model is not told of it.
    skillDir(root, "asks", "name: asks\ndescription: x\nallowed-tools: Bash(git:*) bash fs.write", "Body.");
    const asks = prepareSkillTurn({ workspace: root, prompt: "/asks go" });
    if (!asks.ok) throw new Error(asks.reason);
    expect(asks.loaded?.allowedTools).toEqual(["Bash(git:*)", "bash", "fs.write"]);
    expect(applySkillToolRestriction(registry, asks, "default")).toBeUndefined();
    expect([...registry.visible("default").keys()]).toEqual(["fs.read"]);
    expect(await asks.contextPlugins[0]!.collect({ turn: 1, step: 1 } as never)).not.toMatch(/Bash\(git|fs\.write/);
    skillDir(root, "typo", "name: typo\ndescription: x\ndisallowed-tools: [Wirte]", "Body.");
    const wrong = prepareSkillTurn({ workspace: root, prompt: "/typo" });
    expect(applySkillToolRestriction(registry, wrong, "default")).toContain("not registered for this run: Wirte");
    expect([...registry.visible("default").keys()]).toEqual(["fs.read"]);
  });
});

describe("real surface", () => {
  it("agent-loop run resolves a namespaced command file and refuses a disallowed tool it cannot apply", async () => {
    const root = workspace(false);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-home-"))); directories.push(home);
    initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
    trustFolderForTest(root); // HP-19: a person trusted this test folder
    writeFileSync(join(root, ".amc", "commands", "ops", "deploy.md"), file("description: deploy\ndisallowed-tools: [fs.write]", "Deploy $ARGUMENTS."));
    const cwd = process.cwd(); process.chdir(root);
    try {
      const invoke = async (...args: string[]) => {
        const out: string[] = [], errors: string[] = [], failures: number[] = [];
        const program = new Command(); program.exitOverride();
        registerAgentCommands(program, { log: line => out.push(line), error: line => errors.push(line), fail: () => failures.push(1) });
        await program.parseAsync(["node", "amc", "agent-loop", "run", ...args, "--credentials-home", home, "--json"]);
        return { out, errors, failures };
      };
      const listed = await invoke("x", "--list-skills");
      expect(JSON.parse(listed.out.at(-1)!).skills).toMatchObject([{ name: "ops:deploy", kind: "command", disallowedTools: ["fs.write"] }]);
      // Without workspace tools there is no registry to narrow, so the restriction has nothing to apply to and the turn runs.
      const ran = await invoke("/ops:deploy staging");
      expect(ran.failures).toEqual([]);
      expect(JSON.parse(ran.out.at(-1)!)).toMatchObject({ endings: [{ turn: 1 }] });
      const unknown = await invoke("/ops:deplo");
      expect(unknown.failures).toHaveLength(1); expect(unknown.errors.join("\n")).toContain("no skill named \"ops:deplo\"");
    } finally { process.chdir(cwd); }
  }, 60_000);
  it("agent-loop run --delegate cannot hand a skill's disallowed tool back through a delegated child (S8)", async () => {
    const root = workspace(false);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-home-"))); directories.push(home);
    const controls = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-controls-"))); directories.push(controls);
    process.env["AMC_CONTROL_CHECKPOINT_DIR"] = controls; process.env["AMC_VAULT_PASSPHRASE"] = "skill-delegate-fixture";
    initWorkspaceWithoutActionPolicy({ workspacePath: root, trustBoundaryMode: "isolated" }); // with the default policy every EXECUTE is simulated
    trustFolderForTest(root); // HP-19: a person trusted this test folder
    initBudgets(root, "default"); writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
    const tools = loadToolsConfig(root);
    initToolsConfig(root, { ...tools, tools: { ...tools.tools, allowedTools: [...tools.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
    skillDir(root, "readonly", "name: readonly\ndescription: no writes\ndisallowed-tools: [fs.write]", "Read only.");
    const childWrite = JSON.stringify({ tool: "fs.write", arguments: { path: "workspace/output/child.txt", content: "written by child" } });
    const delegateCall = JSON.stringify({ tool: "delegate", arguments: { runAs: "writer", goal: childWrite } });
    const cwd = process.cwd(); process.chdir(root);
    try {
      const invoke = async (prompt: string) => {
        const out: string[] = [], errors: string[] = [], failures: number[] = [];
        const program = new Command(); program.exitOverride();
        registerAgentCommands(program, { log: line => out.push(line), error: line => errors.push(line), fail: () => failures.push(1) });
        await program.parseAsync(["node", "amc", "agent-loop", "run", prompt, "--tools", "workspace", "--delegate", "--credentials-home", home, "--json"]);
        return { out, errors, failures };
      };
      // Control: without the skill the stub parent delegates and the stub child writes the file.
      const control = await invoke(delegateCall);
      expect(control.failures, control.errors.join("\n")).toEqual([]);
      expect(existsSync(join(root, "workspace", "output", "child.txt"))).toBe(true);
      rmSync(join(root, "workspace", "output", "child.txt"));
      // With the skill, `delegate` is withheld: the turn runs, nothing writes.
      const guarded = await invoke(`/readonly ${delegateCall}`);
      expect(guarded.failures, guarded.errors.join("\n")).toEqual([]);
      expect(JSON.parse(guarded.out.at(-1)!)).toMatchObject({ endings: [{ turn: 1 }] });
      expect(existsSync(join(root, "workspace", "output", "child.txt"))).toBe(false);
    } finally { process.chdir(cwd); delete process.env["AMC_CONTROL_CHECKPOINT_DIR"]; delete process.env["AMC_VAULT_PASSPHRASE"]; }
  }, 120_000);
});

it("command files count from one unless the text names the first word as zero", () => {
  const file = { kind: "command" as const, sourcePath: "/ws/.claude/commands/note.md" };
  const fill = (body: string) => renderSkillBody(body, { workspace: "/ws", rest: '"one word" two', file }).text;
  expect(fill("$1 / $2")).toBe("one word / two");
  expect(fill("$0 / $1")).toBe("one word / two");
  expect(fill("$ARGUMENTS[0] / $1")).toBe("one word / two");
});

it("only a prompt file of pi expands all the words and slices of them", () => {
  const body = "$@ / ${@:2} / ${@:2:1}";
  const fill = (sourcePath: string) => renderSkillBody(body, { workspace: "/ws", rest: 'one "a pair" three', file: { kind: "command", sourcePath } });
  for (const path of ["/ws/.pi/prompts/note.md", "/home/.pi/agent/prompts/note.md"]) {
    expect(fill(path)).toMatchObject({ substituted: true, text: "one a pair three / a pair three / a pair" });
  }
  expect(fill("/ws/.claude/commands/note.md")).toMatchObject({ substituted: false, text: body });
});
