import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SettingsStandIn } from "./settingsStandIn.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A whole chat as a file: to read, to print, and for somebody who checks it. */
const box = (page: Page) => page.getByRole("dialog");
const open = async (page: Page) => {
  await page.getByRole("button", { name: "Name, save or remove this chat" }).click();
  await box(page).getByRole("button", { name: "Save it as a file" }).click();
};
const press = (page: Page, name: string | RegExp) => box(page).getByRole("button", { name }).click();
const pro = () => new SettingsStandIn({ values: { "look.depth": "pro" } });
const FINGERPRINT = "ab".repeat(32);
const saved = async (page: Page, name: string | RegExp) => {
  const [file] = await Promise.all([page.waitForEvent("download"), press(page, name)]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
};

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a whole chat as a file", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("as text, and as a page to print, with every question and answer and nothing from outside", () => {
    const chats = clinic(), { view } = chats.add(["What does <b onclick=x> do?", "It makes words **bold**.", "And <i>?", "It leans them."], { title: "Tags of a page" });
    return withChat(browser, async ({ page }) => {
      await open(page);
      expect(await box(page).getByRole("button").locator("strong:visible").allInnerTexts()).toEqual(["Text (Markdown)", "Print or save as PDF", "Save as a Word file"]);
      const text = await saved(page, /^Text/);
      expect(text.name).toBe("Tags of a page.md");
      for (const words of ["# Tags of a page", "What does <b onclick=x> do?", "It makes words **bold**.", "And <i>?", "It leans them."]) expect(text.text).toContain(words);
      await open(page);
      const outside: string[] = [];
      page.on("request", (request) => outside.push(request.url()));
      await press(page, /^Print or save/);
      const whole = box(page).getByRole("article");
      expect(await whole.locator("section").count()).toBe(2);
      expect(await whole.innerText()).toContain("What does <b onclick=x> do?");
      expect(await whole.locator("[onclick], i").count()).toBe(0);
      await picture(page, "save-print-1440-dark");
      await page.emulateMedia({ media: "print" });
      expect(await page.locator(".c-room").isVisible()).toBe(false);
      expect(await box(page).getByRole("button", { name: "Print" }).isVisible()).toBe(false);
      expect(await whole.isVisible()).toBe(true);
      expect(outside).toEqual([]);
    }, { chats, at: `?chat=${view.taskId}` });
  });

  test("with every word for somebody who checks it: AMC says first what stands in the file, then how to check it", () => {
    const chats = clinic({ settings: pro() }), asked: string[] = [];
    chats.instead = (action) => { asked.push(action); return action.endsWith("/page") ? { status: 200, body: { ok: true, data: { text: "<!doctype html>the file", fingerprint: FINGERPRINT, cut: 2, missing: 0 } } } : undefined; };
    return withChat(browser, async ({ page }) => {
      await open(page);
      await picture(page, "save-ways-1440-dark");
      await press(page, /^Every word/);
      expect(await box(page).innerText()).toContain("This file holds every word of the chat in clear. Whoever gets it can read it. Messages after this moment are not in the file.");
      expect(asked.filter((one) => one.endsWith("/page"))).toEqual([]);
      const file = await saved(page, "Save the file");
      expect(file).toEqual({ name: "Holiday opening hours.html", text: "<!doctype html>the file" });
      await box(page).getByText("The file is saved").waitFor();
      expect(await box(page).locator("code").innerText()).toBe(`amc session verify-export "Holiday opening hours.html" --expect-monitor ${FINGERPRINT} --accept-unverifiable-content`);
      expect(await box(page).innerText()).toContain("in 2 places");
      await picture(page, "save-done-1440-dark");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
      await picture(page, "save-done-390-light");
      chats.instead = (action) => (action.endsWith("/page") ? { status: 409, body: { ok: false, code: "NATIVE_SAVE_ENCRYPTED", error: "The rules of this folder keep its record encrypted." } } : undefined);
      await press(page, "Close");
      await open(page);
      await press(page, /^Every word/);
      await press(page, "Save the file");
      await box(page).getByText("AMC saved nothing").waitFor();
      expect(await box(page).innerText()).toContain("The rules of this folder keep its record encrypted.");
    }, { chats });
  });

  test("the signed record is for an owner or an auditor, and is saved in the form that the check takes", () => {
    const record = { schema: "amc.session-export/v1", monitorKeyFingerprint: FINGERPRINT, rows: [{ id: "one" }] }, chats = clinic({ settings: pro() });
    const { view } = [...chats.chats.values()].at(-1)!, instead = (path: string) => (path === `/api/v1/evidence/sessions/${view.sessionId}/export` && { status: 200, body: record });
    return withChat(browser, async ({ page, answers }) => {
      await open(page);
      await press(page, /^The signed record/);
      const file = await saved(page, "Save the record");
      expect(file).toEqual({ name: "Holiday opening hours.json", text: JSON.stringify(record, null, 2) });
      await press(page, "Close");
      answers.me = { userId: "ben", username: "ben", roles: ["OPERATOR"] };
      await page.reload();
      await open(page);
      await press(page, /^The signed record/);
      expect(await box(page).innerText()).toContain("Only an owner or an auditor can save the signed record.");
      expect(await box(page).getByRole("button", { name: "Save the record" }).count()).toBe(0);
    }, { chats, answers: { instead } });
  });

  // unzip checks every entry and its CRC, and the browser reads each XML document separately.
  async function word(page: Page) {
    const [file] = await Promise.all([page.waitForEvent("download"), press(page, /^Save as a Word file/)]);
    const path = await file.path();
    const names = execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).trim().split("\n");
    expect(names.sort()).toEqual(["[Content_Types].xml", "_rels/.rels", "word/_rels/document.xml.rels",
      "word/document.xml", "word/numbering.xml", "word/styles.xml"]);
    const parts = execFileSync("unzip", ["-p", path], { encoding: "utf8" }).split(/(?=<\?xml )/);
    expect(parts).toHaveLength(names.length);
    const roots = await page.evaluate(xml => xml.map(text => {
      const doc = new DOMParser().parseFromString(text, "application/xml");
      return doc.querySelector("parsererror") ? "error" : doc.documentElement.localName;
    }), parts);
    expect([...roots].sort()).toEqual(["Relationships", "Relationships", "Types", "document", "numbering", "styles"]);
    return { name: file.suggestedFilename(), xml: parts[roots.indexOf("document")]!, numbers: parts[roots.indexOf("numbering")]! };
  }

  const headings = Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + " Section " + (i + 1)).join("\n");
  const levels = (xml: string) => [...xml.matchAll(/<w:pStyle w:val="Heading(\d)"\/>/g)].map(hit => Number(hit[1]));

  test("a whole Word chat puts answer headings below the title and the speakers", () => {
    const chats = clinic(), { view } = chats.add(["Earlier question", "Earlier answer", "Outline", headings], { title: "July outline" });
    return withChat(browser, async ({ page }) => {
      await open(page);
      const { name, xml } = await word(page);
      expect(name).toBe("July outline.docx");
      expect(xml).toMatch(/July outline.*Earlier question.*Earlier answer.*Outline.*Section 1.*Section 6/s);
      expect(levels(xml)).toEqual([1, 2, 2, 2, 2, 3, 4, 5, 6, 6, 6]);
    }, { chats, at: "?chat=" + view.taskId });
  });

  const answer = (say: string, check: (xml: string, numbers: string) => void) => {
    const chats = clinic(), { view } = chats.add(["Outline", say]);
    return withChat(browser, async ({ page }) => {
      await page.getByRole("button", { name: "More for answer 1" }).click();
      const { xml, numbers } = await word(page);
      check(xml, numbers);
    }, { chats, at: "?chat=" + view.taskId });
  };

  test("a Word answer keeps the six heading levels", () => answer(headings, xml => {
    expect(levels(xml)).toEqual([1, 2, 3, 4, 5, 6]);
  }));

  test("the Word list starts at three and indents the list inside it", () => answer("3. Three\n   - Inside\n4. Four", (xml, numbers) => {
    expect(numbers).toMatch(/<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"\/><w:lvl w:ilvl="0"><w:start w:val="3"\/><w:numFmt w:val="decimal"/);
    expect(xml).toMatch(/<w:ilvl w:val="0"\/><w:numId w:val="2".*Three.*<w:ilvl w:val="1"\/><w:numId w:val="1".*Inside.*<w:numId w:val="2".*Four/s);
  }));

  test("a second paragraph under a list item stays under its words", () => answer("1. One\n\n   Under one\n\n2. Two", xml => {
    expect(xml.match(/<w:numPr>/g)).toHaveLength(2);
    expect(xml).toMatch(/One.*<w:ind w:left="720"\/>.*Under one.*<w:numPr>.*Two/s);
  }));

  test("a Word table keeps borders and cell alignment", () => answer("| Day | Time |\n| :-: | --: |\n| Mon | Noon |", xml => {
    expect(xml).toMatch(/<w:tblBorders>.*<w:top .*<w:left .*<w:bottom .*<w:right .*<w:insideH .*<w:insideV .*<\/w:tblBorders>/s);
    expect(xml).toMatch(/<w:jc w:val="center"\/>.*Mon.*<w:jc w:val="right"\/>.*Noon/s);
  }));

  test("a table over 63 columns becomes tabbed lines in Word", () => {
    const columns = Array.from({ length: 64 }, (_, i) => "Column " + (i + 1));
    const table = [columns, columns.map(() => "---"), columns.map((_, i) => String(i + 1))].map(row => row.join(" | ")).join("\n");
    return answer(table, xml => {
      expect(xml).not.toContain("<w:tbl>");
      expect(xml.match(/<w:tab\/>/g)).toHaveLength(126);
      expect(xml).toMatch(/Column 1<.*Column 64<.*>64</s);
    });
  });

  test("Word keeps comparison signs and complete letters that XML allows", () => answer("a < b & c\u0001d\ud800e 🌍", xml => {
    expect(xml).toContain("a &#60; b &#38; cde 🌍");
  }));

  test("the power and fraction in a formula stay distinct in Word", () => answer("$$\\frac{x^2}{3}$$", xml => {
    expect(xml).toContain("(x^2)/3");
  }));

  test("code keeps its spaces and breaks in Word", () => answer("```js\nif (a < b) {\n  run();\n}\n```", xml => {
    expect(xml).toContain('<w:pStyle w:val="Code"/>');
    expect(xml).toContain('w:ascii="Courier New"');
    expect(xml).toMatch(/if \(a &#60; b\) \{.*<w:br\/>.*>  run\(\);</s);
    expect(xml).not.toContain("Wrap");
  }));

  test("a letter written in a Markdown block becomes paragraphs in Word", () => answer("```markdown\nDear reader,\n\n**Thank you.**\n```", xml => {
    expect(xml).toMatch(/Dear reader,.*<\/w:p><w:p>.*<w:b\/>.*Thank you\./s);
    expect(xml).not.toMatch(/Show it|Courier New|\*\*/);
  }));

  test("Word keeps the words of a program as plain text", () => {
    const chats = clinic(), program = chats.programs;
    program.enabled = true;
    program.chat.revision = 1;
    program.events.push(
      { cursor: 1, turn: 1, kind: "question", text: "Write a note", recordId: "a".repeat(64) },
      { cursor: 2, turn: 1, kind: "answer", text: "# Title\n\n**Note**", recordId: "b".repeat(64) }
    );
    return withChat(browser, async ({ page }) => {
      await page.getByRole("button", { name: "More for answer 1" }).click();
      const { xml } = await word(page);
      expect(xml).toMatch(/# Title.*<\/w:p><w:p>.*\*\*Note\*\*/s);
      expect(xml).not.toMatch(/<w:b\/>|Heading1/);
    }, { chats, at: "?chat=" + program.chat.taskId });
  });

  test("Word includes the address of each cited page", () => {
    const chats = clinic(), chat = chats.add(["When?", "Monday."], { tools: "web", provider: "openai-responses" });
    const url = "https://clinic.invalid/times";
    chat.events[1] = { ...chat.events[1]!, web: {
      status: "searched", company: "OpenAI", searches: 1, estimated: true, searchCostUsd: 0.01, more: 0,
      listSha256: "a".repeat(64), label: "Read on the web", notice: "AMC kept the list of pages.",
      pages: [{ title: "Clinic times", url, cited: true, citations: [{ block: 0, start: 0, end: 6 }] }]
    } };
    return withChat(browser, async ({ page }) => {
      await page.getByRole("button", { name: "More for answer 1" }).click();
      const { xml } = await word(page);
      expect(xml).toContain("Clinic times");
      expect(xml).toContain(url);
    }, { chats, at: "?chat=" + chat.view.taskId });
  });
});
