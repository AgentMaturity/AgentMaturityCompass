import { describe, expect, test } from "vitest";
import { words } from "../../../src/console/assets/look/words.js";

/** What an AI writes becomes a page. It is a stranger's text: it may form words, and it may never act. */
const show = (text: string, options?: { live?: boolean }) => String(words(text, options));

describe("the forms that an AI uses", () => {
  test("paragraphs, lines, headings, rules and quotes", () => {
    expect(show("One\nline\n\nTwo")).toBe("<p>One<br>line</p><p>Two</p>");
    expect(show("## A plan ##\ntext")).toBe('<p class="w-h" data-level="2"><strong>A plan</strong></p><p>text</p>');
    expect(show("a\n\n---\n\nb")).toBe("<p>a</p><hr><p>b</p>");
    expect(show("> said\n> > again\n\nmine")).toBe("<blockquote><p>said</p><blockquote><p>again</p></blockquote></blockquote><p>mine</p>");
  });

  test("bold, italic, struck out and code, also inside each other", () => {
    expect(show("**a *b* c** and ***d*** and _e_ and ~~f~~")).toBe(
      "<p><strong>a <em>b</em> c</strong> and <strong><em>d</em></strong> and <em>e</em> and <s>f</s></p>");
    expect(show("**bold *both***")).toBe("<p><strong>bold <em>both</em></strong></p>");
    expect(show("`a **b**` and ``c ` d``")).toBe("<p><code>a **b**</code> and <code>c ` d</code></p>");
    expect(show("snake_case_name, 2 * 3 * 4, a*b*c, *.js and \\*this\\*")).toBe("<p>snake_case_name, 2 * 3 * 4, a*b*c, *.js and *this*</p>");
    expect(show("**never closed and *this too")).toBe("<p>**never closed and *this too</p>");
  });

  test("lists inside lists, numbers that go on, and boxes to tick", () => {
    expect(show("- a\n  - b\n    more\n- c")).toBe("<ul><li>a<ul><li>b<br>more</li></ul></li><li>c</li></ul>");
    expect(show("3. three\n4. four")).toBe('<ol start="3"><li>three</li><li>four</li></ol>');
    expect(show("1. one\n\n   text of one\n\n2. two")).toBe("<ol><li><p>one</p><p>text of one</p></li><li><p>two</p></li></ol>");
    expect(show("- [ ] open\n- [x] done")).toBe("<ul><li>☐ open</li><li>☑ done</li></ul>");
  });

  test("a table, with sides, a bar inside a cell and a short row", () => {
    expect(show("Here:\n| Day | Letters |\n| :-- | --: |\n| `a|b` | 1\\|2 |\n| Tue |\n\nEnd")).toMatch(/^<p>Here:<\/p><div class="w-sheet">.*<\/div><p>End<\/p>$/s);
    expect(show("| Day | Letters |\n| :-- | --: |\n| `a|b` | 1\\|2 |\n| Tue |\n")).toContain('<div class="w-table" tabindex="0" role="region" aria-label="Table"><table>'
      + '<thead><tr><th>Day</th><th class="w-right">Letters</th></tr></thead>'
      + '<tbody><tr><td><code>a|b</code></td><td class="w-right">1|2</td></tr><tr><td>Tue</td><td class="w-right"></td></tr></tbody></table></div><button');
    expect(show("a | b is no table")).toBe("<p>a | b is no table</p>");
  });

  test("a table is copied for a sheet: tabs between the cells, words without their marks, every row as long as the head", () => {
    expect(show("| **Day** | A [link](https://example.com) |\n| - | - |\n| a & \"b\" <c><br>d | `x|y` |\n| Tue |"))
      .toContain('data-act="amc-copy" data-val="Day\tA link (example.com)\na &amp; &quot;b&quot; &lt;c&gt; d\tx|y\nTue\t" aria-label="Copy the table"');
  });

  test("a block of code keeps every sign, and its button copies it whole", () => {
    const text = show("```js\nconst a = `x`;\n\n  **no**\n```\nafter");
    expect(text).toContain('<pre tabindex="0"><code><span class="k-w">const</span> a = <span class="k-s">`x`</span>;\n\n  **no**</code></pre>');
    expect(text).toContain('data-act="amc-copy" data-val="const a = `x`;\n\n  **no**" aria-label="Copy the code"');
    expect(text).toContain("<span>js</span>");
    expect(text).toMatch(/<p>after<\/p>$/);
    expect(show("- item\n  ~~~\n  code\n  ~~~")).toMatch(/^<ul><li>item<div class="w-code">/);
  });
});

