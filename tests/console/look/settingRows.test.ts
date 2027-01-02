import { describe, expect, test } from "vitest";
import { backButton, nameOf, row, settingsNow, typedValue, valueWords } from "../../../src/console/assets/preferences/rows.js";
import type { SettingControl } from "../../../src/settings/settingTypes.js";
import { settingsView } from "../../../src/settings/settingsView.js";
import type { Row } from "./settingsStandIn.js";

/** One row for every kind of setting (src/console/assets/preferences/rows.js), on the settings page and in the box of a chat. */
const DAYS = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };
const KINDS = {
  switch: { kind: "switch", default: true },
  three: { kind: "choice", values: { mon: "Monday", tue: "Tuesday", wed: "Wednesday" }, default: "mon" },
  six: { kind: "choice", values: DAYS, default: "mon" },
  number: { kind: "number", min: 1, max: 9, unit: "minutes", default: 5 },
  automatic: { kind: "number", min: 0, max: 2, step: 0.1, default: null },
  text: { kind: "text", longest: 80, default: "" },
  lines: { kind: "text", longest: 2000, lines: true, default: "" },
  list: { kind: "list", most: 20, longest: 40, default: [] },
  ticks: { kind: "list", most: 20, longest: 40, values: DAYS, default: [] },
  map: { kind: "map", most: 20, longest: 40, default: {} }
} as const satisfies Record<string, SettingControl>;
type Kind = keyof typeof KINDS;
type Shown = Omit<Row, "from"> & { from: string; offered?: readonly unknown[]; note?: string };

const one = (kind: Kind, more: Partial<Shown> = {}): Shown => ({
  id: "chat.try-it", group: "chat", title: `A <b>${kind}</b>`, help: "It helps.", takesEffect: "In new chats", control: KINDS[kind], value: KINDS[kind].default, from: "default", ...more
});
const text = (setting: Shown, does?: string) => String(row(setting, does));
/** What a person can press or write in, as [tag, name of the act, value]. */
const presses = (page: string) => [...page.matchAll(/<(button|select|input|textarea|form)\b([^>]*)>/g)]
  .map(([, tag, rest]) => [tag, /data-act="([^"]*)"/.exec(rest!)?.[1], /data-val="([^"]*)"/.exec(rest!)?.[1]].filter((part) => part !== undefined));

