import chalk from "chalk";
import { stripVTControlCharacters } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import { dimRow, fail, gap, header, info, logo, nextSteps, progressBar, scoreBox, separator, table, timestamp, warn } from "../../src/cliFormat.js";

const tty = process.stdout.isTTY, width = process.stdout.columns, level = chalk.level;
afterEach(() => {
  process.stdout.isTTY = tty;
  process.stdout.columns = width;
  chalk.level = level;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("the terminal label survives colour, narrow windows and screen reader mode", () => {
  process.stdout.isTTY = true;
  process.stdout.columns = 70;
  chalk.level = 1;
  vi.stubEnv("TERM", "xterm");
  vi.stubEnv("NO_COLOR", undefined);
  vi.stubEnv("SCREEN_READER", undefined);
  const banner = logo(["Compass", "Evidence"]);
  expect(stripVTControlCharacters(banner)).toContain("Compass");
  expect(banner.split("\n")).toHaveLength(4);
  expect(stripVTControlCharacters(banner)).not.toBe(banner);
  vi.stubEnv("SCREEN_READER", "1");
  expect(logo(["Compass"])).toBe("  Compass");
  vi.stubEnv("SCREEN_READER", undefined);
  process.stdout.columns = 18;
  expect(logo(["Compass"])).toBe("  Compass");
  vi.stubEnv("TERM", "dumb");
  expect(fail("again")).toBe("  Stopped: again");
  expect(warn("help")).toBe("  Needs you: help");
});

test("tables align visible columns and switch to labelled cells at narrow widths", () => {
  const columns = [{ header: "ID", width: 3 }, { header: "Age", width: 5, align: "right" as const },
    { header: "X", width: 5, align: "center" as const }];
  process.stdout.columns = 72;
  expect(table(columns, [["a", "2", "z"], ["b"]]).split("\n").slice(1)).toEqual(["  a        2    z", "  b"]);
  process.stdout.columns = 16;
  expect(table(columns, [["a", "2", "z"]])).toBe("  ID: a\n  Age: 2\n  X: z");
});

test("empty totals stay finite, and multiple next steps keep their order in plain output", () => {
  vi.stubEnv("NO_COLOR", "1");
  process.stdout.columns = 76;
  expect(header("Overview")).toBe("  Overview");
  expect(scoreBox(0, 0, "Score", "new")).toContain("(0%) new");
  expect(dimRow("A", 2)).toBe("  A: 2.0 / 5");
  expect(dimRow("A", 2, 4, 3)).toContain("(target: 3)");
  expect(progressBar(0, 0).trim()).toBe("0% (0/0)");
  expect(progressBar(2, 3, "Run")).toContain("Run 67% (2/3)");
  expect(nextSteps([{ cmd: "one", desc: "First" }, { cmd: "two", desc: "Second" }])).toMatch(/1\. First\s+one\s+2\. Second\s+two/);
  expect(gap("A", "missing")).toContain("A: missing");
  expect(info("recorded")).toBe("  recorded");
  expect(separator()).toBe("");
  vi.useFakeTimers();
  vi.setSystemTime(new Date(0));
  expect(timestamp().trim()).toBe("1970-01-01T00:00:00.000Z");
});
