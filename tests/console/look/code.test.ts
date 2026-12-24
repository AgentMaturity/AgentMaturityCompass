import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { coloured } from "../../../src/console/assets/look/code.js";
import { html } from "../../../src/console/assets/look/html.js";
import { clinic, withChat } from "./clinic.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, picture, startBrowser } from "./standIn.js";

/** Code of a stranger gets colours, and stays the same text letter for letter. */
const show = (text: string, language: string) => String(html`${coloured(text, language)}`);
const plain = (made: string) => made.replace(/<\/?span[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name]!);
/** The pieces with a colour, as "kind text". */
const kinds = (text: string, language: string) => [...show(text, language).matchAll(/<span class="k-(\w)">([^<]*)<\/span>/g)].map(([, kind, piece]) => `${kind} ${plain(piece!)}`);

const SAMPLES: [string, string, string[]][] = [
  ["js", "// a note\nconst a1 = `x ${b}` + 'it\\'s' + 0x1f; /* two\nlines */ return isNew(a1);", ["c // a note", "w const", "s `x ${b}`", "s 'it\\'s'", "n 0x1f", "c /* two\nlines */", "w return"]],
  ["Rust", "fn first<'a>(x: &'a str) -> char { 'x' }", ["w fn", "w char", "s 'x'"]],
  ["c", "#include <stdio.h>\nint a = 1.5; char b = '\\n';", ["m #include", "w int", "n 1.5", "w char", "s '\\n'"]],
  ["python", "@app.get\ndef f(x): # why\n  return f\"{x}\" + '''a\n'b'''", ["m @app.get", "w def", "c # why", "w return", 's f"{x}"', "s '''a\n'b'''"]],
  ["bash", "# first\nnpm install --save a#b && cd \"$HOME\"\n$ echo ${A} $B it's", ["c # first", "w npm", "m --save", "w cd", 's "$HOME"', "w echo", "m ${A}", "m $B"]],
  ["sql", "select Name from t where a = 'it''s' -- all\nLIMIT 10", ["w select", "w from", "w where", "s 'it''s'", "c -- all", "w LIMIT", "n 10"]],
  ["json", '{"name": "a: b", "n": -12, "on": true}', ['m "name"', 's "a: b"', 'm "n"', "n 12", 'm "on"', "w true"]],
  ["yaml", "# top\nname: don't\nurl: https://a.example/b\nfiles: src/**/*.ts\nsize: 3", ["c # top", "m name", "m url", "m files", "m size", "n 3"]],
  ["toml", 'port = 80 # web\nname = "x"', ["m port", "n 80", "c # web", "m name", 's "x"']],
  ["html", '<!-- a --><p class="x" hidden>He said "hi", it\'s 5</p><script>alert(1)</script>', ["c <!-- a -->", "m <p", "w class", 's "x"', "m >", "m </p", "m >", "m <script", "m >", "m </script", "m >"]],
  ["css", ".a:hover { color: #fff; margin: 4px } /* x", ["w color", "n #fff", "w margin", "n 4px", "c /* x"]],
  ["diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same", ["c --- a/x", "c +++ b/x", "w @@ -1 +1 @@", "m -old", "s +new"]]
];

