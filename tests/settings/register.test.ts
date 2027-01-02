/** Every setting is described in plain words, starts with a value that fits, and has code that reads it and a test that names it. */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { ANSWERS } from "../../src/settings/chat/answers.js";
import { COMMANDS } from "../../src/settings/chat/commands.js";
import { FINE } from "../../src/settings/chat/fine.js";
import { HELPERS } from "../../src/settings/chat/helpers.js";
import { LONG_CHATS } from "../../src/settings/chat/limits.js";
import { STYLE } from "../../src/settings/chat/style.js";
import { THINKING } from "../../src/settings/chat/thinking.js";
import { WEB_SEARCH } from "../../src/settings/chat/web.js";
import { isSettingId, settingAt, SETTING_IDS } from "../../src/settings/register.js";
import { SETTING_GROUPS, settingIdShape, TAKES_EFFECT, valueSchema, type Setting } from "../../src/settings/settingTypes.js";

const ROOT = resolve(import.meta.dirname, "../..");
/** Every file under `folder` with this ending, without the lines that are only a comment. */
const filesOf = (folder: string, ending: RegExp): { readonly path: string; readonly text: string }[] =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && ending.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name)).map(path => ({ path, text: readFileSync(path, "utf8").replace(/^\s*(?:\/\/|\/?\*).*$/gm, "") }));
const found = (files: readonly { readonly text: string }[], pattern: RegExp): string[] => files.flatMap(({ text }) => [...text.matchAll(pattern)].map(match => match[1]!));

/** A name in quotes: what code writes to read a setting. A sentence that only mentions one has no quotes around it. */
const QUOTED = /["'`]([a-z]+(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){1,3})["'`]/g;
/** What a style sheet writes for a setting of the look (src/console/assets/choices.js): look.text is [data-look-text]. */
const STYLED = /\[data-(look-[a-z0-9-]+)/g;

const sources = filesOf("src", /\.(?:ts|js|css|html)$/).filter(({ path }) => !path.startsWith(join(ROOT, "src/settings/register")));
const read = new Set(found(sources, QUOTED)), styled = new Set(found(sources, STYLED));
/** The same attributes read in JavaScript through documentElement.dataset, where data-look-line-width becomes lookLineWidth. */
const fromRoot = sources.filter(({ path, text }) => path.endsWith(".js") && /documentElement\??\.dataset/.test(text));
for (const key of found(fromRoot, /["'`](look[A-Z][a-zA-Z0-9]*)["'`]/g)) styled.add(key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`));
const tested = new Set(found(filesOf("tests", /\.ts$/).filter(({ path }) => path !== import.meta.filename), QUOTED));

// Studio reads some choices straight from the signed chat, without a switch for the program.
const inStudio = found(filesOf("src/studio", /\.ts$/), /(?:settings|choices)\?\.\["([a-z.-]+)"\]/g);
const options = [ANSWERS, COMMANDS, FINE, HELPERS, LONG_CHATS, STYLE, THINKING, WEB_SEARCH];
const forChat = new Set([...options.flatMap(group => Object.keys(group)), ...inStudio]);

describe.each(SETTING_IDS)("%s", id => {
  const setting = settingAt(id), { title, help, careful, control } = setting;

  test("has a name of the right shape, a group and a moment when it counts", () => {
    expect(settingIdShape.safeParse(id).success).toBe(true);
    expect(Object.keys(SETTING_GROUPS)).toContain(setting.group);
    expect(Object.keys(TAKES_EFFECT)).toContain(setting.takesEffect);
    expect(setting.chat === true, id).toBe(forChat.has(id));
  });

  test("starts with a value that its own control takes", () => {
    if (control.kind === "number" && control.default === null) return;
    expect(valueSchema(control).safeParse(control.default).success).toBe(true);
  });

  test("says in plain words what it changes", () => {
    for (const words of [title, help, careful ?? "", ...(control.kind === "choice" ? Object.values(control.values) : [])]) expect(words).not.toMatch(/—|\b(?:we|our)\b/i);
    expect(title).toMatch(/^[\p{Lu}\d].{2,59}(?<![.!])$/u);
    for (const text of careful === undefined ? [help] : [help, careful]) {
      const sentences = text.split(/(?<=\.) /);
      expect(sentences.length).toBeLessThanOrEqual(3);
      for (const sentence of sentences) {
        expect(sentence).toMatch(/^\p{Lu}.*\.$/u);
        expect(sentence.split(" ").length, sentence).toBeLessThanOrEqual(20);
      }
    }
  });

  test("has code that reads it and a test that names it", () => {
    expect(read.has(id) || styled.has(id.replaceAll(".", "-")), `Nothing under src reads ${id}. Without a reader the setting does nothing.`).toBe(true);
    expect(tested.has(id), `No test names ${id}. Show with a test what it changes.`).toBe(true);
  });
});

test("the register holds every setting of every file in its folder, each one once", async () => {
  const files = readdirSync(join(ROOT, "src/settings/register"));
  // A control may export its list of choices for use by the code that acts on them.
  const choices = new Set<unknown>(SETTING_IDS.map(id => settingAt(id).control).flatMap(control => "values" in control ? [control.values] : []));
  const ids = await Promise.all(files.map(async name => {
    const groups = await import(join(ROOT, "src/settings/register", name)) as Record<string, Record<string, Setting | string>>;
    return Object.values(groups).flatMap(group => choices.has(group) ? [] : Object.keys(group));
  }));
  for (const id of forChat) expect(isSettingId(id), id).toBe(true);
  expect(ids.flat().sort()).toEqual([...SETTING_IDS].sort());
});

test("a page script reads only settings that come with the sign-in", () => {
  const asked = found(filesOf("src/console/assets", /\.js$/), /\bchosen\("([^"]+)"\)/g);
  expect(asked.length).toBeGreaterThan(0);
  for (const id of asked) expect(isSettingId(id) && settingAt(id).page, `${id} never reaches a page`).toBe(true);
});
