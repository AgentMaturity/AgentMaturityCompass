import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import {
  buildCommandInventory,
  cliDiscoverabilityFooter,
  flattenCommandPaths,
  generateCompletionScript,
  parseUnknownCommandToken,
  renderCommandInventoryMarkdown,
  suggestCommandPaths
} from "../src/cliUx.js";
import { registerCompletionCommand } from "../src/cli-agent-completion.js";
import type { AgentLoopCliIo } from "../src/cli-agent-options.js";

describe("cliUx", () => {
  it("flattens nested command paths", () => {
    const program = new Command();
    const adapters = program.command("adapters");
    adapters.command("run");
    adapters.command("list");
    program.command("run");

    expect(flattenCommandPaths(program)).toEqual(["adapters", "adapters run", "adapters list", "run"]);
  });

  it("suggests close command paths", () => {
    const suggestions = suggestCommandPaths("adaptes run", ["run", "adapters run", "adapters list", "verify all"]);
    expect(suggestions[0]).toBe("adapters run");

    const typoSuggestions = suggestCommandPaths("rn", ["run", "loop run", "governor", "verify all"]);
    expect(typoSuggestions[0]).toBe("run");
  });

  it("extracts unknown command token from commander error text", () => {
    expect(parseUnknownCommandToken("error: unknown command 'rn'"))
      .toBe("rn");
    expect(parseUnknownCommandToken("some other error"))
      .toBeNull();
  });

  it("includes practical discoverability tips", () => {
    const footer = cliDiscoverabilityFooter();
    expect(footer).toContain("amc help <command>");
    expect(footer).toContain("amc commands --markdown");
    expect(footer).toContain("amc doctor");
    expect(footer).toContain("amc score");
    expect(footer).toContain("amc resource validate");
    expect(footer).toContain("amc shell");
    expect(footer).toContain("NO_COLOR=1");
    expect(footer).toContain("--no-color");
    expect(footer).toContain("amc agent-loop guide");
    expect(footer).toContain("baseline/assessment");
    expect(footer).not.toContain("Run AMC end to end");
  });

  it("builds a source-of-truth command inventory from Commander", () => {
    const program = new Command();
    program.command("run").description("Run the full lifecycle").option("--json", "json output").option("--mode <dev|prod>", "where it runs");
    const resource = program.command("resource").description("Govern resources");
    resource.command("validate").description("Validate resource drift");
    resource.command("apply").alias("accept").description("Accept resource drift");

    const inventory = buildCommandInventory(program);
    expect(inventory.map((entry) => entry.path)).toEqual(["resource", "resource apply", "resource validate", "run"]);
    expect(inventory.find((entry) => entry.path === "resource apply")?.aliases).toEqual(["accept"]);
    expect(inventory.find((entry) => entry.path === "run")?.options).toContain("--json");

    const markdown = renderCommandInventoryMarkdown(inventory);
    expect(markdown).toContain("`amc resource validate`");
    expect(markdown).toContain("| `amc run` | Run the full lifecycle | `--json`<br>`--mode <dev\\|prod>` | - |");
    expect(markdown).toContain("Generated from the live Commander command registry");
  });

  it("includes inherited namespace aliases in nested inventory entries", () => {
    const program = new Command();
    const compliance = program.command("compliance").alias("comply");
    compliance.command("risk-classify").description("Classify EU AI Act risk");
    const policy = compliance.command("policy").alias("pol");
    policy.command("print");

    const inventory = buildCommandInventory(program);

    expect(inventory.find((entry) => entry.path === "compliance")?.aliases).toEqual(["comply"]);
    expect(inventory.find((entry) => entry.path === "compliance risk-classify")?.aliases)
      .toEqual(["comply risk-classify"]);
    expect(inventory.find((entry) => entry.path === "compliance policy print")?.aliases)
      .toEqual(["comply policy print", "compliance pol print", "comply pol print"]);
  });

  it("omits internal helper commands unless requested", () => {
    const program = new Command();
    program.command("_daemon");
    program.command("forward", { hidden: true });
    program.command("run");

    expect(buildCommandInventory(program).map((entry) => entry.path)).toEqual(["run"]);
    expect(buildCommandInventory(program, { includeInternal: true }).map((entry) => entry.path))
      .toEqual(["_daemon", "forward", "run"]);
  });
});

