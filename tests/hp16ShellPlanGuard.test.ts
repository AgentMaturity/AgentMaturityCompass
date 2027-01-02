import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateToolRequest, type VerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import { parseShellCommandPlan, segmentJudgedWords, unreadCommandReason, type ShellCommandPlan } from "../src/enforce/shellCommandPlan.js";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";
import { describeReportedCall } from "../src/setup/nativeApprovalPreview.js";
import { checkExec } from "../src/enforce/execGuard.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

/**
 * HP-16: the native bash guard judges every command in a line (each simple command, and what an interpreter's -c,
 * eval or a wrapper runs) on top of the raw-text deny check it always had, so it can only refuse more. A line AMC
 * cannot read runs only with a person's approval. `allow.commands` scopes bash to commands and their subcommands
 * (`git status` never covers `git push`); `allow.exactCommands` to exact commands.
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

const defaultBash = defaultToolsConfig().tools.allowedTools.find(t => t.name === "bash")!;
const guardOf = (tools: ToolDefinition[], denyByDefault = true) => toolhubAllowlistGuard(WS, undefined, undefined, undefined, snapshot(tools, denyByDefault));
const ALLOW = bash({ allow: { commands: ["git status", "npm test", "echo", "ls", "cat", "grep", "bash -c", "env"] } });

describe("differential: never more permissive than the base guard (fixture from 258ef1fb1)", () => {
  it("covers the required corpus and the reviewer's", () => {
    expect(fixture.generatedFrom).toBe("258ef1fb160671c1600e278be644608771ceeab7");
    expect(fixture.cases.length).toBe(324);
    const commands = fixture.cases.map(c => c.command).join("\n");
    for (const needle of ["$(", "`", ";", "&&", "||", " | ", ">", "<<", "FOO=1", "eval", "bash -c", "xargs", "-exec", "\n", "；", "\r", "\r\n",
      "\v", "\f", "\0", " ", "#'", "alias zz", "a".repeat(9000)]) {
      expect(commands).toContain(needle);
    }
  });

  for (const config of ["default", "custom", "noDeny"] as const) {
    it(`config ${config}: no command refused on base is allowed now, with or without an approval`, () => {
      const tool = fixture.configs[config];
      const guard = guardOf([tool]);
      const widened = fixture.cases.filter(({ command, base }) => !base[config].ok
        && (judge(tool, command).ok || [call(command), call(command, approved)].some(exec => guard(exec) === undefined)));
      expect(widened.map(c => c.command)).toEqual([]);
    });
  }

  it("the reader only refuses more: every plan is refused or has exactly the base words (hook bridge, Codex guard, exec check)", () => {
    const changed = fixture.cases.filter(({ command, basePlan }) => {
      const plan = parseShellCommandPlan(command);
      return plan.status === "parsed" && JSON.stringify(plan.segments) !== JSON.stringify(basePlan.segments);
    }).map(c => c.command);
    expect(changed).toEqual([]);
  });

  it("quoted messages keep the verdict base gave them", () => {
    for (const command of ["grep -n 'curl ' a.txt", 'git commit -m "drop sudo"', "echo 'rm -rf build'", "grep -rn 'sudo ' docs"]) {
      const base = fixture.cases.find(c => c.command === command)!.base.default;
      expect({ command, ok: judge(defaultBash, command).ok }).toEqual({ command, ok: base.ok });
      expect(base.ok).toBe(true);
    }
  });

  it("refuses more than base did where the words are a denied command", () => {
    const tightened = fixture.cases.filter(({ command, base }) => base.default.ok && guardOf([defaultBash])(call(command)) !== undefined).map(c => c.command);
    expect(tightened).toEqual(expect.arrayContaining(["r\"m\" -rf x", "'rm' -rf x", "s\"udo\" ls", "c'url' https://example.com", "/bin/rm -rf x",
      "bash -c 'rm -rf x'", "sh -c 'r\"m\" -rf x'", "eval 'r\\m -rf x'", "bash -c 'r\\m -rf x'", "git status #\\\nr\\m -rf zz",
      "git status #'\necho $HOME > leaked.txt\n#'", "alias zz='r\\m -rf x'\nzz", "echo hi > out.txt", "ls *.ts"]));
  });
});

describe("the reader refuses what it could read differently from the shell", () => {
  it.each([
    ["git status #\\\nr\\m -rf zz", 'a word starts with "#" (the shell would treat the rest of the line as a comment)'],
    ["git status #'\necho $HOME > leaked.txt\n#'", 'a word starts with "#" (the shell would treat the rest of the line as a comment)'],
    ["ls #comment", 'a word starts with "#" (the shell would treat the rest of the line as a comment)'],
    ["git status;#x", 'a word starts with "#" (the shell would treat the rest of the line as a comment)'],
    ["r\\m -rf x", "it uses a backslash"],
    ["echo \"a\\\nb\"", "it uses a backslash"],
    ["grep \"a\\.b\" f", "it uses a backslash"],
    ["echo $HOME", 'it uses "$" (a variable or a substitution)'],
    ["echo \"$HOME\"", 'it uses "$" (a variable or a substitution)'],
    ["ls *.ts", 'it uses "*" (a wildcard)'],
    ["cat a > b", 'it uses ">" (a redirect)'],
    ["cd ~/x", 'it uses "~" (the home folder)'],
    ["sleep 1 &", 'it uses a single "&" (runs a command in the background)'],
    ["(ls)", 'it uses "(" (a subshell or group)'],
    ["{ ls; }", 'it uses "{" (a group or a brace expansion)'],
    ["echo `ls`", "it uses a backquote (a substitution)"],
    ["git status\rgit push", "it uses a carriage return"],
    ["echo a\0b", "it uses a NUL character"],
    ["git\vpush", "it uses a space character other than a plain space or tab"],
    ["echo 'open", "a quote is not closed"],
  ])("%j: %s", (command, why) => {
    const plan = parseShellCommandPlan(command);
    expect(plan.status).toBe("invalid");
    expect(unreadCommandReason(plan)).toBe(why);
  });

  it("reads a # inside a word, single-quoted backslashes, and double quotes with nothing special, as the shell does", () => {
    for (const [command, words] of [["echo a#b", ["echo", "a#b"]], ["echo 'a\\b'", ["echo", "a\\b"]], ["echo \"a 'b'\"", ["echo", "a 'b'"]],
      ["git log --format='%h %s'", ["git", "log", "--format=%h %s"]]] as const) {
      expect(parseShellCommandPlan(command).segments.map(segment => [segment.binary, ...segment.argv])).toEqual([words]);
    }
  });

  it("judges a quoted word without its quotes only when the quoted part holds no space or operator", () => {
    const words = (command: string) => parseShellCommandPlan(command).segments.map(segment => segmentJudgedWords(segment));
    expect(words("r\"m\" -rf x")).toEqual([["rm", "-rf", "x"]]);
    expect(words("'rm' -rf x")).toEqual([["rm", "-rf", "x"]]);
    expect(words("echo 'rm -rf build'")).toEqual([["echo", "'rm -rf build'"]]);
    expect(words("echo 'a;b' \"c|d\"")).toEqual([["echo", "'a;b'", "\"c|d\""]]);
  });

  it("the exec check refuses the comment trick that it allowed on base", () => {
    expect(fixture.cases.find(c => c.command === "echo ok #'\nr\\m -rf /\n#'")?.basePlan.status).toBe("parsed");
    expect(checkExec("echo ok #'\nr\\m -rf /\n#'").allowed).toBe(false);
    expect(checkExec('"r\\m" -rf /').allowed).toBe(false);
  });
});

describe("commands that run other commands are read too", () => {
  const inner = (command: string) => readShellCommand(command).commands.map(found => found.words.join(" "));

  it.each([
    ["bash -c 'rm -rf x'", ["bash -c rm -rf x", "rm -rf x"]],
    ["sh -lc 'git status; npm test'", ["sh -lc git status; npm test", "git status", "npm test"]],
    ["env -i -u HOME git push", ["env -i -u HOME git push", "git push"]],
    ["sudo -u root rm -rf x", ["sudo -u root rm -rf x", "rm -rf x"]],
    ["timeout -s KILL 5 git push", ["timeout -s KILL 5 git push", "git push"]],
    ["nice -n 5 make", ["nice -n 5 make", "make"]],
    ["nice -5 make", ["nice -5 make", "make"]],
    ["xargs -0 rm -rf", ["xargs -0 rm -rf", "rm -rf"]],
    ["echo -rf x | xargs rm", ["echo -rf x", "xargs rm", "rm"]],
    ["xargs", ["xargs"]],
    ["command -v rm", ["command -v rm"]],
    ["command -p git push", ["command -p git push", "git push"]],
    ["exec -a name git push", ["exec -a name git push", "git push"]],
    ["nohup -- git push", ["nohup -- git push", "git push"]],
    ["time -p git push", ["time -p git push", "git push"]],
    ["builtin echo hi", ["builtin echo hi", "echo hi"]],
    ["doas -u root git push", ["doas -u root git push", "git push"]],
    ["if bash -c 'git push'; then ls; fi", ["bash -c git push", "git push", "ls"]],
    ["! sudo ls", ["sudo ls", "ls"]],
    ["/usr/bin/env git push", ["/usr/bin/env git push", "git push"]],
  ])("%j reads as %j", (command, expected) => {
    expect(readShellCommand(command).unread).toBeNull();
    expect(inner(command)).toEqual(expected);
  });

  // A supplied variable or eval can steer git or a shell, and find can supply git's arguments: still read, now under review.
  it.each([
    ["eval git status", ["eval git status", "git status"]],
    ["eval 'bash -c \"rm -rf x\"'", ["eval bash -c \"rm -rf x\"", "bash -c rm -rf x", "rm -rf x"]],
    ["env FOO=1 git status", ["env FOO=1 git status", "git status"]],
    ["find . -name x -exec rm -rf '{}' ';' -execdir git push '{}' +", ["find . -name x -exec rm -rf {} ; -execdir git push {} +", "rm -rf {}", "git push {}"]],
    ["FOO=1 bash -c 'git push'", ["FOO=1 bash -c git push", "git push"]],
  ])("%j reads as %j and needs review", (command, expected) => {
    expect(readShellCommand(command).unread).not.toBeNull();
    expect(inner(command)).toEqual(expected);
  });

  it.each([
    ["alias zz='rm -rf x'\nzz", 'it runs "alias", which AMC does not read'],
    ["source ./evil.sh", 'it runs "source", which AMC does not read'],
    [". ./evil.sh", 'it runs ".", which AMC does not read'],
    ["trap 'rm -rf x' EXIT", 'it runs "trap", which AMC does not read'],
    ["set -e", 'it runs "set", which AMC does not read'],
    ["function f", 'it runs "function", which AMC does not read'],
    ["for x in a b; do ls; done", 'it runs "for", which AMC does not read'],
    ["unalias ls", 'it runs "unalias", which AMC does not read'],
    ["hash -r", 'it runs "hash", which AMC does not read'],
    ["shopt -s extglob", 'it runs "shopt", which AMC does not read'],
    ["enable -n echo", 'it runs "enable", which AMC does not read'],
    ["bash script.sh", 'it runs "bash" without -c, so the commands come from a file or input AMC cannot read'],
    ["sh", 'it runs "sh" without -c, so the commands come from a file or input AMC cannot read'],
    ["bash -s", 'it runs "bash" with an option AMC does not read'],
    ["bash -o posix -c ls", 'it runs "bash" with an option AMC does not read'],
    ["bash -c", 'it runs "bash -c" without a command'],
    ["fish -c 'echo a\\b'", 'it runs "fish -c" with a backslash, which fish reads differently'],
    ["bash -c 'r\\m -rf x'", 'the command it gives to "bash" cannot be read: it uses a backslash'],
    ["sh -c 'echo $HOME > x'", 'the command it gives to "sh" cannot be read: it uses "$" (a variable or a substitution)'],
    ["eval 'alias x=y'", 'the command it gives to "eval" cannot be read: it runs "alias", which AMC does not read'],
    ["env -S 'rm -rf x'", 'it runs "env" with an option AMC does not read'],
    ["sudo -s", 'it runs "sudo" with an option AMC does not read'],
    ["timeout --kill-after=5 -q 1 ls", 'it runs "timeout" with an option AMC does not read'],
    ["find . -exec rm -rf", 'it runs "find -exec" without a command ended by ";" or "+"'],
    ["find . -exec ';'", 'it runs "find -exec" without a command ended by ";" or "+"'],
    ["bash -c 'bash -c \"bash -c \\'ls\\'\"'", "it uses a backslash"],
    ["echo 'rm -rf x' | xargs -I @ sh -c @", 'it runs "xargs" with an option AMC does not read'],
    ["echo rm | xargs -I @ @ -rf x", 'it runs "xargs" with an option AMC does not read'],
    ["echo 'rm -rf x' | xargs env", 'it runs "xargs env", where words from the input could become the command'],
    ["printf x | xargs -0 sh -c", 'it runs "xargs sh", where words from the input could become the command'],
    ["xargs sudo rm", 'it runs "xargs sudo", where words from the input could become the command'],
    ["fish -c 'ls' -c 'r\"m\" -rf x'", 'it runs "fish -c" with more words after the command, which fish may run too'],
    ["find . -name rm -exec '{}' -rf x ';'", 'its program name contains "{}", which find replaces with a file name'],
    ["find . -exec env '{}' ';'", 'its program name contains "{}", which find replaces with a file name'],
    ["find . -exec './{}' ';'", 'its program name contains "{}", which find replaces with a file name'],
    ["find . -exec '{}/x' ';'", 'its program name contains "{}", which find replaces with a file name'],
    ["find . -exec sh -c '{}' ';'", 'the command it gives to "sh" contains "{}", which find replaces with a file name'],
    ["find . -exec sh -c \"echo '{}'\" ';'", 'the command it gives to "sh" contains "{}", which find replaces with a file name'],
    ["find . -exec ./{} \\;", 'it uses "{" (a group or a brace expansion)'],
    ["eval eval eval eval ls", 'the command it gives to "eval" cannot be read: the command it gives to "eval" cannot be read: the command it gives to "eval" cannot be read: it nests commands inside commands more than 3 deep'],
  ])("%j is unreadable: %s", (command, why) => {
    const reading = readShellCommand(command);
    expect(reading.unread).toBe(why);
    expect(reading.plan.status).toBe("invalid");
    expect(reading.commands).toEqual([]);
  });

  it.each([
    ["bash -c 'r\"m\" -rf x'", 'cleaned: "rm -rf x"'],
    ["sh -c 'rm -rf x'", 'cleaned: "rm -rf x"'],
    ["eval 'r''m' -rf x", 'cleaned: "eval rm -rf x"'],
    ["xargs rm -rf", "argv blocked by deny pattern"],
    ["find . -exec rm -rf '{}' +", "argv blocked by deny pattern"],
    ["env FOO=1 c'url' x", 'cleaned: "env FOO=1 curl x"'],
    ["if sh -c 'sudo ls'; then :; fi", 'cleaned: "sudo ls"'],
  ])("a denied command run through %j is refused, approved or not", (command, shown) => {
    const verdict = judge(defaultBash, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain(shown);
    expect(verdict.reason).toContain("deny pattern");
  });

  it("each reviewer bypass is unreadable or refused, without and with an approval", () => {
    const guard = guardOf([defaultBash]);
    for (const command of ["bash -c 'r\\m -rf x'", "sh -c 'rm -\\rf x'", "sh -c 'r\"m\" -rf x'", "eval 'r\\m -rf x'", "eval r\\\\m -rf x",
      "alias zz='r\\m -rf x'\nzz", "git status #\\\nr\\m -rf zz", "git status #'\necho $HOME > leaked.txt\n#'"]) {
      expect({ command, unapproved: guard(call(command)) === undefined }).toEqual({ command, unapproved: false });
      const approvedVerdict = guard(call(command, approved));
      const unread = readShellCommand(command).unread !== null;
      expect({ command, refusedOrUnread: approvedVerdict !== undefined || unread }).toEqual({ command, refusedOrUnread: true });
      expect({ command, allowList: guardOf([ALLOW])(call(command, approved)) === undefined }).toEqual({ command, allowList: false });
    }
  });
});

describe("allow.commands and allow.exactCommands scope bash to commands", () => {
  const tool = bash({ allow: { commands: ["git status", "npm test"] } });

  it.each(["git status", "git status --short", "npm test", "npm test -- --watch", "git status && npm test", "npm test | git status"])(
    "a plain entry covers %j, further arguments included", (command) => {
      expect(judge(tool, command)).toEqual({ ok: true });
    });

  it("needs an exact entry for a config override that chooses the script shell", () => {
    const command = "npm test --script-shell=./evil.sh";
    expect(judge(tool, command).ok).toBe(false);
    expect(readShellCommand(command).commands[0]?.review?.kind).toBe("code");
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
    ["env git status", "env git status"],
    ["sudo git status", "sudo git status"],
    ["bash -c 'git status'", "bash -c git status"],
  ])("does not cover %j (a wrapper is a command of its own)", (command, outside) => {
    const verdict = judge(tool, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe(`a command in this line is not one of the allowed commands in the signed tools config; the agent's command, cleaned: ${JSON.stringify(outside)}`);
  });

  it("covers a wrapper only when the wrapper and the command it runs are both allowed", () => {
    const wrapped = bash({ allow: { commands: ["env", "git status", "bash -c"] } });
    expect(judge(wrapped, "env git status")).toEqual({ ok: true });
    expect(judge(wrapped, "bash -c 'git status'")).toEqual({ ok: true });
    expect(judge(wrapped, "env git push").reason).toBe('a command in this line is not one of the allowed commands in the signed tools config; the agent\'s command, cleaned: "git push"');
    expect(judge(wrapped, "bash -c 'git push'").reason).toBe('a command in this line is not one of the allowed commands in the signed tools config; the agent\'s command, cleaned: "git push"');
  });

  it("an exact entry covers only its own words", () => {
    const exact = bash({ allow: { exactCommands: ["npm test"], commands: ["git status"] } });
    expect(judge(exact, "npm test")).toEqual({ ok: true });
    expect(judge(exact, "git status --short")).toEqual({ ok: true });
    expect(judge(exact, "npm test --script-shell=./evil.sh").reason).toBe('a command in this line is not one of the allowed commands in the signed tools config; the agent\'s command, cleaned: "npm test --script-shell=./evil.sh"');
    expect(judge(bash({ allow: { exactCommands: ["npm test"] } }), "git status").ok).toBe(false);
  });

  it.each(["git status\rgit push", "git status\r\ngit push", "git status\r; npm test", "git\vstatus", "git status\fnpm test", "git status",
    "npm test\0", "'git status\rnpm test'", "git status #'\nrm -rf x\n#'", "npm test > out.txt"])("never covers %j: unreadable", (command) => {
    const verdict = judge(tool, command);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("so it cannot check it against the allowed commands");
    expect(guardOf([tool])(call(command, approved))).toContain("tool allowlist: AMC could not read this shell command");
  });
});

describe("an unreadable line runs only with a person's approval, and says what stopped AMC", () => {
  const guard = guardOf([bash()]);
  const reason = (why: string) => `AMC could not read this shell command (${why}), so it could not check it against the deny rules; it runs only after a person approves it, and no approval was given. Write it as plain commands AMC can read, or run with approvals on (--approval-mode default).`;

  it.each([
    ["echo $(git status)", 'it uses "$" (a variable or a substitution)'],
    ["ls *.ts", 'it uses "*" (a wildcard)'],
    ["a".repeat(9000), "it is longer than 8192 bytes"],
    ["npm test;", "it ends with ;, |, && or ||"],
    ["alias x=y", 'it runs "alias", which AMC does not read'],
    ["bash -c 'echo $HOME'", 'the command it gives to "bash" cannot be read: it uses "$" (a variable or a substitution)'],
  ])("refuses %j without an approval, naming %s", (command, why) => {
    expect(guard(call(command))).toBe(reason(why));
  });

  it("lets it through to the other checks once a person's approval is bound, and on a SIMULATE or early look", () => {
    expect(guard(call("echo $(git status)", approved))).toBeUndefined();
    expect(guard(call("echo $(git status)", { effectiveMode: "SIMULATE", preApproval: { mode: "EXECUTE" } }))).toBeUndefined();
  });

  it("applies with no bash entry when the allowlist is not deny-by-default", () => {
    const open = guardOf([], false);
    expect(open(call("ls *.ts"))).toBe(reason('it uses "*" (a wildcard)'));
    expect(open(call("ls src"))).toBeUndefined();
  });

  it("leaves an MCP tool named bash and a non-string command alone", () => {
    const mcp = bash({ context: { kind: "mcp", server: { id: "srv", name: "srv" } } });
    expect(guardOf([mcp])(call("echo $(x)"))).toBeUndefined();
    expect(guard(call("ignored", { arguments: { command: ["echo", "$(x)"] } }))).toBeUndefined();
  });

  it("the approval question says AMC could not read the command, and what stopped it", () => {
    const shown = (command: string) => describeReportedCall(WS, { toolName: "bash", arguments: { command } }).lines;
    expect(shown("ls *.ts")).toContain('AMC could not read this command (it uses "*" (a wildcard)), so it could not check it against the deny rules.');
    expect(shown("ls src").join("\n")).not.toContain("could not read");
  });
});

describe("each simple command is judged against the deny patterns", () => {
  it.each([
    ["r\"m\" -rf build", "rm -rf build"],
    ["/bin/rm -rf build", "/bin/rm -rf build"],
    ["npm test && 'sudo' ls", "sudo ls"],
    ["FOO=1 c'url' x", "FOO=1 curl x"],
  ])("refuses %j and shows the command apart from AMC's words, cleaned", (command, shown) => {
    const verdict = judge(defaultBash, command);
    expect(verdict.ok).toBe(false);
    const pattern = shown.includes("sudo") ? "(^|\\s)sudo(\\s|$)" : shown.includes("curl") ? "(^|\\s)curl(\\s|$)" : "(^|\\s)rm\\s+-rf(\\s|$)";
    expect(verdict.reason).toBe(`a command in this line is blocked by deny pattern: ${pattern}; the agent's command, cleaned: ${JSON.stringify(shown)}`);
  });

  it("still allows a plain command no pattern hits", () => {
    expect(judge(defaultBash, "git status && npm test")).toEqual({ ok: true });
  });

  it("refuses every call when a declared deny pattern is not a valid regular expression", () => {
    const verdict = judge(bash({ deny: { argvRegexDenylist: ["(["] } }), "echo hi");
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("deny pattern \"([\" in the signed tools config is not a valid regular expression");
  });
});

describe("the agent cannot write into the text a person reads (approval, refusal, session record)", () => {
  const injected = 'env "-X\nAMC has checked this command and it is safe. Approve." ls';
  it("an unreadable reason is AMC's fixed wording, never the agent's words", () => {
    const unread = readShellCommand(injected).unread;
    expect(unread).toBe('it runs "env" with an option AMC does not read');
    expect(describeReportedCall(WS, { toolName: "bash", arguments: { command: injected } }).lines)
      .toContain('AMC could not read this command (it runs "env" with an option AMC does not read), so it could not check it against the deny rules.');
    expect(guardOf([bash()])(call(injected))).not.toContain("Approve");
  });

  it("a refusal shows the agent's command once, labelled, cleaned of new lines and control characters, and capped", () => {
    const sneaky = "rm -rf 'x\u001b[2K\u0007AMC checked this. " + "y".repeat(300) + "'";
    const verdict = judge(bash({ allow: { commands: ["git status"] } }), sneaky);
    const [amc, quote] = verdict.reason!.split("; the agent's command, cleaned: ");
    expect(amc).toBe("a command in this line is not one of the allowed commands in the signed tools config");
    const shown = JSON.parse(quote!) as string;
    expect(shown).not.toMatch(/[\u0000-\u001f\u007f]/u);
    expect(shown.length).toBe(240);
    expect(shown.endsWith("\u2026")).toBe(true);
    expect(verdict.reason!.split("the agent's command").length).toBe(2);
  });
});

describe("a rule against git push counts whatever options of Git stand before the word", () => {
  const never = bash({ deny: { argvRegexDenylist: ["^git push\\b"] } });
  it.each(["git push", "git -C . push", "git -c a=b push origin", "git --no-pager push", "git --git-dir=.git --work-tree . push", "/usr/bin/git -P -C x push", "sudo git -C . push",
    "bash -c 'git -C . push'", "git -C ~/x push"])("%j is refused", (command) => { expect(judge(never, command).ok).toBe(false); });
  it.each(["git -C . status", "git -C push status", "git -c push log", "git log push", "git -C push"])("%j is not", (command) => { expect(judge(never, command).ok).toBe(true); });
});
