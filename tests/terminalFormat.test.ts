/// <reference types="node" />
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { header, logo, nextSteps, pass, scoreBox, table } from "../src/cliFormat.js";

describe("AMC in a terminal", () => {
  it("keeps words and numbers without decoration in a file", () => {
    const text = [logo(), header("Score"), scoreBox(4, 5, "Safety"), pass("Checked"),
      table([{header:"Agent", width:10}], [["letters"]])].join("\n");
    expect(text).toContain("80%");
    expect(text).toContain("Checked");
    expect(text).toBe(stripVTControlCharacters(text));
    expect(text).not.toMatch(/[╔┌│█░✓]/);
  });

  it.each([60, 80])("fits the next command and a long explanation in %i columns", columns => {
    vi.stubEnv("NO_COLOR", "1");
    const width = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    try {
      Object.defineProperty(process.stdout, "columns", {configurable:true, value:columns});
      const text = nextSteps([{cmd:"amc verify", desc:"Check the records in this folder before you send a copy to another person."}]);
      expect(text).toContain("amc verify");
      expect(text).toBe(stripVTControlCharacters(text));
      expect(text.split("\n").every(line => line.length <= columns)).toBe(true);
    } finally {
      if (width) Object.defineProperty(process.stdout, "columns", width);
      else Reflect.deleteProperty(process.stdout, "columns");
      vi.unstubAllEnvs();
    }
  });
});

it.each(["15;0", "0;15", "off"])("safety levels and verdicts use the terminal palette for %s", async background => {
  const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  vi.stubEnv("COLORFGBG", background);
  vi.stubEnv("NO_COLOR", background === "off" ? "1" : undefined);
  vi.stubEnv("TERM", "xterm");
  vi.resetModules();
  const chalk = (await import("chalk")).default, previous = chalk.level;
  try {
    chalk.level = 3;
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    const { safety, success, error, warning } = await import("../src/cliFormat.js");
    for (const [levels, colour] of [[["L0", "BLOCK"], error], [["L1", "L2", "REVIEW"], warning], [["L3", "L4", "L5", "CLEAN"], success]] as const) {
      for (const level of levels) {
        const result = safety(level, "Verdict");
        expect(result).toBe(background === "off" ? "Verdict" : chalk.bold(colour("Verdict")));
        if (background !== "off") expect(result.includes("38;2;")).toBe(background === "15;0");
      }
    }
  } finally {
    chalk.level = previous;
    if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
    else Reflect.deleteProperty(process.stdout, "isTTY");
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