describe("the built CLI with an unknown top-level command (run `npm run build` first)", () => {
  const amc = (...args: string[]) => spawnSync(process.execPath, [join(process.cwd(), "dist", "cli.js"), ...args],
    { cwd: mkdtempSync(join(tmpdir(), "amc-unknown-command-")), encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });

  it("eval run names the workspace configuration it reads", () => {
    const result = amc("eval", "run", "--help");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(".amc/amc.config.yaml");
    expect(result.stdout).not.toContain("amcconfig.yaml");
  });

  it.each([["scor", "score"], ["frobnicate", null]])("amc %s names the unknown command, suggests, and exits non-zero", (token, suggestion) => {
    const result = amc(token);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`unknown command '${token}'`);
    expect(result.stderr).not.toContain("too many arguments");
    if (suggestion) expect(result.stderr).toContain(`amc ${suggestion}`);
  });

  // CLI-16: verify, user init, lite-score and connect gave "FAILED", "Vault locked" and a raw "Gateway config not found" here.
  it.each([["evidence", "verify"], ["verify", "all"], ["vault", "unlock"], ["verify"], ["user", "init"], ["connect", "--mode", "supervise"], ["lite-score"]])(
    "amc %s %s in a directory with no workspace says so and names amc", (...args) => {
      const result = amc(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("No AMC workspace here");
      expect(result.stderr).toContain("run amc in this folder");
      expect(result.stderr).not.toMatch(/FAILED|Vault locked|Gateway config not found/);
    });

  it("amc version suggests --version", () => {
    const result = amc("version");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("amc --version");
  });
});

