import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

test("radar names remain text in the SVG label, title and data attribute", () => {
  const source = readFileSync("src/dashboard/archive/templates/app.js", "utf8");
  const mount = { innerHTML: "", style: {}, querySelectorAll: () => [] };
  const layerName = 'Quality "A" <review>';
  const view = { document: { getElementById: () => mount }, requestAnimationFrame: vi.fn(),
    DIM_SHORT: {}, scoreColor: () => "#000", data: { latestRun: { layerScores: [{ layerName, avgFinalLevel: 3 }] } } };
  runInNewContext(source.slice(0, source.indexOf("const fmt =")), view);
  runInNewContext(source.slice(source.indexOf("function renderRadar("), source.indexOf("function renderTimeline(")), view);
  runInNewContext("renderRadar(data)", view);
  expect(mount.innerHTML).toContain('data-name="Quality &quot;A&quot; &lt;review&gt;"');
  expect(mount.innerHTML).toContain('dimensions: Quality &quot;A&quot; &lt;review&gt;: 3.0/5"');
  expect(mount.innerHTML).not.toContain("<review>");
});

test("website translations create line breaks and leave missing keys as text", () => {
  const parts = (name: string) => ({ hasAttribute: () => false, getAttribute: () => name, replaceChildren: vi.fn() });
  const hero = parts("heroSimpleH1"), missing = parts("<label>");
  const view = { window: { dispatchEvent: vi.fn() }, CustomEvent,
    document: { documentElement: { setAttribute: vi.fn() }, createElement: (tag: string) => ({ tag }),
      querySelectorAll: (selector: string) => selector === "[data-i18n]" ? [hero, missing] : [] } };
  runInNewContext(readFileSync("website/i18n.js", "utf8"), view);
  runInNewContext('AMC_I18N.setLang("en")', view);
  expect(hero.replaceChildren).toHaveBeenCalledWith("See what your AI agent", { tag: "br" }, "");
  expect(missing.replaceChildren).toHaveBeenCalledWith("<label>");
});
