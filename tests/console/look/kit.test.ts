import { globSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ico, word } from "../../../src/console/assets/look/icons.js";
import { address, btn, cmd, face, initials, line, seg } from "../../../src/console/assets/look/kit.js";

/** The shared parts of the new look. Every part returns a result of `html`, so words inside it are escaped. */
describe("where a link may lead", () => {
  test("a page of this console, or an http address", () => {
    for (const good of ["./chat", "./evidence?id=a%20b#row", "./home", "./score.html", "./score.html?a=1", "https://example.org/a", "http://127.0.0.1:4000/"]) {
      expect(address(good)).toBe(good);
    }
  });

  test("everything else is an error of the page, never a link", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,x", "//example.org", "/console/chat",
      "../chat", "./chat.js", ".//example.org", "./../chat", "chat", "", "#", "https:example.org", null, undefined, 3, {}]) {
      expect(() => address(bad as string), String(bad)).toThrow(TypeError);
    }
  });
});

describe("a button", () => {
  test("opens a page as a link, or runs an act as a button", () => {
    expect(String(btn("Connections", { to: "./integrations" }))).toBe('<a class="btn" href="./integrations"><span>Connections</span></a>');
    expect(String(btn("Send", { act: "send", val: "one", go: true }))).toBe(
      '<button type="button" class="btn go" data-act="send" data-val="one"><span>Send</span></button>');
  });

  test("words and values are escaped", () => {
    const text = String(btn('<b>"A"</b>', { act: "x", val: '"><script>' }));
    expect(text).toContain("<span>&lt;b&gt;&quot;A&quot;&lt;/b&gt;</span>");
    expect(text).toContain('data-val="&quot;&gt;&lt;script&gt;"');
  });

  test("zero is a value", () => {
    expect(String(btn("First", { act: "open", val: 0 }))).toContain('data-val="0"');
  });
});

describe("the other parts", () => {
  test("a switch says which choice is in use, in words a screen reader knows", () => {
    const text = String(seg("amc-look", "dark", [["light", "Light"], ["dark", "Dark"]], "Look"));
    expect(text).toContain('role="group" aria-label="Look"');
    expect(text).toContain('data-act="amc-look" data-val="light" aria-pressed="false">Light');
    expect(text).toContain('data-act="amc-look" data-val="dark" aria-pressed="true">Dark');
  });

  test("a line in a menu is a link or an act, with one more sentence when it helps", () => {
    expect(String(line("evidence", "Evidence", { to: "./evidence", text: "What happened" }))).toMatch(
      /^<a href="\.\/evidence"><svg [^]*<\/svg><span><strong>Evidence<\/strong><small>What happened<\/small><\/span><\/a>$/);
    expect(String(line("lock", "Sign out", { act: "amc-out" }))).toMatch(
      /^<button type="button" data-act="amc-out"><svg [^]*<\/svg><span><strong>Sign out<\/strong><\/span><\/button>$/);
  });

  test("a person is shown with initials and always the same tint; without a name with a drawing", () => {
    expect(initials("lena.weber")).toBe("LW");
    expect(initials("bootstrap-admin")).toBe("BA");
    expect(initials("owner")).toBe("O");
    expect(initials("Zoë van der Berg")).toBe("ZB");
    expect(String(face("lena.weber"))).toBe(String(face("lena.weber")));
    expect(String(face("lena.weber"))).toContain(">LW</span>");
    expect(String(face(""))).toContain("<svg");
  });

  test("an unknown icon is a question mark, not an error", () => {
    expect(String(ico("no-such-icon"))).toBe(String(ico("unknown")));
    const files = globSync("src/console/assets/**/*.js"), unknown = String(ico("unknown"));
    const asked = files.flatMap(file => [...readFileSync(file, "utf8").matchAll(/\bico\("([^"]+)"/g)].map(m => `${file}: ${m[1]}`));
    expect(asked.length).toBeGreaterThan(50);
    expect(asked.filter(name => !name.endsWith(": unknown") && String(ico(name.split(": ")[1]!)) === unknown)).toEqual([]);
    expect(String(ico("constructor"))).toBe(String(ico("unknown")));
    expect(String(ico("send", 24))).toMatch(/^<svg class="ico" width="24" height="24" [^>]*aria-hidden="true">/);
  });

  test("the word AMC has a name for people who cannot see it", () => {
    expect(String(word(19))).toContain('role="img" aria-label="AMC"');
  });

  test("a command for the terminal can be copied", () => {
    const text = String(cmd("amc up", "The same in the terminal"));
    expect(text).toContain("<code>amc up</code>");
    expect(text).toContain('data-act="amc-copy" data-val="amc up" aria-label="Copy the command"');
  });
});
