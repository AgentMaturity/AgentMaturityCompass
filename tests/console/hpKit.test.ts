import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { clip, fill, pct, short, visible, words } from "../../src/console/assets/hpKit.js";

/** The pure helpers of the HP-47 console pages, and the seven pages' place in the menu. */
const PAGES = { evolve: "Agent evolution", harness: "Harness record", rewind: "File rewind", signatures: "Signatures", validation: "Validation packages",
  monitoring: "Monitoring", memory: "Held memory" } as const;

describe("hpKit text helpers", () => {
  test("visible writes out bidi overrides, isolates and control characters, and keeps tab, newline and markup as text", () => {
    expect(visible("a‮evil‬ b⁦c⁩ \u0007\u0000\u009B")).toBe("a[U+202E]evil[U+202C] b[U+2066]c[U+2069] [U+0007][U+0000][U+009B]");
    expect(visible("line\tone\nline two <img src=x onerror=alert(1)>")).toBe("line\tone\nline two <img src=x onerror=alert(1)>");
    expect(visible(null)).toBe("");
    expect(visible(42)).toBe("42");
  });

  test("clip cuts with an ellipsis only when the text is longer", () => {
    expect(clip("Promote or roll back", 20)).toBe("Promote or roll back");
    expect(clip("Remove (the session created it)", 12)).toBe("Remove (the…");
  });

  test("short, words and pct", () => {
    expect(short(`sha256:${"ab".repeat(32)}`)).toBe("abababababab…");
    expect(short("tiny")).toBe("tiny");
    expect(short(undefined)).toBe("none");
    expect(words("verifyOnStop")).toBe("Verify on stop");
    expect(words("persona_repeated")).toBe("Persona repeated");
    expect(pct(0.256)).toBe("26%");
    expect(pct(null)).toBe("none");
  });

  test("fill leaves out null, undefined and false, so no page prints the word null", () => {
    const got: unknown[] = [];
    const node = { replaceChildren: (...children: unknown[]) => { got.push(...children); } };
    expect(fill(node as never, "a", null, [undefined, "b", false], "c")).toBe(node);
    expect(got).toEqual(["a", "b", "c"]);
  });
});

describe("the seven HP-47 pages", () => {
  test("each page has its title and heading, loads its own module, and every page's menu links all seven", () => {
    for (const [page, title] of Object.entries(PAGES)) {
      const html = readFileSync(`src/console/pages/${page}.html`, "utf8");
      if (page === "memory" || page === "signatures") {
        expect(html).toContain(`<body data-look="new" data-page="${page}">`);
        expect(html).toContain(`<title>${title} · AMC</title>`);
        if (page === "memory") expect(html).toContain("<h2>Held memory</h2>");
        else expect(html).toContain('href="./assets/look/tool.css"'); // tool.test.ts checks the rendered heading.
        expect(html).toContain(`<script type="module" src="./assets/${page}.js">`);
        const menu = readFileSync("src/console/assets/toolboxPages.js", "utf8");
        for (const other of Object.keys(PAGES)) expect(menu).toContain('"' + other + '"');
        continue;
      }
      expect(html).toContain(`<title>${title} · AMC</title>`);
      expect(html).toContain(`<h2>${title}</h2>`);
      expect(html).toContain(`<script type="module" src="./assets/${page}.js?v=`);
      for (const other of Object.keys(PAGES)) expect(html).toContain(`<a href="./${other}" title=`);
    }
  });

  test("the page modules render record values through fill and textContent, never as markup", () => {
    for (const page of Object.keys(PAGES)) {
      const source = readFileSync(`src/console/assets/${page}.js`, "utf8");
      expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|\.replaceChildren\(/);
    }
  });
});