describe("shell completion scripts", () => {
  // "runs list" begins with the letters of "run" and does not belong to it.
  const paths = ["adapters list", "adapters run", "run", "adapters", "run", "runs list"];

  it("bash completes top-level commands and the children of the typed parent", () => {
    const script = generateCompletionScript("bash", paths);
    expect(script).toContain("complete -F _amc_complete amc");
    const complete = (...words: string[]) => {
      const program = `${script}\nCOMP_WORDS=(${words.map((word) => `'${word}'`).join(" ")}); COMP_CWORD=${words.length - 1}; _amc_complete; printf '%s\\n' "\${COMPREPLY[@]}"`;
      const result = spawnSync("bash", ["-c", program], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.split("\n").filter(Boolean).sort();
    };
    expect(complete("amc", "")).toEqual(["adapters", "run", "runs"]);
    expect(complete("amc", "run", "")).toEqual([]);
    expect(complete("amc", "adapters", "r")).toEqual(["run"]);
    expect(complete("amc", "adapters", "")).toEqual(["list", "run"]);
    expect(complete("amc", "nothing", "")).toEqual([]);
  });

  it("zsh lists each command path once under compdef", () => {
    const script = generateCompletionScript("zsh", paths);
    expect(script.startsWith("#compdef amc")).toBe(true);
    expect(script).toContain("compdef _amc_complete amc");
    const listed = script.split("<<'__AMC_COMMANDS__'\n")[1]!.split("\n__AMC_COMMANDS__")[0]!.split("\n");
    expect(listed).toEqual(["adapters", "adapters list", "adapters run", "run", "runs list"]);
    const offered = (...words: string[]) => {
      // Outside of its own line editor zsh has no compadd and no compdef, so stand-ins print what they get.
      const program = `compdef() { : }; compadd() { shift; print -l -- "$@" }\n${script}\nwords=(${words.map(word => `'${word}'`).join(" ")}); CURRENT=${words.length}; _amc_complete`;
      const result = spawnSync("zsh", ["-f", "-c", program], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.split("\n").filter(Boolean).sort();
    };
    if (spawnSync("zsh", ["-f", "-c", "true"]).status !== 0) return; // not on this computer
    expect(offered("amc", "")).toEqual(["adapters", "run", "runs"]);
    expect(offered("amc", "adapters", "")).toEqual(["list", "run"]);
    expect(offered("amc", "run", "")).toEqual([]);
  });

  it("fish completes top-level commands and each parent's children", () => {
    expect(generateCompletionScript("fish", [...paths, "", "adapters run fast"]).split("\n").slice(5)).toEqual([
      'complete -c amc -f -n "__amc_at" -a "adapters run runs"',
      'complete -c amc -f -n "__amc_at adapters" -a "list run"',
      'complete -c amc -f -n "__amc_at runs" -a "list"',
      'complete -c amc -f -n "__amc_at adapters run" -a "fast"'
    ]);
  });

  it("PowerShell gets every command path once, between quotes that keep each letter", () => {
    const script = generateCompletionScript("powershell", paths);
    expect(script.startsWith("Register-ArgumentCompleter -Native -CommandName amc -ScriptBlock {")).toBe(true);
    expect(script.split("@'\n")[1]!.split("\n'@")[0]!.split("\n")).toEqual(["adapters", "adapters list", "adapters run", "run", "runs list"]);
    expect(script).toContain("-split '\\r?\\n'");
  });

  it("amc completion prints the text for the shell a person names, says where it goes, and writes no file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "amc-completion-")), said: string[] = [], problems: string[] = [];
    const run = async (...words: string[]) => {
      said.length = 0; problems.length = 0;
      const program = new Command().name("amc").exitOverride().configureOutput({ writeOut: text => { said.push(text); } });
      program.command("run"); program.command("hidden", { hidden: true });
      registerCompletionCommand(program, { log: line => { said.push(line); }, error: line => { problems.push(line); }, fail: () => { problems.push("failed"); } } as AgentLoopCliIo);
      await program.parseAsync(["completion", ...words], { from: "user" }).catch(() => {});
      return said.join("\n");
    };
    vi.stubEnv("HOME", folder);
    try {
      for (const shell of ["zsh", "bash", "fish", "powershell"]) expect(await run(shell)).toMatch(/completion[ "]/);
      expect(await run("PowerShell")).toContain("Register-ArgumentCompleter");
      for (const words of [["tcsh"], []]) {
        expect(await run(...words)).toBe("");
        expect(problems).toEqual(["AMC writes this for zsh, bash, fish and PowerShell. For example: amc completion zsh", "failed"]);
      }
      const help = await run("--help");
      for (const words of ["~/.zshrc", "~/.bashrc", "~/.config/fish/completions/amc.fish", "$PROFILE", "AMC only prints the text."]) expect(help).toContain(words);
      expect(readdirSync(folder)).toEqual([]);
    } finally { vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); }
  });

  it("suggestions handle an empty query and an empty candidate", () => {
    expect(suggestCommandPaths("  ", ["run"])).toEqual([]);
    expect(suggestCommandPaths("ru", ["", "run", "rub", "ra"]).slice(0, 3)).toEqual(["rub", "run", "ra"]);
  });
});

import { meantCommands } from "../src/cliUx.js";

it("wrong names offer the everyday command before specialist matches", () => {
  expect(meantCommands("cht", ["chat", "chtx", "chatty"])).toEqual(["chat"]);
  expect(meantCommands("adaptes", ["adapters", "adapted", "adapts"])).toEqual(suggestCommandPaths("adaptes", ["adapters", "adapted", "adapts"]).slice(0, 2));
  expect(meantCommands("", ["chat"])).toEqual([]);
});
