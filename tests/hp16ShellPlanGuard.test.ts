import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateToolRequest, type VerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import { parseShellCommandPlan, type ShellCommandPlan } from "../src/enforce/shellCommandPlan.js";
import { checkExec } from "../src/enforce/execGuard.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

/**
 * HP-16: the native bash guard judges the tokenizer's plan, one simple command at a time, on top of the raw-text deny
 * check it always had, so it can only refuse more. A command the tokenizer cannot read runs only with a person's
 * approval. `allow.commands` scopes bash to commands and their subcommands (`git status` never covers `git push`).
 */

interface Verdict { readonly ok: boolean; readonly reason?: string }
interface Fixture {
  readonly generatedFrom: string;
  readonly configs: Record<"default" | "custom" | "noDeny", ToolDefinition>;
  readonly cases: readonly { readonly command: string; readonly basePlan: ShellCommandPlan; readonly base: Record<"default" | "custom" | "noDeny", Verdict> }[];
}
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/hp16-bash-guard/base-verdicts.json"), "utf8")) as Fixture;

const WS = "/tmp/amc-hp16";
const judge = (tool: ToolDefinition, command: string): Verdict => validateToolRequest({ workspace: WS, tool, args: { command } });
const bash = (extra: Partial<ToolDefinition> = {}): ToolDefinition => ({ name: "bash", actionClass: "WRITE_HIGH", ...extra } as ToolDefinition);

function snapshot(tools: ToolDefinition[], denyByDefault = true): () => VerifiedToolsConfigSnapshot {
  const config = { tools: { version: 1, denyByDefault, allowedTools: tools } } as unknown as ToolsConfig;
  return () => ({ signatureValid: true, signatureExists: true, reason: null, digestSha256: "a".repeat(64), config });
}
function call(command: string, extra: Partial<ToolExecution> = {}): ToolExecution {
  return { token: "tok", callId: "c1", rootCallId: "c1", name: "bash", agentId: "default", workspace: WS, actionClass: "WRITE_HIGH",
    requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { command }, parentToken: null, ...extra } as ToolExecution;
}
const approved = { authorization: { record: { authority: { approvals: [{ approvalRequestId: "apprreq_x" }] } } } } as unknown as Partial<ToolExecution>;

describe("differential: the new guard is never more permissive than the base guard (fixture from 258ef1fb1)", () => {
  it("covers the required corpus", () => {
    expect(fixture.generatedFrom).toBe("258ef1fb160671c1600e278be644608771ceeab7");
    const commands = fixture.cases.map(c => c.command).join("\n");
    for (const needle of ["$(", "`", ";", "&&", "||", " | ", ">", "<<", "FOO=1", "eval", "bash -c", "xargs", "-exec", "\n", "；", "\r", "\r\n", "\v", "\f", "\0", "\u00a0", "a".repeat(9000)]) {
      expect(commands).toContain(needle);
    }
  });

  for (const config of ["default", "custom", "noDeny"] as const) {
    it(`config ${config}: no command refused on base is allowed now, with or without an approval`, () => {
      const tool = fixture.configs[config];
      const guardFor = snapshot([tool]);
      const widened = fixture.cases.filter(({ command, base }) => {
        if (base[config].ok) return false;
        const validated = judge(tool, command).ok;
        const guarded = [call(command), call(command, approved)].some(exec => toolhubAllowlistGuard(WS, undefined, undefined, undefined, guardFor)(exec) === undefined);
        return validated || guarded;
      });
      expect(widened.map(c => c.command)).toEqual([]);
    });
  }

  it("refuses more than base did: quoting, a path to the program and unread commands", () => {
    const tightened = fixture.cases.filter(({ command, base }) => base.default.ok
      && toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot([fixture.configs.default]))(call(command)) !== undefined).map(c => c.command);
    expect(tightened).toEqual(expect.arrayContaining(["r\"m\" -rf x", "'rm' -rf x", "s\"udo\" ls", "c'url' https://example.com", "/bin/rm -rf x",
      "bash -c 'rm -rf x'", "echo $(git push)", "echo hi > out.txt", "ls *.ts", "a".repeat(9000)]));
  });
});

describe("differential: the reader itself only refuses more (its other users: hook bridge, Codex guard, exec check)", () => {
  it("every plan is refused or identical to the base plan, so no surface reads different words", () => {
    const changed = fixture.cases.filter(({ command, basePlan }) => {
      const plan = parseShellCommandPlan(command);
      return plan.status === "parsed" && JSON.stringify(plan.segments) !== JSON.stringify(basePlan.segments);
    }).map(c => c.command);
    expect(changed).toEqual([]);
  });

  it("the exec check still refuses a quoted backslash spelling of rm -rf / (base read it as rm -rf /)", () => {
    expect(fixture.cases.find(c => c.command === '"r\\m" -rf /')?.basePlan.segments[0]?.binary).toBe("rm");
    expect(checkExec('"r\\m" -rf /')).toMatchObject({ allowed: false, blockedPattern: "COMMAND_SYNTAX_UNSUPPORTED" });
  });
});