describe("each kind of setting", () => {
  test.each(Object.keys(KINDS) as Kind[])("%s: named, explained, and with nothing half made", (kind) => {
    for (const from of ["default", "you", "chat", "organisation", "ai"]) for (const does of ["set", "tune"]) {
      const page = text(one(kind, { from, note: "A <i>note</i>." }), does);
      expect(page).not.toMatch(/undefined|null|NaN|\[object|<b>|<i>note/);
      expect(page).toContain('id="set-chat-try-it-row" tabindex="-1"');
      expect(page).toContain(`<h3 id="set-chat-try-it-title">A &lt;b&gt;${kind}&lt;/b&gt;</h3>`);
      expect(page).toContain('<p id="set-chat-try-it-help">It helps.</p>');
      expect(page).toContain('<p class="s-note">A &lt;i&gt;note&lt;/i&gt;.</p>');
      const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const [, ids] of page.matchAll(/aria-(?:labelledby|describedby)="([^"]+)"/g)) expect(page).toContain(`id="${ids}"`);
      for (const [field] of page.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
        expect(field).toMatch(/\bid="set-chat-try-it"/);
        expect(field).toMatch(/\bname="[^"]+"/);
        expect(field).toContain('aria-labelledby="set-chat-try-it-title"');
      }
    }
  });

  test("a switch says On or Off and flips", () => {
    expect(text(one("switch"))).toMatch(/role="switch" id="set-chat-try-it" data-act="set-switch" data-val="chat\.try-it"\s+aria-checked="true"[^>]*><i><\/i>On</);
    expect(text(one("switch", { value: false }), "tune")).toMatch(/data-act="tune-switch"[^>]*aria-checked="false"[^>]*><i><\/i>Off</s);
  });

  test("up to three choices stand side by side, and more of them in a pick list", () => {
    const three = text(one("three", { value: "tue" }));
    expect(three).toContain('role="group" aria-label="A &lt;b&gt;three&lt;/b&gt;"');
    expect([...three.matchAll(/data-act="set-choice" data-val="([^"]+)" aria-pressed="(true|false)">([^<]+)</g)].map(([, ...rest]) => rest))
      .toEqual([["chat.try-it=mon", "false", "Monday"], ["chat.try-it=tue", "true", "Tuesday"], ["chat.try-it=wed", "false", "Wednesday"]]);
    const six = text(one("six", { value: "fri" }));
    expect(presses(six)).toEqual([["select"]]);
    expect(six).toContain('data-setting="chat.try-it"');
    expect([...six.matchAll(/<option value="([^"]+)"( selected)?>/g)].map(([, value, on]) => value + (on ?? ""))).toEqual(["mon", "tue", "wed", "thu", "fri selected", "sat"]);
  });

  test("a pick list has only what the AI takes, with the default and the value that it has now", () => {
    const options = (more: Partial<Shown>) => [...text(one("six", more), "tune").matchAll(/<option value="([^"]+)"/g)].map(([, value]) => value);
    expect(options({ offered: ["wed", "thu", "sat"] })).toEqual(["mon", "wed", "thu", "sat"]);
    expect(options({ offered: ["wed", "thu", "sat"], value: "fri", from: "chat" })).toEqual(["mon", "wed", "thu", "fri", "sat"]);
    // With few of them left they stand side by side again.
    expect(presses(text(one("six", { offered: ["wed"] }), "tune"))).toEqual([["button", "tune-choice", "chat.try-it=mon"], ["button", "tune-choice", "chat.try-it=wed"]]);
    // Nothing to choose: the AI decides, and the note says why.
    expect(presses(text(one("six", { offered: [], note: "Not yet." }), "tune"))).toEqual([["button", "tune-choice", "chat.try-it=mon"]]);
  });

  test("a list with fixed entries is a row of ticks: what makes sense now, and what is ticked already", () => {
    const page = text(one("ticks", { offered: ["mon", "tue"], value: ["tue", "sat"] }));
    expect([...page.matchAll(/data-act="set-tick" data-val="([^"]+)" aria-pressed="(true|false)">(<svg)?/g)].map(([, value, on, mark]) => [value, on, Boolean(mark)]))
      .toEqual([["chat.try-it=mon", "false", false], ["chat.try-it=tue", "true", true], ["chat.try-it=sat", "true", true]]);
    expect(valueWords(one("ticks", { value: ["tue", "sat"] }))).toBe("Tuesday, Saturday");
    expect(valueWords(one("ticks"))).toBe("Nothing ticked");
    expect(presses(text(one("ticks", { offered: [], note: "First do this." })))).toEqual([]);
  });

  test("a number has its limits and its unit, and says what an empty field means", () => {
    const five = text(one("number", { value: 7, from: "you" }));
    expect(five).toMatch(/<input type="number"[^>]* min="1" max="9" step="1"\s+value="7" placeholder="5"><span>minutes<\/span>/);
    expect(text(one("automatic"))).toMatch(/ min="0" max="2" step="0\.1"\s+value="" placeholder="No limit"><\/span>/);
  });

  test("words have a field of their size and a button that saves", () => {
    expect(text(one("text", { value: 'Say "yes"' }))).toMatch(/<form class="s-words" data-act="set-words" data-val="chat\.try-it"><input type="text"[^>]* maxlength="80" value="Say &quot;yes&quot;">\s*<button type="submit" class="btn">Save</);
    expect(text(one("lines", { value: "One\nTwo" }), "tune")).toMatch(/data-act="tune-words"[^>]*><textarea[^>]*>One\nTwo<\/textarea>/);
    expect(text(one("list", { value: ["One", "Two"] }))).toContain(">One\nTwo</textarea>");
    expect(text(one("map", { value: { send: "Enter", stop: "a = b" } }))).toContain(">send = Enter\nstop = a = b</textarea>");
  });
});

describe("where a value comes from", () => {
  const back = (page: string) => [...page.matchAll(/data-act="([a-z]+-back)" data-val="chat\.try-it" aria-label="([^"]+)">([^<]+)</g)].map(([, ...rest]) => rest);
  test("the person puts a setting back, and a chat goes back to as usual", () => {
    const title = "A &lt;b&gt;six&lt;/b&gt;";
    expect(back(text(one("six", { from: "you", value: "tue" })))).toEqual([["set-back", `Put back: ${title}`, "Put back"]]);
    expect(back(text(one("six", { from: "chat", value: "tue" }), "tune"))).toEqual([["tune-back", `As usual: ${title}`, "As usual"]]);
    expect(back(text(one("six")))).toEqual([]);
    expect(back(text(one("six", { from: "you", value: "tue" }), "tune"))).toEqual([]); // that one belongs to the settings page
  });

  test.each(Object.keys(KINDS) as Kind[])("%s: what the organisation set, or the AI needs, can be read and not changed", (kind) => {
    for (const from of ["organisation", "ai"]) for (const does of ["set", "tune"]) {
      const page = text(one(kind, { from }), does);
      const fields = [...page.matchAll(/<(?:button|select|input|textarea)\b[^>]*>/g)].map(([field]) => field);
      expect(fields).toHaveLength(kind === "ticks" ? 6 : 1);
      expect(fields[0]).toContain(" disabled");
      expect(page.includes("Your organisation set this for this computer.")).toBe(from === "organisation");
    }
  });

  test("the settings page says when a change counts, unless it counts at once, and the box in the chat says it once for all", () => {
    expect(text(one("six"))).toContain("<span>In new chats</span>");
    expect(text(one("six", { takesEffect: "At once" }))).not.toContain("At once");
    expect(text(one("six"), "tune")).not.toContain("In new chats");
  });

  test("a setting for Pro is marked, and one with long words takes the whole width", () => {
    expect(text(one("six"))).toContain('<li class="s-row" ');
    expect(text(one("six", { pro: true }))).toContain('<li class="s-row pro" ');
    expect(text(one("map"))).toContain('<li class="s-row wide" ');
  });

  test("without an account the choices of this browser stand over what AMC says, but never over the organisation", () => {
    const view = settingsView(null), here = { "look.depth": "pro", "look.glass": true, "chat.effort": "max", "look.gone": "x" };
    const now = (rows: readonly object[]) => settingsNow({ me: {}, view: { settings: rows }, here }).map(({ id, value, from }: Shown) => [id, value, from]);
    const all: unknown[][] = now(view.settings);
    expect(all.filter(([, , from]) => from !== "default")).toEqual([["look.depth", "pro", "you"], ["chat.effort", "max", "you"]]);
    expect(all).toHaveLength(view.settings.length);
    expect(all).toContainEqual(["look.glass", true, "default"]); // the same value as AMC came with is no choice
    expect(now(view.settings.filter(({ id }) => id === "chat.effort").map((setting) => ({ ...setting, value: "low", from: "organisation" })))).toEqual([["chat.effort", "low", "organisation"]]);
  });

  test("putting everything back is offered when there is something to put back", () => {
    expect(String(backButton(2))).toContain('data-act="set-all-back"');
    expect(backButton(0)).toBe(false);
  });
});

describe("what a person writes", () => {
  const typed = (kind: Kind, words: string) => typedValue(one(kind), words) as unknown;
  test("becomes the value of the setting, and an empty field what AMC came with", () => {
    for (const kind of ["number", "automatic", "text", "lines", "list", "map"] as const) for (const empty of ["", "  ", "\n \n"]) expect(typed(kind, empty)).toBeNull();
    expect([typed("number", " 7 "), typed("automatic", "0.3"), typed("text", "  Hello  ")]).toEqual([7, 0.3, "Hello"]);
    expect(typed("lines", "  One\n\nTwo  ")).toBe("  One\n\nTwo  ");
    expect(typed("list", " One \n\n Two\n")).toEqual(["One", "Two"]);
    expect(typed("map", "send = Enter\n stop=a = b \nnew")).toEqual({ send: "Enter", stop: "a = b", new: "" });
  });

  test("has words for the voice of the page", () => {
    const said = (kind: Kind, value: Shown["value"]) => valueWords(one(kind, { value })) as string;
    expect([said("six", "fri"), said("switch", true), said("switch", false), said("number", 7), said("automatic", null), said("automatic", 0.3)])
      .toEqual(["Friday", "On", "Off", "7 minutes", "No limit", "0.3"]);
  });

  test("a setting has one name in the page", () => { expect(nameOf("keys.new-chat.mac")).toBe("set-keys-new-chat-mac"); });
});

test("Stay signed in leads to the workspace sign-in rules", () => {
  const setting = settingsView(null).settings.find(one => one.title === "Stay signed in")!;
  expect(String(row({ ...setting, note: "An owner can change that under People and roles." }))).toContain('href="./users#sign-in-rules">People and roles</a>');
});