describe("a stranger's text never acts", () => {
  test("a link leads to an http address only, says where, and gives the other side nothing", () => {
    expect(show("[the guide](https://example.com/a?b=1&c)")).toBe('<p><a href="https://example.com/a?b=1&amp;c" target="_blank" rel="noopener noreferrer">the guide</a>'
      + '<span class="w-at"> (example.com)</span></p>');
    expect(show("See https://example.com/x. Or <https://example.com>")).toBe('<p>See <a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>. '
      + 'Or <a href="https://example.com/" target="_blank" rel="noopener noreferrer">https://example.com</a></p>');
    // The words of a link may name another place than the one it leads to.
    expect(show("[https://bank.example](https://bank.example@evil.example/)")).toContain('<span class="w-at"> (evil.example)</span>');
    expect(show("[wiki](https://en.wikipedia.org/wiki/A_(b))")).toContain('href="https://en.wikipedia.org/wiki/A_(b)"');
  });

  test.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<b>", "file:///etc/passwd", "./approvals", "//evil.example", "vbscript:x"])(
    "%s stays words", (address) => expect(show(`[press](${address})`)).not.toMatch(/<a |href/));

  test("a picture is never loaded: its address stands there as text", () => {
    const text = show("![a cat](https://example.com/cat.png?who=sam)");
    expect(text).toBe('<p>a cat <code>https://example.com/cat.png?who=sam</code></p>');
  });

  test("tags are words, in every place where words can stand", () => {
    const bad = '<img src=x onerror=alert(1)><script>alert(1)</script>"\' onclick="x';
    for (const text of [bad, `# ${bad}`, `- ${bad}`, `> ${bad}`, `**${bad}**`, `[${bad}](https://example.com)`, `\`${bad}\``, `\`\`\`${bad}\n${bad}\n\`\`\``,
      `| ${bad} |\n| --- |\n| ${bad} |`, `![${bad}](${bad})`, `[x](https://example.com/"onclick="x)`]) {
      const made = show(text).replace(/"[^"]*"/g, '""'); // between the quotes stand values, and a value cannot act
      expect(made).not.toMatch(/<(?:img|script)|<[^>]*\son[a-z]+=/i);
    }
    expect(show("one<br>two<br/>three")).toBe("<p>one<br>two<br>three</p>");
  });
});