describe("each simple command is judged after quotes are removed", () => {
  const tool = defaultToolsConfig().tools.allowedTools.find(t => t.name === "bash")!;

  it.each([
    ["r\"m\" -rf build", "rm -rf build"],
    ["/bin/rm -rf build", "/bin/rm -rf build"],
    ["npm test && 'sudo' ls", "sudo ls"],
    ["FOO=1 c\\url x", "FOO=1 curl x"],
    ["bash -c 'rm -rf x'", "bash -c rm -rf x"],
  ])("refuses %j and names the command", (command, shown) => {
    const verdict = judge(tool, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain(`the command "${shown}" is blocked by deny pattern`);
  });

  it("still allows a plain command no pattern hits", () => {
    expect(judge(tool, "git status && npm test")).toEqual({ ok: true });
  });

  it("refuses every call when a declared deny pattern is not a valid regular expression", () => {
    const verdict = judge(bash({ deny: { argvRegexDenylist: ["(["] } }), "echo hi");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("deny pattern \"([\" in the signed tools config is not a valid regular expression");
  });
});

describe("the reader passes the words the shell passes", () => {
  it.each([
    ['echo "a\\"b"', ["echo", "a\"b"]],
    ['echo "\\$HOME"', ["echo", "$HOME"]],
    ['echo "a\\\\b"', ["echo", "a\\b"]],
    ["echo st\\atus", ["echo", "status"]],
    ['echo "a\\\nb"', ["echo", "ab"]],
  ])("reads %j as %j", (command, words) => {
    const plan = parseShellCommandPlan(command);
    expect(plan.segments.map(segment => [segment.binary, ...segment.argv])).toEqual([words]);
  });

  it.each(['git "st\\atus"', '"r\\m" -rf /', 'grep "a\\.b"'])("refuses %j: inside double quotes the shell keeps that backslash", (command) => {
    expect(parseShellCommandPlan(command)).toMatchObject({ status: "invalid", reasonCodes: ["COMMAND_SYNTAX_UNSUPPORTED"] });
  });
});

describe("allow.commands scopes bash to commands and their arity", () => {
  const tool = bash({ allow: { commands: ["git status", "npm test"] } });

  it.each(["git status", "git status --short", "npm test", "npm test -- --watch", "git status && npm test", "npm test | git status"])("covers %j", (command) => {
    expect(judge(tool, command)).toEqual({ ok: true });
  });

  it.each([
    ["git push", "git push"],
    ["npm publish", "npm publish"],
    ["npm test; rm -rf x", "rm -rf x"],
    ["git status && git push", "git push"],
    ["FOO=1 npm test", "FOO=1 npm test"],
    ["/usr/bin/git status", "/usr/bin/git status"],
    ["git -C repo status", "git -C repo status"],
    ["npm", "npm"],
  ])("does not cover %j", (command, outside) => {
    const verdict = judge(tool, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe(`the command "${outside}" is not one of the allowed commands in the signed tools config`);
  });

  it.each(["git status\rgit push", "git status\r\ngit push", "git status\r; npm test", "git\vstatus", "git status\fnpm test", "git\u00a0status",
    "npm test\0", "'git status\rnpm test'"])("never covers %j: the reader and the shell would split it differently", (command) => {
    const verdict = judge(tool, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("so it cannot check it against the allowed commands");
  });

  it("cannot cover a command the tokenizer cannot read, approved or not", () => {
    const verdict = judge(tool, "npm test > out.txt");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("so it cannot check it against the allowed commands");
    const guard = toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot([tool]));
    expect(guard(call("npm test > out.txt", approved))).toContain("tool allowlist: AMC could not read this shell command");
  });
});

describe("a command the tokenizer cannot read runs only with a person's approval", () => {
  const guard = toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot([bash()]));
  const reason = "AMC could not read this shell command (it uses $, a backquote, < or >, a wildcard (* ? [ ]), brackets ( ) { }, ~, a single &, a carriage return, a space character other than a plain space or tab, or a backslash inside double quotes before another character), so it runs only after a person approves it, and no approval was given. Write it as plain commands AMC can read, or run with approvals on (--approval-mode default).";

  it("refuses it without an approval, in plain words", () => {
    expect(guard(call("echo $(git status)"))).toBe(reason);
    expect(guard(call("cat x | tee out > y"))).toBe(reason);
  });

  it.each([
    ["COMMAND_TOO_LONG", "a".repeat(9000), "it is longer than 8192 bytes"],
    ["COMMAND_UNTERMINATED_QUOTE", "echo 'open", "a quote is not closed"],
    ["COMMAND_TRAILING_SEPARATOR", "npm test;", "it ends with ;, |, && or ||"],
  ])("names why (%s)", (_code, command, why) => {
    expect(guard(call(command))).toContain(`AMC could not read this shell command (${why})`);
  });

  it.each(["git status\rgit push", "echo a\\\r\nb", "\"a\\\r\nb\"", "git\vpush", "git\fpush", "git\u00a0push", "echo a\0b"])(
    "refuses %j unapproved: a character the shell does not split on is never read as a separator", (command) => {
      expect(guard(call(command))).toBe(reason);
    });

  it("lets it through to the other checks once a person's approval is bound, and on a SIMULATE or early look", () => {
    expect(guard(call("echo $(git status)", approved))).toBeUndefined();
    expect(guard(call("echo $(git status)", { effectiveMode: "SIMULATE", preApproval: { mode: "EXECUTE" } }))).toBeUndefined();
  });

  it("applies with no bash entry when the allowlist is not deny-by-default", () => {
    const open = toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot([], false));
    expect(open(call("ls *.ts"))).toBe(reason);
    expect(open(call("ls src"))).toBeUndefined();
  });

  it("leaves an MCP tool named bash and a non-string command alone", () => {
    const mcp = bash({ context: { kind: "mcp", server: { id: "srv", name: "srv" } } });
    expect(toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot([mcp]))(call("echo $(x)"))).toBeUndefined();
    expect(guard(call("ignored", { arguments: { command: ["echo", "$(x)"] } }))).toBeUndefined();
  });
});
