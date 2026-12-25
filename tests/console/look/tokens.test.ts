import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";

/** The colours of the new look: the two light blocks are equal, and every word can be read on every plain ground. */
const LOOK = "src/console/assets/look";
const css = readFileSync(`${LOOK}/tokens.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Names = Record<string, string>;
function block(selector: string): Names {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at + selector.length + 2, css.indexOf("}", at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+|color-scheme):\s*([^;]+);/g)].map((row) => [row[1]!, row[2]!.replace(/\s+/g, " ").trim()]));
}

const dark = block(":root");
const light = block("[data-theme=light]");
const auto = block(":root:not([data-theme])");
const paper = block(".paper");

type Rgb = [number, number, number];
/** A colour with its transparency laid over a ground. */
function over(value: string, ground: Rgb = [0, 0, 0]): Rgb {
  const parts = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(value);
  expect(parts, value).not.toBeNull();
  const alpha = Number(parts![4] ?? 1);
  return [1, 2, 3].map((at) => Number(parts![at]) * alpha + ground[at - 1]! * (1 - alpha)) as Rgb;
}
const luminance = (colour: Rgb): number => colour.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0);
export function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe("the names of the new look", () => {
  test("Auto on a light system is the same as Light", () => {
    expect(auto).toEqual(light);
  });

  test("every name that Light sets stands in Dark too, so no colour is missing in one look", () => {
    expect(Object.keys(light).filter((name) => !(name in dark))).toEqual([]);
    expect(dark["color-scheme"]).toBe("dark");
    expect(light["color-scheme"]).toBe("light");
  });

  test("the title bar of the window takes the ground of the look in use (pageTransition.js reads these two)", () => {
    expect(dark["--compass-dark-bg"]).toBe(dark["--ground"]);
    expect(dark["--compass-light-bg"]).toBe(light["--ground"]);
  });

  test.each([["dark", dark], ["light", { ...dark, ...light }], ["paper in the dark look", { ...dark, ...paper }]] as const)("words and edges can be seen: %s", (look, names) => {
    const faint: string[] = [];
    const check = (front: string, back: string, need: number) => {
      const ground = over(names[back]!);
      const ratio = contrast(over(names[front]!, ground), ground);
      if (ratio < need) faint.push(`${front} on ${back}: ${ratio.toFixed(2)}, needs ${need}`);
    };
    // Paper is one white ground. Its fields and its blocks of code are the only other one.
    for (const back of look === "paper in the dark look" ? ["--ground", "--sunk"] : ["--ground", "--solid", "--sunk"]) {
      for (const words of ["--ink", "--ink-2", "--ink-3", "--stop", "--wait", "--code-word", "--code-text", "--code-number", "--code-mark"]) check(words, back, 4.5);
      for (const mark of ["--edge", "--focus"]) check(mark, back, 3);
    }
    check("--ground", "--ink", 4.5); // the marked place in the bar
    check("--on-lume", "--lume", 4.5);
    check("--on-lume", "--lume-hi", 4.5);
    expect(faint).toEqual([]);
  });

  test("the sheets load nothing but files that lie beside them", () => {
    for (const file of readdirSync(LOOK).filter((name) => name.endsWith(".css"))) {
      const text = readFileSync(`${LOOK}/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(text, file).not.toContain("@import");
      for (const [, address] of text.matchAll(/url\(["']?([^"')]+)/g)) {
        expect(address, file).toMatch(/^\.\/fonts\/[\w-]+\.woff2$/);
        expect(readdirSync(`${LOOK}/fonts`), file).toContain(address!.slice("./fonts/".length));
      }
    }
  });
});
