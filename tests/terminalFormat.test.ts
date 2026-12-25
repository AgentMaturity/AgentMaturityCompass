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