describe("while the words still arrive", () => {
  const live = (text: string) => show(text, { live: true });

  test("a half form looks like the whole one, so nothing jumps", () => {
    expect(live("a **bold wor")).toBe("<p>a <strong>bold wor</strong></p>");
    expect(live("a **")).toBe("<p>a </p>");
    expect(live("a `code")).toBe("<p>a <code>code</code></p>");
    for (const half of ["see [the guide", "see [the guide]", "see [the guide](", "see [the guide](https://exam"]) expect(live(half)).toBe("<p>see the guide</p>");
    expect(live("see ![a cat](https://exam")).toBe("<p>see a cat</p>");
  });

  test("a table shows when its form is clear, and grows from there", () => {
    for (const half of ["Here:\n\n|", "Here:\n\n| Day | Let", "Here:\n\n| Day |\n|", "Here:\n\n| Day |\n| --"]) expect(live(half)).toBe("<p>Here:</p>");
    expect(live("| Day |\n| --- |")).toContain("<th>Day</th>");
    expect(live("| Day |\n| --- |")).not.toContain("Copy the table");
    expect(live("| Day |\n| --- |\n| Mon |\n\nx")).toContain("Copy the table");
    expect(live("| Day |\n| --- |\n| Mon")).toContain("<td>Mon</td>");
  });

  test("a mark at the start of a line waits for its words", () => {
    for (const half of ["#", "##", "-", "1.", "`", "``", ">", "--"]) expect(live(`a\n\n${half}`)).toBe("<p>a</p>");
    // Code gets its colours when it is whole, and is one block all the time, because grow() counts them.
    expect(live("```js\nlet a")).toContain('<pre tabindex="0"><code>let a</code></pre>');
    expect(live("```js\nlet a\n```\n")).toContain('<span class="k-w">let</span>');
    expect(show("```js\nlet a")).toContain('<span class="k-w">let</span>');
    expect(live("```js\nlet a\n```")).toMatch(/^<div class="w-code">(?:(?!<div).)*<div class="w-head">.*<\/pre><\/div>$/s);
  });
});

describe("a long text", () => {
  const quick = (text: string, options?: { live?: boolean }) => {
    const start = performance.now();
    show(text, options);
    return performance.now() - start;
  };
  const KB200 = 200_000;

  test("200 KB of anything takes less than two seconds, also when it is made to be slow", () => {
    for (const piece of ["word and ", "**a ", "*a _b ~~c ", "[a", "[a](", "`", "`a ``b ", "![x](", "|", "| a ", "- ", "> ", "  - a\n", "\\", "<", "https://", "a\n", "1. ", "#", "**a** *b* `c` [d](https://e.example) "]) {
      const text = piece.repeat(Math.ceil(KB200 / piece.length));
      for (const options of [{ live: false }, { live: true }]) expect(quick(text, options), JSON.stringify(piece)).toBeLessThan(2000);
    }
    const long = (sign: string) => sign.repeat(KB200);
    for (const text of [`https://a${long(".")}x`, `[a](b ${long(" ")}x`, `\` ${long("a")}\``, `# ${long(" ")}x`, `# ${long("#")}x`, `\`\`\`${long(" ")}\``,
      `a|b\n---${long(" ")}x`, `*${long(" ")}x`, `${"[a](".repeat(50_000)})x`, `- ${long(" ")}x`, `${long("\n")}x`, `- a${long("\n")}  b`]) {
      for (const options of [{ live: false }, { live: true }]) expect(quick(text, options), JSON.stringify(text.slice(0, 12))).toBeLessThan(2000);
    }
  });

  test("a table with 1,000 rows stands there whole", () => {
    const made = show(`| n | m |\n| - | - |\n${Array.from({ length: 1000 }, (_, at) => `| ${at} | **x** |`).join("\n")}`);
    expect(made.match(/<tr>/g)).toHaveLength(1001);
  });

  test("lists and quotes in each other, thousands deep, do not break the page", () => {
    expect(() => show(`${"> ".repeat(5000)}x`)).not.toThrow();
    expect(() => show(Array.from({ length: 1000 }, (_, at) => `${" ".repeat(at * 2)}- x`).join("\n"))).not.toThrow();
  });
});

test.each([
  ["Mermaid", "A --> B", true, false, true], ["mermaid", "  ", true, false, false],
  ["mermaid", "A --> B", false, false, false], ["mermaid", "A --> B", true, true, false],
  ["text", "A --> B", true, false, false]
] as const)("Draw it for %s with %s, closed %s and live %s", (language, body, closed, live, offered) => {
  const block = ["```" + language, body, closed ? "```" : ""].join("\n");
  expect(String(words(block, { draws: true, live })).includes('data-act="draw-it"')).toBe(offered);
  expect(show(block)).not.toContain("draw-it");
});