describe("code in colours", () => {
  test.each(SAMPLES)("%s", (language, text, wanted) => {
    expect(plain(show(text, language))).toBe(text);
    expect(kinds(text, language)).toEqual(wanted);
  });

  test("a word that JavaScript itself knows is no word of a language", () => {
    for (const language of ["constructor", "__proto__", "toString", "Code", ""]) expect(coloured("const a = 1;", language)).toEqual(["const a = 1;"]);
    expect(kinds("constructor toString", "js")).toEqual([]);
  });

  test("tags inside code stay words, in every language", () => {
    const bad = '<script>alert("1")</script><img src=x onerror=alert(1)>';
    for (const [language] of SAMPLES) expect(show(bad, language).replace(/<\/?span(?: class="k-[a-z]")?>/g, ""), language).not.toMatch(/[<>]/);
  });

  test("a text that is made to be slow is not: 40,000 characters", () => {
    for (const [language] of SAMPLES) for (const piece of ['"', "'", "`", '\\"', "/*", "<!--", "'''", "a", " ", "1", "#", "-", "<a", "a=", "$", "${", "\n ", "word 1 'x' "]) {
      const text = piece.repeat(Math.floor(40_000 / piece.length));
      coloured(text.slice(0, 200), language); // the first run also has to read the pattern
      const start = performance.now(), made = coloured(text, language), took = performance.now() - start;
      expect(took, `${language} ${JSON.stringify(piece)}`).toBeLessThan(250);
      expect(plain(String(html`${made}`)) === text, `${language} ${JSON.stringify(piece)}`).toBe(true);
    }
  });

  test("a very long text stays plain", () => {
    expect(coloured(`"${"a".repeat(40_000)}"`, "js")).toHaveLength(1);
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("code in an answer", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const CODE = "Use this:\n\n```ts\n// One line for each person\nexport const letters = people.map((person) => `Dear ${person.name}, the clinic is closed on 25 and 26 December and on 1 January.`).filter((letter) => letter.length > 12);\n```\n\n| Day | Letters |\n| --- | ---: |\n| **Monday** | 12 |\n| Tuesday | `9` |\n\n- In a list:\n\n  ```sh\n  # One more\n  npm run letters --silent && echo \"$HOME/letters/for/the/patients/of/the/clinic/in/the/north/of/the/town.txt is ready for you\"\n  ```";
  const story = (values?: SettingsStandIn["values"]) => {
    const chats = clinic({ settings: new SettingsStandIn({ values: values ?? null }) });
    chats.add(["Write the letters.", CODE], { title: "Letters", provider: "anthropic", model: "claude-opus-5-6" });
    return chats;
  };

  for (const colorScheme of ["dark", "light"] as const) test(`colours, one tick to wrap, and a table for a sheet: ${colorScheme}`, () => withChat(browser, async ({ page, context, trouble }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const block = page.locator(".w-code pre").first(), wide = () => block.evaluate((pre) => pre.scrollWidth > pre.clientWidth);
    // A long line moves in its own frame. The question beside it and the buttons stay where a person sees them.
    expect(await page.locator(".c-scroll").evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    const colour = (kind: string) => page.locator(`.w-code .k-${kind}`).first().evaluate((piece) => getComputedStyle(piece).color);
    expect(new Set([await colour("c"), await colour("w"), await colour("s"), await colour("n")]).size).toBe(4);
    expect(await wide()).toBe(true);
    await picture(page, `code-1440-${colorScheme}`);
    await page.getByRole("checkbox", { name: "Wrap" }).first().check();
    expect(await wide()).toBe(false);
    await picture(page, `code-wrapped-1440-${colorScheme}`);
    await page.getByRole("button", { name: "Copy the table" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Day\tLetters\nMonday\t12\nTuesday\t9");
    await page.getByRole("button", { name: "Copy answer 1" }).click();
    const rich = () => page.evaluate(async () => (await (await navigator.clipboard.read())[0]!.getType("text/html")).text());
    await expect.poll(rich).toContain("<table");
    expect(await rich()).not.toMatch(/Wrap|<button|<svg/);
    expect(trouble).toEqual([]);
  }, { chats: story(), options: { colorScheme } }));

  test("the four choices of a person count, also on a phone", () => withChat(browser, async ({ page }) => {
    const code = page.locator(".w-code code").first();
    expect(await page.getByRole("checkbox", { name: "Wrap" }).first().isChecked()).toBe(true);
    const { size, family } = await code.evaluate((one) => ({ size: getComputedStyle(one).fontSize, family: getComputedStyle(one).fontFamily }));
    expect([size, family.split(",")[0]]).toEqual(["17px", "ui-monospace"]);
    expect(await page.locator(".w-code .k-w").first().evaluate((piece) => getComputedStyle(piece).color)).toBe(await code.evaluate((one) => getComputedStyle(one).color));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await picture(page, "code-390-dark");
  }, { chats: story({ "look.code-colours": false, "look.code-wrap": true, "look.code-size": "large", "look.code-letters": "computer" }), options: { viewport: { width: 390, height: 844 } } }));
});
