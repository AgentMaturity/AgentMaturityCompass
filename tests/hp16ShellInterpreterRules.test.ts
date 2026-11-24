import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";
import { listAllowedTools, loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, signToolsConfig, toolsConfigPath, validateToolRequest,
  type VerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";

// All payloads are data for the policy reader. Nothing starts a shell, changes identity, or connects to a host.
const workspace = "/tmp/amc-hp16-interpreter-tests";
const codeForms = [
  "python -c 1", "python3 -c 1", "node -e 1", "node --eval 1", "perl -e 1",
  "ruby -e 1", "osascript -e 1", "php -r 1",
];
const shellForms = [
  "ssh fixture echo ok", "su -c 'echo ok'", "su fixture -c 'echo ok'", "bash -lc 'echo ok'", "sh -c 'echo ok'",
];
const wraps = [
  ["direct", (cmd: string) => cmd], ["env", (cmd: string) => `env -i ${cmd}`],
  ["find", (cmd: string) => `find . -exec ${cmd} ';'`], ["timeout", (cmd: string) => `timeout 3 ${cmd}`],
  ["nice", (cmd: string) => `nice -n 1 ${cmd}`], ["nohup", (cmd: string) => `nohup ${cmd}`],
] as const;

function definition(allow?: ToolDefinition["allow"], patterns: string[] = []): ToolDefinition {
  return { name: "bash", actionClass: "WRITE_HIGH", allow, deny: { argvRegexDenylist: patterns } } as ToolDefinition;
}

function permitted(command: string, tool: ToolDefinition): boolean {
  return validateToolRequest({ workspace, tool, args: { command } }).ok;
}

function guard(command: string, tool: ToolDefinition, approved: boolean) {
  const snapshot = { signatureValid: true, config: { tools: { version: 2, allowedTools: [tool] } } } as VerifiedToolsConfigSnapshot;
  const authorization = { record: { authority: { approvals: [{ approvalRequestId: "apprreq_test" }] } } } as ToolExecution["authorization"];
  const execution: ToolExecution = {
    token: "fixture", callId: "call", rootCallId: "call", parentToken: null, agentId: "default", workspace,
    name: "bash", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
    arguments: { command }, authorization: approved ? authorization : undefined,
  };
  return toolhubAllowlistGuard(workspace, undefined, undefined, undefined, () => snapshot)(execution);
}

describe.each(wraps)("%s wrapper", (name, wrap) => {
  it.each(codeForms)("requires bound approval and exact language argv for %s", cmd => {
    const wrapped = wrap(cmd);
    const prefix = [name, cmd.split(" ")[0]!];
    expect(guard(wrapped, definition(), false)).toContain("no approval was given");
    expect(guard(wrapped, definition(), true)).toBeUndefined();
    expect(permitted(wrapped, definition({ commands: prefix }))).toBe(false);
    expect(permitted(wrapped, definition({ commands: [name, cmd] }))).toBe(false);
    const exact = definition({ commands: [name], exactCommands: [cmd] });
    expect(guard(wrapped, exact, true)).toBeUndefined();
    expect(guard(wrapped, exact, false)).toContain("no approval was given");
    expect(permitted(wrap(cmd.replace(" 1", " 2")), exact)).toBe(false);
  });

  it.each(shellForms)("checks the nested shell text of %s", cmd => {
    const wrapped = wrap(cmd);
    expect(readShellCommand(wrapped).commands.map(found => found.words)).toContainEqual(["echo", "ok"]);
    expect(permitted(wrapped, definition(undefined, ["^echo ok$"]))).toBe(false);
    const prefixes = [name, cmd.split(" ")[0]!];
    expect(permitted(wrapped, definition({ commands: prefixes }))).toBe(false);
    expect(permitted(wrapped, definition({ commands: [...prefixes, "echo ok"] }))).toBe(true);
  });
});

describe("input-dependent wrappers", () => {
  it.each([...shellForms, ...codeForms, "python3"])("treats argv appended by xargs as unread for %s", cmd => {
    const command = `xargs ${cmd}`;
    expect(guard(command, definition(), false)).toContain("no approval was given");
    expect(permitted(command, definition({ commands: ["xargs", cmd.split(" ")[0]!, "echo"], exactCommands: [cmd] }))).toBe(false);
  });

  it.each(["find . -exec python3 -c '{}' ';'", "find . -exec ssh '{}' echo ok ';'"])("refuses exact grants for dynamic find arguments in %s", command => {
    const inner = command.split("-exec ")[1]!.split(" ';'")[0]!;
    expect(permitted(command, definition({ commands: ["find", "echo ok"], exactCommands: [inner] }))).toBe(false);
  });
});

describe("shell and language option handling", () => {
  it.each(["ssh fixture", "ssh -F file fixture echo ok", "ssh fixture -o option echo ok", "su fixture", "su -s shell fixture -c 'echo ok'",
    "env env env ssh fixture echo ok", "ssh fixture 'echo *'"])("requires approval when the shell invocation is uncertain in %s", command => {
    expect(guard(command, definition(), false)).toContain("no approval was given");
    expect(permitted(command, definition({ commands: ["env", "ssh", "su", "echo"], exactCommands: [command] }))).toBe(false);
  });
  it.each(["ssh -p 22 fixture 'echo ok; echo two'", "ssh -l user -p 22 -- fixture 'echo ok; echo two'", "su --command='echo ok; echo two' fixture",
    "su - fixture -c 'echo ok; echo two'"])("reads supported arguments to %s", command => {
    expect(readShellCommand(command).commands.map(found => found.words)).toEqual([expect.any(Array), ["echo", "ok"], ["echo", "two"]]);
  });
  it.each(["/usr/bin/python3 -Ic1", "python3 -c1", "perl -ne1", "ruby -we1", "node --eval=1", "node -p 1", "php -r1", "osascript -e1"])(
    "recognizes attached and combined code options in %s", command => {
      expect(guard(command, definition(), false)).toContain("no approval was given");
      expect(permitted(command, definition({ exactCommands: [command] }))).toBe(true);
    });
  it.each(["python3 --version", "node --version", "php -v", "ruby -v", "perl -v", "osascript script.scpt"])("keeps prefix coverage for %s", command => {
    expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
  });
  it.each(["python3 fixture.py -c", "python3 -- fixture.py -c", "node fixture.cjs -e", "node ./fixture -e", "node -- ./fixture -e",
    "perl fixture.pl -e", "perl -- fixture.pl -e", "ruby fixture.rb -e", "ruby -- fixture.rb -e",
    "osascript fixture.scpt -e", "osascript -- fixture.scpt -e"])("passes option-shaped script arguments in %s", command => {
    expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
  });
  it.each(["node inspect -e 1", "python3 -X -- -c 1", "php -- fixture.php -r 1"])("keeps uncertain option layouts under review for %s", command => {
    expect(guard(command, definition(), false)).toContain("no approval was given");
  });
  it.each(["python3 -c 1", "ssh -F file fixture echo ok", "env su fixture", "xargs python3 -c 1", "bash -c 'ssh fixture'"])(
    "retains deny evidence on a sibling of %s under a bound approval", command => {
      expect(guard(`${command}; 'echo' sentinel`, definition(undefined, ["^echo sentinel$"]), true)).toContain("blocked by deny pattern");
    });
  it("retains a deny match on an unread wrapper under a bound approval", () => {
    expect(guard("env 's'u fixture", definition(undefined, ["^su fixture$"]), true)).toContain("blocked by deny pattern");
  });
  it("retains a deny match on the explicit child of xargs even when its final argv depends on input", () => {
    expect(guard("xargs 'python3' -c 1", definition(undefined, ["^python3 -c 1$"]), true)).toContain("blocked by deny pattern");
  });
});

// Deliberately unrecognized options and operand-free launchers exercise the fallback without providing code.
const unclassified = [
  ...["python", "/fixture/bin/python3.12", "python2", "pypy3", "node", "perl", "ruby", "php", "osascript",
    "lua", "awk", "sed", "make", "tclsh", "Rscript", "swift", "deno", "bun", "busybox"]
    .map(program => `${program} --amc-fixture-option`),
  "npx", "bunx", "uvx", "npm exec", "pnpm dlx", "yarn dlx", "pipx run", "git -c",
];

describe("positive interpreter argv policy", () => {
  it.each(unclassified)("requires an exact entry and approval for %s", command => {
    const prefix = definition({ commands: [command] });
    expect(permitted(command, prefix)).toBe(false);
    const exact = definition({ exactCommands: [command] });
    expect(guard(command, exact, false)).toContain("no approval was given");
    expect(guard(command, exact, true)).toBeUndefined();
    expect(permitted(`${command} extra`, exact)).toBe(false);
  });

  it.each(["python3", "node", "ruby", "perl", "lua", "tclsh", "swift", "Rscript", "osascript"])(
    "requires review of %s when no script operand is present", name => {
      for (const args of ["", " -", " ''"]) {
        expect(permitted(name + args, definition({ commands: [name] }))).toBe(false);
      }
    });

  it.each(["/fixture/bin/python3.12 scripts/build.py", "pypy3 scripts/build.py --version",
    "node tools/x.mjs --flag", "ruby scripts/task.rb", "swift scripts/task.swift", "Rscript scripts/task.R",
    "python3.12 --help", "node --version", "git status --short", "python3-helper --amc-fixture-option"])(
    "preserves an ordinary prefix match for %s", command => {
      expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
    });

  it.each(["env", "nohup", "sudo -n", "command", "exec", "time -p", "nice -n 1", "timeout 3", "find . -exec"])(
    "checks a fixed child argv under %s", wrapper => {
      const inner = "python3.12 --amc-fixture-option";
      const line = `${wrapper} ${inner}${wrapper.startsWith("find") ? " ';'" : ""}`;
      const commands = [wrapper.split(" ")[0]!, "python3.12"];
      expect(permitted(line, definition({ commands }))).toBe(false);
      const exact = definition({ commands, exactCommands: [inner] });
      expect(guard(line, exact, false)).toContain("no approval was given");
      expect(guard(line, exact, true)).toBeUndefined();
    });

  it("preserves the exact-argv restriction when a wrapper can change the child's arguments", () => {
    for (const command of ["xargs python3.12 --help", "find . -exec python3.12 '{}' ';'"]) {
      const tool = definition({ commands: ["xargs", "find", "python3.12"], exactCommands: [command, "python3.12 --help", "python3.12 '{}'"] });
      expect(guard(command, tool, true)).toContain("cannot check");
    }
  });

  it("keeps a known version query visible when find supplies the wrapper duration", () => {
    const command = "find . -exec timeout '{}' python3 --version ';'";
    const allow = { commands: ["find"], exactCommands: ["timeout '{}' python3 --version", "python3 --version"] };
    expect(guard(command, definition(allow, ["^python3 --version$"]), true)).toContain("blocked by deny pattern");
    expect(guard(command, definition(allow), true)).toContain("cannot check");
  });

  it("carries pipe input to the receiving interpreter only and through a fixed wrapper", () => {
    const script = "python3 scripts/build.py";
    const rules = definition({ commands: ["python3", "env", "cat"] });
    expect(permitted(`${script} | cat`, rules)).toBe(true);
    expect(permitted(`cat | env ${script}`, rules)).toBe(false);
    expect(permitted(`cat && env ${script}`, rules)).toBe(true);
    expect(guard(`cat | env ${script}`, definition({ commands: ["cat", "env"], exactCommands: [script] }), true)).toBeUndefined();
  });

  it.each(["sh", "bash", "dash", "zsh", "ksh", "fish"])("retains the input context while reading %s", name => {
    const child = `${name} -c ''`;
    const rules = definition({ commands: ["cat", name] });
    expect(permitted(`cat | ${child}`, rules)).toBe(false);
    expect(permitted(`cat && ${child}`, rules)).toBe(true);
  });
});

describe("local script operands and nested readers", () => {
  it.each(["deno run ./scripts/task.ts", "bun run ./scripts/task.tsx", "bun ./scripts/task.js",
    "swift ./scripts/task.swift", "php scripts/task.php", "node -- ./entry", "node ./scripts/entry",
    "node scripts/entry", "node scripts/entry fixture", "npm t", "npm tst"])(
    "accepts the local script shape in %s", command => {
      expect(guard(command, definition({ commands: [command.split(" ")[0]!] }), false)).toBeUndefined();
    });

  it.each(["deno run fixture:script", "bun run fixture", "swift fixture", "swift scripts/task.swift @missing-fixture",
    "php scripts/task.php -r",
    "node inspect", "node -- fixture -e", "node scripts/entry --fixture", "python3 /dev/stdin",
    "python3 /fixture/../dev/fd/0", "node /proc/self/fd/0"])(
    "requires review for a non-script or ambiguous operand in %s", command => {
      expect(permitted(command, definition({ commands: [command] }))).toBe(false);
      expect(guard(command, definition({ exactCommands: [command] }), false)).toContain("no approval was given");
      expect(guard(command, definition({ exactCommands: [command] }), true)).toBeUndefined();
    });

  it("checks the child of a versioned shell basename", () => {
    const command = "/fixture/bin/bash5.2 -c 'echo fixture'";
    expect(readShellCommand(command).commands.map(found => found.words)).toContainEqual(["echo", "fixture"]);
    expect(permitted(command, definition(undefined, ["^echo fixture$"]))).toBe(false);
  });

  it("checks a BusyBox applet against the deny list even with bound approval", () => {
    const command = "busybox echo fixture";
    const allow = { commands: ["echo"], exactCommands: [command] };
    expect(guard(command, definition(allow), true)).toBeUndefined();
    expect(guard(command, definition(allow, ["^echo fixture$"]), true)).toContain("blocked by deny pattern");
  });

  it("retains the known invocation for deny checks at the nesting limit", () => {
    const command = "env env env busybox fixture";
    expect(readShellCommand(command).plan.status).toBe("invalid");
    expect(guard(command, definition(undefined, ["^busybox fixture$"]), true)).toContain("blocked by deny pattern");
  });

  it("keeps the known versioned shell visible when xargs can append arguments", () => {
    const command = "xargs bash5.2 -c ''";
    const exact = definition({ commands: ["xargs"], exactCommands: ["bash5.2 -c ''"] });
    expect(guard(command, exact, true)).toContain("cannot check");
    expect(guard(command, definition(undefined, ["^bash5[.]2 -c"]), true)).toContain("blocked by deny pattern");
  });
});

describe("workspace builds and inline filters", () => {
  const commands = ["make", "gmake", "cat", "sed", "gsed", "awk", "mawk", "gawk", "nawk", "busybox", "sh", "echo", "env", "xargs"];
  const prefixes = definition({ commands });

  it.each(["make", "gmake -j8 build", "make -C sub lint", "sed -n '1,40p' notes",
    "gsed -e 's/old/new/g' notes", "awk '{print $2}' rows", "mawk -F : '{print $1}' rows",
    "gawk -v scale=2 '{print $1 * scale}' rows", "nawk '{print NR}' rows",
    "cat rows | env sed -n '1p'", "cat rows | busybox awk '{print $1}'",
    "busybox sed -n '1p' notes", "busybox sh -c 'echo ok'", "busybox echo ok"])(
    "keeps ordinary prefix grants for %s", command => expect(guard(command, prefixes, false)).toBeUndefined());

  it.each(["cat notes | make test", "busybox fixture-applet", "busybox sed -i", "busybox awk -f"])(
    "requires exact review for %s", command => {
      expect(permitted(command, prefixes)).toBe(false);
      expect(guard(command, definition(), false)).toContain("no approval was given");
    });

  it.each(["LABEL=fixture make test", "LABEL=fixture env make test", "env LABEL=fixture gmake test"])(
    "keeps explicitly supplied build variables under review in %s", command => {
      expect(guard(command, definition(), false)).toContain("no approval was given");
      expect(guard(command, definition(), true)).toBeUndefined();
      expect(permitted(command, definition({ commands: [command, ...commands] }))).toBe(false);
    });

  it.each(["export MAKEFLAGS='--eval=x' && make test", "MAKEFLAGS='--eval=x'; make test",
    "declare -x MAKEFILES=mk/extra.mk; gmake", "builtin export LABEL=fixture; env make test",
    "eval 'export LABEL=fixture'; make test", "make test; readonly LABEL=fixture"])(
    "keeps a build under review when the line sets a variable in %s", command => {
      expect(guard(command, definition(), false)).toContain("no approval was given");
      expect(guard(command, definition(), true)).toBeUndefined();
    });

  it.each([["export LABEL=fixture; sed -n p notes", ["sed -n p notes"]], ["export LANG=C; ls notes", []], ["export LABEL=fixture; ls notes", ["ls notes"]],
    ["export PAGER=fixture; ls notes", ["ls notes"]], ["LABEL=fixture make test && make lint", ["LABEL=fixture make test"]]] as const)(
    "applies the line-wide variable rule in %s", (command, expected) => {
      const reviewed = readShellCommand(command).commands.filter(found => found.review).map(found => found.words.join(" "));
      expect(reviewed).toEqual(expected);
    });

  it.each(["NODE_OPTIONS=--require=./hook.js node app.js", "LABEL=fixture git status", "CI=1 npm test",
    "env LABEL=fixture python3 scripts/build.py", "sudo LABEL=fixture git status", "nice env LABEL=fixture sh -c 'ls'",
    "LD_PRELOAD=./x.so ls", "env PATH=bin ls", "env DYLD_INSERT_LIBRARIES=x ls", "GIT_SSH_COMMAND=id ls",
    "npm_config_script_shell=./x cat notes", "NPM_CONFIG_PREFIX=x cat notes", "export NODE_OPTIONS=--require=./x.js; node app.js",
    "export PAGER=id; cat notes", "PATH=bin; ls", "env -i PYTHONSTARTUP=x ls"])(
    "requires review when a supplied variable can load code in %s", command => {
      expect(readShellCommand(command).commands.some(found => found.review?.kind === "code")).toBe(true);
      expect(guard(command, definition(), false)).toContain("no approval was given");
    });

  it.each(["LANG=C sort notes", "env TZ=UTC LC_ALL=C cat notes", "NO_COLOR=1 ls", "export LANG=C; ls"])(
    "leaves a data variable on another program ordinary in %s", command => {
      expect(readShellCommand(command).unread).toBeNull();
    });

  it.each(["LABEL=fixture ls notes", "env LABEL=fixture cat notes", "HOME=/tmp ls", "DATABASE_URL=x ./script.sh"])(
    "requires review for a variable outside the data list in %s", command => {
      expect(readShellCommand(command).commands.some(found => found.review?.kind === "code")).toBe(true);
    });

  it.each(["printf -v LABEL x; git status", "read LABEL; git status", "mapfile rows; git status", "readarray rows; sed -n p notes",
    "getopts ab opt; node app.js", "unset LABEL; make test", "let n=1; python3 scripts/build.py", "eval true; git status",
    "declare -n ref=LABEL; git status", "export -n LABEL; git status", "printf -vLABEL x; git status", "wait -p id; git status",
    "read -a rows; git status", "local -n ref; npm test"])(
    "requires review for a policy program when the line sets variables in %s", command => {
      const reviewed = readShellCommand(command).commands.filter(found => found.review);
      expect(reviewed.length).toBeGreaterThan(0);
    });

  it.each([["mapfile rows; ls notes", ["ls notes"]], ["read -a rows; ls notes", ["ls notes"]], ["printf -v LANG C; ls", []],
    ["printf -v LABEL x; ls", ["ls"]], ["printf x; git status", []]] as const)(
    "applies unknown and visible setters in %s", (command, expected) => {
      const reviewed = readShellCommand(command).commands.filter(found => found.review).map(found => found.words.join(" "));
      expect(reviewed).toEqual(expected);
    });

  it("keeps xargs feeding git or a package manager unknown", () => {
    for (const command of ["xargs git add", "xargs npm test"]) {
      expect(readShellCommand(command).commands[0]?.review?.kind).toBe("unknown");
    }
  });

  it("requires separate coverage for the dispatcher and its known applet", () => {
    const line = "busybox sed -n p";
    expect(permitted(line, definition({ commands: ["busybox"] }))).toBe(false);
    expect(permitted(line, definition({ commands: ["sed"] }))).toBe(false);
    expect(guard(line, prefixes, false)).toBeUndefined();
    expect(guard(line, definition(undefined, ["^sed -n p$"]), true)).toContain("blocked by deny pattern");
  });

  it("keeps appended applet arguments unknown to exact rules", () => {
    const line = "xargs busybox sed -n p";
    expect(guard(line, definition({ commands, exactCommands: ["busybox sed -n p", "sed -n p"] }), true)).toContain("cannot check");
  });
});

it("signs and loads rule examples which distinguish an interpreter prefix from exact inline argv", () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp16-signed-code-")));
  try {
    ensureSigningKeys(temporary);
    const allow = { commands: ["python3"], exactCommands: ["python3 -c 1"] };
    const sign = (matches: string[]) => {
      const ruleExamples = [
        { rule: "python3", match: matches, not_match: ["python3 -c 1"] },
        { rule: "python3 -c 1", match: ["python3 -c 1"], not_match: ["python3 -c 2"] },
      ];
      writeFileSync(toolsConfigPath(temporary), YAML.stringify({ tools: { version: 2,
        allowedTools: [{ ...definition(allow), ruleExamples }] } }));
      return signToolsConfig(temporary);
    };
    sign(["python3 --version"]);
    const saved = loadVerifiedToolsConfigSnapshot(temporary);
    expect(saved.signatureValid).toBe(true);
    expect(saved.config?.tools.allowedTools[0]?.allow).toMatchObject(allow);
    expect(() => sign(["python3 -c 1"])).toThrow("does not match its example");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("loads an exact interpreter grant only after publication of its signature", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp16-exact-policy-")));
  try {
    ensureSigningKeys(temporary);
    const path = toolsConfigPath(temporary);
    const exact = definition({ exactCommands: ["node -e 1"] });
    expect(loadVerifiedToolsConfigSnapshot(temporary, path).reason).toBe("tools config missing");
    expect(() => signToolsConfig(temporary, path)).toThrow("Tools config not found");
    writeFileSync(path, YAML.stringify({ tools: { version: 2, allowedTools: [exact] } }));
    expect(loadVerifiedToolsConfigSnapshot(temporary, path).reason).toBe("tools config signature missing");
    const prepared = await prepareToolsConfigPair(temporary);
    prepared.assertCurrent();
    prepared.publish();
    prepared.assertCurrent();
    const saved = loadVerifiedToolsConfigSnapshot(temporary, path);
    expect(saved.signatureValid).toBe(true);
    expect(listAllowedTools(temporary)).toEqual(saved.config?.tools.allowedTools);
    const entry = saved.config!.tools.allowedTools[0]!;
    expect(permitted("node -e 1", entry)).toBe(true);
    expect(permitted("node -e 2", entry)).toBe(false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
