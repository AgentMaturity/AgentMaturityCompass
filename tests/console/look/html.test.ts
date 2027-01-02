import { describe, expect, test } from "vitest";
import { fill, html } from "../../../src/console/assets/look/html.js";

/** The one way to write HTML on a page of the new look: a value is escaped unless `html` itself made it. */
const nasty = `<img src=x onerror="alert('1')">&`;

describe("html", () => {
  test("a value is escaped, in text and between double quotes", () => {
    expect(String(html`<p title="${nasty}">${nasty}</p>`)).toBe(
      "<p title=\"&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;\">"
      + "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;</p>");
  });

  test("a result of html stays as it is, however deep it stands", () => {
    const name = html`<b>${"Lena & Co"}</b>`;
    expect(String(html`<ul>${[html`<li>${name}</li>`, [html`<li>${"<two>"}</li>`]]}</ul>`))
      .toBe("<ul><li><b>Lena &amp; Co</b></li><li>&lt;two&gt;</li></ul>");
  });

  test("a list of plain words is joined, and every word is escaped", () => {
    expect(String(html`<p>${["<a>", "b"]}</p>`)).toBe("<p>&lt;a&gt;b</p>");
  });

  test("null, undefined and false give nothing; zero, true and an empty text are what they are", () => {
    expect(String(html`[${null}${undefined}${false}]`)).toBe("[]");
    expect(String(html`[${0}|${true}|${""}]`)).toBe("[0|true|]");
  });

  test("nothing that came as data can pass for a result of html", () => {
    const real = html`<b>x</b>`;
    const copies: unknown[] = [
      JSON.parse('{"html":"<img onerror=1>","text":"<img onerror=1>","toString":"<img onerror=1>"}'),
      { ...real }, Object.create(real), { toString: () => "<img onerror=1>" }
    ];
    for (const copy of copies) {
      let shown = "";
      // An object without a usable toString cannot be shown at all: that is an error of the page, never markup.
      try { shown = String(html`${copy}`); } catch (error) { expect(error).toBeInstanceOf(TypeError); }
      expect(shown).not.toContain("<");
    }
  });
});

describe("fill", () => {
  test("puts a result of html into an element, and takes nothing else", () => {
    const box = { innerHTML: "before" };
    fill(box as unknown as Element, html`<p>${"<b>"}</p>`);
    expect(box.innerHTML).toBe("<p>&lt;b&gt;</p>");
    for (const wrong of ["<p>text</p>", null, undefined, 3, { innerHTML: "<p>" }, [html`<p></p>`]]) {
      expect(() => fill(box as unknown as Element, wrong as never)).toThrow(TypeError);
    }
    expect(box.innerHTML).toBe("<p>&lt;b&gt;</p>");
  });
});
