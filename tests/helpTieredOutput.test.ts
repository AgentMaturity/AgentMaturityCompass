import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

function runCli(args: string[]) {
  const cwd = mkdtempSync(resolve(tmpdir(), "help-"));
  return spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd,
    env: {
      ...process.env, HOME: cwd, AMC_HOME: resolve(cwd, "store"), AMC_CREDENTIALS_FILE: resolve(cwd, "credentials"),
      NO_COLOR: "1"
    },
    encoding: "utf8"
  });
}

function lineCount(output: string): number {
  return output.trimEnd().split(/\r?\n/).length;
}

describe("tiered top-level help", () => {
  test("shows compact grouped help by default", () => {
    const result = runCli(["--help"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    // A short task list (about a dozen rows), not the command groups: those are behind --help --all.
    expect(lineCount(result.stdout)).toBeLessThan(25);
    expect(result.stdout).toContain("Start here:");
    expect(result.stdout).toContain("amc login status");
    expect(result.stdout).not.toContain("High-signal commands:");
    expect(result.stdout).toContain("amc --help --all");
    expect(result.stdout).not.toContain("compliance|comply");
  });

  test("keeps the full command list behind --help --all", () => {
    const result = runCli(["--help", "--all"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(lineCount(result.stdout)).toBeGreaterThan(300);
    expect(result.stdout).toContain("Commands:");
    expect(result.stdout).toContain("compliance|comply");
  });

  test.each([
    ["core", "amc login status", "amc compliance report"],
    ["operations", "amc backup verify", "amc login status"],
    ["audit", "amc compliance report", "amc backup verify"]
  ])("lists only the curated %s profile", (profile, included, excluded) => {
    const result = runCli(["help", "--profile", profile]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`AMC help profile: ${profile}`);
    expect(result.stdout).toContain(included);
    expect(result.stdout).not.toContain(excluded);
  });

  test("advertises profiles in help for the help command", () => {
    const result = runCli(["help", "--help"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("amc help --profile <name>");
    expect(result.stdout).toContain("Profiles: core, operations, audit");
  });

  test.each([
    { args: ["help", "--profile", "missing"], error: "Allowed choices are core, operations, audit" },
    { args: ["help", "--profile", "core", "--all"], error: "cannot be used with option '--all'" },
    { args: ["help", "status", "--profile", "core"], error: "cannot be combined with a command path" }
  ])("rejects invalid profile usage: $args", ({ args, error }) => {
    const result = runCli(args);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(error);
  });

  test("keeps detailed help available outside the profile lists and through aliases", () => {
    const detailed = runCli(["help", "compliance", "diff"]);
    const alias = runCli(["comply", "diff", "--help"]);

    expect(detailed.status).toBe(0);
    expect(detailed.stdout).toContain("Usage: amc compliance diff");
    expect(alias.status).toBe(0);
    expect(alias.stdout).toBe(detailed.stdout);
  });

  test("keeps the UX audit aligned with tiered help output", () => {
    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");

    expect(audit).toContain("R11 — top-level help is compact and full help moves behind --help --all");
    expect(audit).toContain("amc --help --all");
    expect(audit).not.toContain("`--help` output grew from 357 to 409 lines");
  });
});

test.each([["chat"], ["agent-loop", "chat"]])("starts %s help with the AI choices", (...args) => {
  const result = runCli([...args, "--help"]);
  expect(result.status).toBe(0);
  const [first, expert] = result.stdout.split("For experts");
  expect(first).toMatch(/^Ask an AI a question/);
  expect(first).toContain("--provider");
  expect(first).toContain("--model");
  expect(expert).toContain("--validation-config");
  expect(expert).toContain("--unsafe-unconfined-shell");
});
