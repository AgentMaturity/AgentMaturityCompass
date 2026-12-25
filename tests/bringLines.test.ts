/** A pasted answer or a file of notes, cut into single lines. The words of a key are never said back. */
import { describe, expect, it } from "vitest";
import { cutLines } from "../src/importers/bringLines.js";
import { madeUpKeys } from "./helpers/otherPrograms.js";

const ANSWER = `Here is what I have saved about you:

**How I like answers**
- Short sentences, no long introductions. (2026-03-02)
- You prefer German, not sure
1. Call me Asha.

## My work and projects:
* I run a bakery in Pune with two shops.
* My brother's mail is ravi@example.com.

Tools I use. I keep the orders in a spreadsheet.
- I use Claude for letters.

Things I asked you not to do
- Do not use emoji.

I left out two notes about your health.`;

describe("a pasted answer", () => {
  it("is cut into lines with a guess at what each is about", () => {
    const { lines, leftOut } = cutLines(ANSWER, "answers");
    expect(lines.map(({ kind, text, holds, unsure }) => [kind, text, holds.length, unsure])).toEqual([
      ["answers", "Short sentences, no long introductions. (2026-03-02)", 0, false],
      ["language", "You prefer German", 0, true],
      ["name", "Call me Asha.", 0, false],
      ["work", "I run a bakery in Pune with two shops.", 0, false],
      ["work", "My brother's mail is ravi@example.com.", 1, false],
      ["work", "I keep the orders in a spreadsheet.", 0, false],
      ["tools", "I use Claude for letters.", 0, false],
      ["answers", "Do not use emoji.", 0, false]
    ]);
    expect(lines.find(line => line.holds.length > 0)!.holds).toEqual(["an email address"]);
    expect(leftOut).toEqual([{ what: "I left out two notes about your health.", why: "This is a remark about the answer." }]);
  });

  it("takes each line as a point of its own, with or without dashes", () => {
    const texts = (...lines: string[]) => cutLines(lines.join("\n"), "answers").lines.map(line => line.text);
    const dated = ["Prefers short answers without an introduction. (2026-03-02)", "Uses British spelling. (2026-04-11)", "Runs a small bakery in Leeds. (2025-11-20)"];
    expect(texts("How I like answers", ...dated)).toEqual(dated);
    const plain = ["Short answers without an introduction", "British spelling", "No emojis"];
    expect(texts("How I like answers", ...plain)).toEqual(plain);
    const saved = ["Prefers short answers (2026-03-02)", "Lives in Leeds (2026-04-11)", "Has two employees (2026-05-01)"];
    expect(texts(...saved)).toEqual(saved);
  });

  it("leaves a date beside the sentence before it when it cuts a long line", () => {
    const first = `Prefers ${"very ".repeat(20)}short answers. (2026-03-02)`, second = `Uses ${"really ".repeat(12)}British spelling. (2026-04-11)`;
    expect(cutLines(`${first} ${second}`, "answers").lines.map(line => line.text)).toEqual([first, second]);
  });

  it("says which line is longer than About you takes", () => {
    const { lines } = cutLines([`- ${"word ".repeat(40).trim()}.`, `- ${"a".repeat(160)}`, `- ${"a".repeat(161)}`, "- Short."].join("\n"), "answers");
    expect(lines.map(line => line.tooLong)).toEqual([true, false, true, false]);
  });

  it("marks every kind of thing that points to a person, and says no key back", () => {
    const cut = cutLines([`- Phone: +1 415 555 0123`, `- My key is ${madeUpKeys.shaped}`, `- my password is ${madeUpKeys.signIn}`, "- I like tea"].join("\n"), "answers");
    expect(cut.lines.map(line => [line.text, line.holds])).toEqual([["Phone: +1 415 555 0123", ["a phone number"]], [null, ["a key or a password"]], [null, ["a key or a password"]], ["I like tea", []]]);
    expect(JSON.stringify(cut).includes(madeUpKeys.shaped)).toBe(false);
    expect(JSON.stringify(cut).includes(madeUpKeys.signIn)).toBe(false);
  });

  it("says no key back that a person writes in plain words", () => {
    const long = "9f8e7d6c5b4a3928".repeat(2), short = ["Sun", "flower", "99"].join(""), licence = ["ABCD1", "EFGH2", "IJKL3", "MNOP4"].join("-");
    const { lines } = cutLines([`api key: ${long}.`, `The token for staging is ${long}.`, `API key = ${long}.`, `My GitHub key is ${long}.`, `Mein Schl\u00fcssel f\u00fcr das Portal: ${long}`, `Password for the shop: ${short.slice(0, 9)}.`,
      `The admin password for the router is ${short}.`, `Das Passwort f\u00fcr den Laden ist ${short}.`, `secret: ${short}.`, `My secret for the backup is ${short}`, `login: jo / ${short}.`, "Access code 4821 for the office door.", "The door code is 4821.",
      `Licence key ${licence}.`, `License key for the editor: ${licence}`, `My OpenAI key ${long}`, "The alarm code for the office is 4821."].map(one => `- ${one}`).join("\n"), "answers");
    // By their place in the list, so that no log shows one.
    expect([lines.length, lines.flatMap((line, at) => line.text === null && line.holds.includes("a key or a password") ? [] : [at])]).toEqual([17, []]);
  });

  it("keeps a sentence that only speaks of keys", () => {
    const kept = ["The token limit is 4096 for each answer.", "My key model is claude-opus-5-6.", "Key dates: Q1-2027 and Q3-2027.", "Use the key F12 for the console.", "Explain API keys to beginners.", "Secret Santa is on 2026-12-20.", "I log in from 2 computers.",
      "Access codes change every month.", "The secret is to keep it short.", "I look after secrets management for 12 teams.", "Passwords have 12 characters or more.", "Password rules: 12 characters.", "The tokens of qwen3-coder-30b cost less.", "License: MIT."];
    expect(cutLines(kept.map(one => `- ${one}`).join("\n"), "answers").lines.filter(line => line.text === null || line.holds.length > 0)).toEqual([]);
  });

  it("gives nothing for a text without words, and stops at 200 lines", () => {
    expect(cutLines("\n---\n***\n  \n", "answers")).toEqual({ lines: [], leftOut: [] });
    const many = cutLines(Array.from({ length: 203 }, (_, n) => `- Point ${n}`).join("\n"), "answers");
    expect([many.lines.length, many.leftOut]).toEqual([200, [{ what: "3 more lines", why: "AMC shows 200 lines of one text." }]]);
  });

  it("is not kept busy by an odd text", () => {
    const began = performance.now(); // Without bounds in the patterns the time grows with the square of the length.
    for (const odd of ["[".repeat(200_000), `${", ".repeat(100_000)}x`]) cutLines(odd, "answers");
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it("takes hidden signs out, so nobody accepts words that they cannot see", () => {
    const hidden = String.fromCodePoint(0x200b, 0xe0041);
    expect(cutLines(`- Short${hidden} answers`, "answers").lines[0]!.text).toBe("Short answers");
  });
});

describe("a file of instructions or notes", () => {
  it("leaves out its fields, code, tables, comments and the names of other files, and says so", () => {
    const { lines, leftOut } = cutLines(["---", "name: tone", "description: Letters are friendly", "---", "# Tone", "<!-- for", "me -->", "Letters are friendly", "and short.", "",
      "```sh", "rm -rf dist", "```", "| a | b |", "|---|---|", "@other/file.md", "See [the plan](plan.md) first.", "> Quoted words."].join("\n"), "work", true);
    expect(lines.map(line => line.text)).toEqual(["Letters are friendly and short.", "See the plan first.", "Quoted words."]);
    expect(leftOut.map(one => one.what)).toEqual(["Code and tables", "Lines that only name another file"]);
  });

  it("does not lose a line for what stands in the next one", () => {
    const { lines } = cutLines("Ask before you delete\nanything.\nMy tax number is DE136695976.\nWrites short texts. (2026-03-02)\nWrite tests first.", "answers", true);
    expect(lines.map(line => [line.text, line.holds.length > 0])).toEqual([["Ask before you delete anything.", false], ["My tax number is DE136695976.", true], ["Writes short texts. (2026-03-02)", false], ["Write tests first.", false]]);
  });

  it("cuts a long paragraph between its sentences and never inside one", () => {
    const long = `Word ${"word ".repeat(40).trim()}.`, { lines } = cutLines(`First comes one short sentence. ${long} Last comes another one.`, "answers");
    expect(lines.map(line => line.text)).toEqual(["First comes one short sentence.", long, "Last comes another one."]);
  });
});
