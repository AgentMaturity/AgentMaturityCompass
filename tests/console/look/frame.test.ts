import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { bookmark } from "../../../src/console/assets/look/boxes.js";
import { BUSY_MAC, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

/** The one entry for every page of the new look: start({ … }) in assets/look/frame.js. */
test("the entry is explained at the top of its file in at most 25 lines, and every part of it is named there", () => {
  const source = readFileSync("src/console/assets/look/frame.js", "utf8");
  const lines = source.split("\n");
  const comment = lines.slice(0, lines.findIndex((line) => !line.startsWith("//")));
  expect(comment.length).toBeGreaterThan(5);
  expect(comment.length).toBeLessThanOrEqual(25);
  const entry = lines.find((line) => line.startsWith("export async function start("))!;
  for (const part of ["page", "title", "place", "load", "render", "acts", "mount"]) {
    expect(entry).toMatch(new RegExp(`\\b${part}\\b`));
    expect(comment.join("\n")).toMatch(new RegExp(`^// {3}${part} `, "m"));
  }
});

/** A page made for this test. It writes down what the frame calls, and in which order. */
const PROBE = `
import { start } from "./look/frame.js";
import { fill, html } from "./look/html.js";
import { btn } from "./look/kit.js";
import { apiGet } from "./api.js";
const log = (window.log = []);
window.part = (id, text) => fill(document.getElementById(id), html\`\${text}\`);
start({
  page: "probe", title: "Probe", place: "agents",
  async load({ me }) {
    log.push("load for " + me.username);
    const answer = await fetch("./probe-data");
    if (!answer.ok) throw Object.assign(new Error("internal server error"), { status: answer.status });
    return { count: 1 };
  },
  render(state) {
    log.push("render " + state.count);
    return html\`<h1>Probe</h1><p id="count">\${state.count}</p>\${state.told && html\`<p data-result>\${state.told}</p>\`}
      \${state.alert && html\`<p data-result role="alert">\${state.alert}</p>\`}
      \${state.kept && html\`<p data-result>Kept: <bdi data-named>\${state.kept}</bdi></p>\`}
      \${state.picks && html\`<select id="pick"><option>A</option><option\${state.picks === "other" && html\` selected\`}>B</option>
        \${state.picks !== "fewer" && html\`<option>C</option>\`}</select>
        <select id="place">\${(state.places ?? []).map((name, at) => html\`<option value="\${at}" data-named>\${name}</option>\`)}</select>
        <select id="saved" data-setting="saved"><option>A</option><option>B</option></select>\`}
      <input id="name"><textarea id="long" rows="4"></textarea><details id="part"><summary>A part</summary>Its words</details>
      \${btn("One more", { act: "more", val: "a" })}\${btn("One more", { act: "more", val: "b" })}
      \${btn("Ask", { act: "ask" })}\${btn("Break", { act: "break" })}\${btn("Slow", { act: "slow" })}\${btn("Read", { act: "read" })}
      <form data-act="keep" data-val="7"><input aria-label="Word"><button>Keep</button></form><div style="height:1600px"></div>\`;
  },
  acts: {
    more(value, button, api) { log.push("more " + value + " " + button.tagName); api.draw({ count: api.state.count + 1 }); },
    ask(_, button, api) { api.ask("Really?", "It cannot be taken back.", html\`\${btn("Do it", { act: "more", val: "box" })}\${btn("Not now", { act: "amc-shut" })}\`); },
    break() { throw new Error("The folder is full. Delete something, then try again."); },
    read: () => apiGet("/probe-late"),
    async slow() { log.push("slow"); await new Promise((done) => { window.finish = done; }); },
    keep(value, form) { log.push("keep " + value + " " + form.tagName); }
  },
  mount(main, api) { window.api = api; log.push("mount in " + main.tagName); return () => log.push("clean up"); }
});`;
const page = readFileSync("src/console/pages/chat.html", "utf8").replaceAll('"chat"', '"probe"').replace("./assets/chat.js", "./assets/probe.js");
const files = { "/console/probe": { type: "text/html; charset=utf-8", text: page }, "/console/assets/probe.js": { type: "text/javascript; charset=utf-8", text: PROBE } };

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("start()", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const probe = (run: (look: Look) => Promise<void>, first: Partial<Answers> = {}) =>
    withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/probe`);
      await run(look);
    }, {}, { files, instead: (path) => path === "/console/probe-data" && { status: 200, body: {} }, ...first });
  const log = ({ page: at }: Look) => at.evaluate(() => (window as unknown as { log: string[] }).log);
  const button = (look: Look, name: string) => look.page.getByRole("button", { name, exact: true });
  /** The page again, while its names are covered. */
  const covered = async (at: Page) => {
    await at.evaluate(() => { localStorage.setItem("amc-cover", String(Date.now() + 3_600_000)); });
    await at.reload();
    await at.locator("#count").waitFor();
  };

  test("the demo has one strip across redraws and one terminal step", () => probe(async look => {
    const strip = look.page.locator("#roleGateNote");
    await button(look, "One more").first().click();
    expect(await strip.count()).toBe(1);
    expect(await strip.innerText()).toContain("You are looking at an example. Made-up data. No AI ran.");
    await button(look, "Use AMC for real").click();
    const box = look.page.getByRole("dialog");
    expect(await box.locator("code").innerText()).toBe("amc");
    await look.page.keyboard.press("Escape");
    expect(await box.count()).toBe(0);
  }, { me: { userId: "local-demo", username: "demo", roles: ["VIEWER"] } }));

  test("the ground reaches the bottom even below the window", () => probe(async ({ page: at }) => {
    await at.locator(".world.rise #count").waitFor();
    const bounds = await at.evaluate(() => [".world", ".sky", ".field"].map(name =>
      document.querySelector(name)!.getBoundingClientRect().bottom));
    expect(bounds[0]).toBeGreaterThan(await at.evaluate(() => innerHeight));
    expect(bounds[1]).toBeCloseTo(bounds[0]!, 0);
    expect(bounds[2]).toBeCloseTo(bounds[0]!, 0);
  }));

  test("asks who is here, loads, draws and mounts, once each, and names the window", () => probe(async (look) => {
    await button(look, "Slow").waitFor(); // the heading stands there already while the page loads
    expect(await log(look)).toEqual(["load for owner", "render 1", "mount in MAIN"]);
    expect(await look.page.title()).toBe("Probe · AMC");
    expect(await look.page.locator(".nav [aria-current=page]").textContent()).toBe("Agents");
    expect(look.trouble).toEqual([]);
  }));

  test("the frame changes itself without drawing the page again", () => probe(async (look) => {
    await button(look, "Slow").waitFor();
    await button(look, "You and your settings").click();
    await button(look, "Light").click();
    await button(look, "Pro").click();
    await look.page.keyboard.press("Escape");
    await look.page.keyboard.press("Control+k");
    await look.page.keyboard.press("Escape");
    await look.page.evaluate(() => (window as unknown as { api: { toast: (text: string) => void } }).api.toast("Kept."));
    expect(await look.page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.depth])).toEqual(["light", "pro"]);
    expect(await log(look)).toEqual(["load for owner", "render 1", "mount in MAIN"]);
  }));

  test("a choice that the account cannot keep goes back, on its button and on the page, and the reason stays to be read", () => probe(async (look) => {
    const { page: at, answers } = look, pressed = () => at.locator("[data-act=amc-look][aria-pressed=true]").innerText(), before = await at.evaluate(() => document.documentElement.dataset.theme);
    await button(look, "You and your settings").click();
    const usual = await pressed();
    answers.chat.settings.refusal = { status: 409, code: "NOT_SAVED", error: "AMC could not save this." };
    await button(look, usual === "Light" ? "Dark" : "Light").click();
    await at.locator("#toast").getByText("AMC could not save this.").waitFor();
    expect([await pressed(), await at.evaluate(() => document.documentElement.dataset.theme), answers.chat.settings.values]).toEqual([usual, before, null]);
    await button(look, usual === "Light" ? "Dark" : "Light").click();
    await expect.poll(() => answers.chat.settings.values).toEqual({ "look.theme": usual === "Light" ? "dark" : "light" });
  }));

  test("a drawing keeps typed words, the caret, opened parts, the focus and the place on the page, and cleans up first", () => probe(async (look) => {
    await look.page.locator("#name").fill("Lena <b>");
    await look.page.locator("#long").fill("One\\nTwo");
    await look.page.evaluate(() => { (document.getElementById("long") as HTMLTextAreaElement).setSelectionRange(1, 3); });
    await look.page.locator("#part summary").click();
    await button(look, "One more").nth(1).focus();
    await look.page.evaluate(() => scrollTo(0, 300));
    await look.page.keyboard.press("Enter");
    expect(await log(look)).toEqual(["load for owner", "render 1", "mount in MAIN", "more b BUTTON", "clean up", "render 2", "mount in MAIN"]);
    expect(await look.page.evaluate(() => {
      const long = document.getElementById("long") as HTMLTextAreaElement;
      return [(document.getElementById("name") as HTMLInputElement).value, long.value, long.selectionStart, long.selectionEnd, (document.activeElement as HTMLElement).dataset.val, scrollY,
        (document.getElementById("part") as HTMLDetailsElement).open];
    })).toEqual(["Lena <b>", "One\\nTwo", 1, 3, "b", 300, true]);
  }));

  test("a choice stays until the page selects another option or removes it, and settings show the saved value", () => probe(async ({ page: at }) => {
    await at.locator("#count").waitFor();
    const draw = (picks: string, places: string[] = []) => at.evaluate(change => {
      (window as unknown as { api: { draw: (state: object) => void } }).api.draw(change);
    }, { picks, places });
    const choice = at.locator("#pick"), saved = at.locator("#saved");
    await draw("all");
    await choice.selectOption("C");
    await saved.selectOption("B");
    await draw("all");
    expect(await choice.inputValue()).toBe("C");
    expect(await saved.inputValue()).toBe("A");
    await draw("fewer");
    expect(await choice.inputValue()).toBe("A");
    await draw("all");
    await choice.selectOption("C");
    await draw("other");
    expect(await choice.inputValue()).toBe("B");
  }));

  // Where the values are places in a list, a place can name something else after a change.
  test.each(["shown", "covered"])("a choice in a list of places stays only while the place names the same, with names %s", (names) => probe(async ({ page: at }) => {
    await (names === "covered" ? covered(at) : at.locator("#count").waitFor());
    const draw = (places: string[]) => at.evaluate((change) => (window as unknown as { api: { draw: (patch: object) => void } }).api.draw({ picks: "all", places: change }), places);
    await draw(["One", "Two", "Three"]);
    await at.locator("#place").selectOption("2");
    await draw(["One", "Two", "Three"]);
    expect(await at.locator("#place").inputValue()).toBe("2");
    await draw(["One", "Two", "Four"]);
    expect(await at.locator("#place").inputValue()).toBe("0");
  }));

  test("one part can change alone: the field in which a person writes stays the same field", () => probe(async (look) => {
    await look.page.locator("#long").fill("half a sen");
    expect(await look.page.evaluate(() => {
      const [long, count] = [document.getElementById("long") as HTMLTextAreaElement, document.getElementById("count")!];
      long.setSelectionRange(4, 6);
      (window as unknown as { part: (id: string, text: string) => void }).part("count", "<i>9</i>");
      return [count.textContent, document.getElementById("long") === long, document.activeElement === long, long.value, long.selectionStart, long.selectionEnd];
    })).toEqual(["<i>9</i>", true, true, "half a sen", 4, 6]);
    expect(await log(look)).toHaveLength(3);
  }));

  test("a result is read aloud once, and comes into view", () => probe(async (look) => {
    await button(look, "Slow").waitFor();
    const told = (patch: object) => look.page.evaluate((change) => (window as unknown as { api: { draw: (patch: object) => void } }).api.draw(change), patch);
    await told({ told: "Three letters are on their way." });
    await expect.poll(() => look.page.locator("#live").innerText()).toBe("Three letters are on their way.");
    await look.page.evaluate(() => { document.getElementById("live")!.textContent = ""; });
    await told({ count: 5 });
    await look.page.waitForTimeout(200);
    expect(await look.page.locator("#live").innerText()).toBe("");
  }));

  test("a result with a covered name is read aloud as it stands on the page, and once", () => probe(async ({ page: at }) => {
    await covered(at);
    const draw = (patch: object) => at.evaluate((change) => (window as unknown as { api: { draw: (patch: object) => void } }).api.draw(change), patch);
    await draw({ kept: "Westfield" });
    await expect.poll(() => at.locator("#live").textContent()).toBe("Kept: [name]");
    await at.evaluate(() => { document.getElementById("live")!.textContent = ""; });
    await draw({ count: 5 });
    await at.waitForTimeout(200);
    expect(await at.locator("#live").textContent()).toBe("");
    await draw({ kept: "Eastfield" }); // another result that reads the same while its name is covered
    await expect.poll(() => at.locator("#live").textContent()).toBe("Kept: [name]");
  }));

  test("a live result is not repeated in the shared voice", () => probe(async (look) => {
    await button(look, "Slow").waitFor();
    await look.page.evaluate(() => {
      const api = (window as unknown as { api: { draw: (patch: object) => void } }).api;
      api.draw({ alert: "The change failed." });
    });
    expect(await look.page.getByRole("alert").innerText()).toBe("The change failed.");
    await look.page.waitForTimeout(200);
    expect(await look.page.locator("#live").innerText()).toBe("");
  }));

  test("an act that fails says why in words that stay until they are closed, and the page goes on", () => probe(async (look) => {
    await button(look, "Break").click();
    const note = look.page.locator("#toast");
    await expect.poll(() => note.innerText()).toContain("The folder is full. Delete something, then try again.");
    await expect.poll(() => look.page.locator("#live").innerText()).toContain("The folder is full.");
    await look.page.waitForTimeout(4_500);
    expect(await note.isVisible()).toBe(true);
    await button(look, "Close").click();
    expect(await note.isVisible()).toBe(false);
    await button(look, "One more").first().click();
    expect((await log(look)).at(-2)).toBe("render 2");
    expect(look.trouble).toEqual([expect.stringContaining("The folder is full.")]);
  }));

  test("a session that ends while the page is open is said once, by the notice that every page of AMC has", () => probe(async (look) => {
    await button(look, "Read").click();
    await look.page.getByText("You are signed out.").waitFor();
    expect(await look.page.locator("#toast").isVisible()).toBe(false);
    expect(await look.page.getByRole("heading", { name: "Probe" }).isVisible()).toBe(true); // what the person had stays
  }, { instead: (path) => (path === "/probe-late" ? { status: 401, body: { error: "missing or invalid token" } } : path === "/console/probe-data" && { status: 200, body: {} }) }));

  test("a second press waits for the end of the first; a form acts when it is sent", () => probe(async (look) => {
    const slow = button(look, "Slow");
    await slow.click();
    await slow.click();
    expect((await log(look)).filter((line) => line === "slow")).toHaveLength(1);
    expect(await slow.getAttribute("aria-busy")).toBe("true");
    await look.page.evaluate(() => (window as unknown as { finish: () => void }).finish());
    await expect.poll(() => slow.getAttribute("aria-busy")).toBeNull();
    await slow.click();
    expect((await log(look)).filter((line) => line === "slow")).toHaveLength(2);
    await button(look, "Keep").click();
    expect((await log(look)).at(-1)).toBe("keep 7 FORM");
    expect(new URL(look.page.url()).pathname).toBe("/console/probe");
  }));

  test("a question is read first, closes with Esc, beside it and by its button, and gives the focus back", () => probe(async (look) => {
    const opener = button(look, "Ask");
    const box = look.page.getByRole("dialog", { name: "Really?" });
    const focused = () => look.page.evaluate(() => document.activeElement?.textContent);
    for (const close of [() => look.page.keyboard.press("Escape"), () => look.page.mouse.click(5, 450), () => button(look, "Not now").click()]) {
      await opener.click();
      expect(await focused()).toBe("Really?");
      await close();
      await box.waitFor({ state: "hidden" });
      await expect.poll(focused).toBe("Ask");
    }
    // The page is drawn again behind the open box: the new button with the same work gets the focus.
    await opener.click();
    await button(look, "Do it").click();
    await look.page.keyboard.press("Escape");
    await expect.poll(focused).toBe("Ask");
    expect((await log(look)).filter((line) => line.startsWith("more"))).toEqual(["more box BUTTON"]);
  }));

  test("a box skips disabled controls and returns to main if the opener disappeared", () => probe(async (look) => {
    await button(look, "Ask").focus();
    await look.page.evaluate(`Promise.all(["boxes", "html"].map(name => import("./assets/look/" + name + ".js"))).then(([{show}, {html}]) => {
      const opener = document.activeElement;
      show(html(['<button disabled>Wait</button><select aria-label="Choice"><option>A</option></select>']), { label: "Pick" });
      opener.remove();
    })`);
    expect(await look.page.evaluate(() => document.activeElement?.tagName)).toBe("SELECT");
    await look.page.keyboard.press("Escape");
    await expect.poll(() => look.page.evaluate(() => document.activeElement?.id)).toBe("main");
  }));

  test("a closed box holds nothing: what a person typed there is gone from the page", () => probe(async (look) => {
    const typed = () => look.page.evaluate(`document.querySelector("#pop input")?.value`);
    await look.page.evaluate(`Promise.all(["boxes", "html"].map((name) => import("./assets/look/" + name + ".js"))).then(([{ show, shut }, { html }]) => {
      Object.assign(window, { open: (id) => show(html(['<input id="', '">'], id), { label: id }), shut });
      window.open("first");
    })`);
    await look.page.keyboard.type("made up");
    expect(await typed()).toBe("made up");
    await look.page.keyboard.press("Escape");
    await expect.poll(typed).toBeUndefined();
    // One box right after the other: the end of the first does not empty the second.
    await look.page.evaluate(`open("first"); shut(); open("second")`);
    await look.page.keyboard.type("next");
    expect(await typed()).toBe("next");
  }));

  test("a control is found again among those that can be seen: a hidden twin does not get the focus", () => probe(async (look) => {
    // As text, because the test runner rewrites an import() that stands in a function.
    const found = await look.page.evaluate(`import("./assets/look/boxes.js").then(({ bookmark }) => {
      const place = document.querySelector(".page"), twin = '<button data-act="keep" data-val="9">';
      place.innerHTML = twin + "Seen</button>";
      const again = bookmark(place.firstElementChild);
      place.innerHTML = "<p hidden>" + twin + "Hidden</button></p>" + twin + "Seen</button>";
      return again()?.textContent;
    })`);
    expect(found).toBe("Seen");
  }));

  test("a press brings the focus to its button, also in Safari and with a screen reader", () => probe(async (look) => {
    const focused = () => look.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
    // A screen reader presses without a mouse and without a key.
    await button(look, "Ask").evaluate((element: HTMLButtonElement) => element.click());
    await look.page.keyboard.press("Escape");
    await expect.poll(focused).toBe("Ask");
    // Safari gives a button no focus when a mouse presses it. The frame has to care for that.
    await button(look, "Keep").click();
    expect(await focused()).toBe("Keep");
    // Enter in a field presses the button of its form too. There the person goes on writing.
    await look.page.getByRole("textbox", { name: "Word" }).press("Enter");
    expect((await log(look)).filter((line) => line === "keep 7 FORM")).toHaveLength(2);
    expect(await focused()).toBe("Word");
  }));

  test("a page that cannot load says why and offers to try again", async () => {
    let ready = false;
    await probe(async (look) => {
      await look.page.getByRole("heading", { name: "This page could not be opened." }).waitFor();
      expect(await look.page.locator(".trouble p").innerText()).toContain("AMC Studio hit a problem it did not expect");
      ready = true;
      await button(look, "Try again").click();
      await look.page.getByRole("heading", { name: "Probe", exact: true }).waitFor();
      expect(await look.page.locator("#count").innerText()).toBe("1");
    }, { instead: (path) => path === "/console/probe-data" && { status: ready ? 200 : 500, body: { error: "internal server error" } } });
  });

  test("without a person who is signed in it says so, asks for no data, and leads back here", () => probe(async (look) => {
    await look.page.getByText("You are signed out.").waitFor();
    expect(await log(look)).toEqual([]);
    expect(await look.page.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("./login?next=probe");
  }, { me: null }));

  for (const [hash, before] of [["later", 0], ["later", 120], ["main", 0]] as const)
    test("a second drawing follows #" + hash + " from scroll position " + before, () =>
      withLook(browser, async ({ page: at, console: base }) => {
        await at.goto(base + "/probe#" + hash);
        await at.locator("#count").waitFor();
        await at.evaluate(y => {
          scrollTo(0, y);
          (window as unknown as { api: { draw: (state: object) => void } }).api.draw({ count: 2 });
        }, before);
        await at.locator("#later").waitFor();
        if (!before && hash === "later") await expect.poll(() => at.evaluate(() => scrollY)).toBeGreaterThan(500);
        else expect(await at.evaluate(() => scrollY)).toBe(before);
      }, {}, { files: { ...files, "/console/assets/probe.js": { ...files["/console/assets/probe.js"],
        text: PROBE.replace('1600px"></div>', '1600px"></div>${state.count > 1 && html`<p id="later">Ready</p>`}') } },
        instead: path => path === "/console/probe-data" && { status: 200, body: {} } }));
});

test("to return focus in a long chat AMC measures only controls with the same name", () => {
  const button = (act: string, visible = true) => ({
    tagName: "BUTTON", id: "", dataset: { act }, getAttribute: () => null, matches: () => true,
    isConnected: false, getClientRects: vi.fn(() => visible ? [{}] : [])
  });
  const other = button("copy"), first = button("more"), opener = button("more");
  const hidden = button("more", false), replacement = button("more");
  let buttons = [other, first, opener];
  vi.stubGlobal("document", { querySelectorAll: () => buttons });
  try {
    const again = bookmark(opener);
    buttons = [other, hidden, first, replacement];
    expect(again()).toBe(replacement);
    expect(other.getClientRects).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
