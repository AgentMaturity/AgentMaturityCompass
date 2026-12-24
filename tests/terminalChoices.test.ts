/** What a person usually wants of AMC in a terminal: colours, the menu, and plain lines for a screen reader. */
import chalk from "chalk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { changeSettings } from "../src/settings/settingsStore.js";
import { shouldShowFrontDoor } from "../src/setup/frontDoor.js";
import { createChatNotice } from "../src/setup/nativeChatNotice.js";
import { colourChange } from "../src/setup/nativeChatSteps.js";
import { plainLines } from "../src/setup/terminalChoices.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { at, leave, ownHome } from "./settings/home.js";

ownHome();
const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY"), level = chalk.level;
beforeEach(() => {
  vi.spyOn(process, "cwd").mockReturnValue(at.project);
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
  chalk.level = 1;
  for (const name of ["NO_COLOR", "SCREEN_READER"]) vi.stubEnv(name, undefined);
  vi.stubEnv("TERM", "xterm");
});
afterEach(() => { chalk.level = level; if (tty) Object.defineProperty(process.stdout, "isTTY", tty); else Reflect.deleteProperty(process.stdout, "isTTY"); });

/** AMC reads the choice once for each start, so each look is a new start. */
const shown = async (): Promise<string> => { vi.resetModules(); return (await import("../src/cliFormat.js")).error("Stop"); };
const coloured = (text: string) => text.includes("\u001b[");

test("terminal.colour takes the colours away, and a variable or a switch of one command counts more", async () => {
  expect(coloured(await shown())).toBe(true);
  vi.stubEnv("NO_COLOR", "1");
  expect(await shown()).toBe("Stop");
  vi.stubEnv("NO_COLOR", undefined);
  changeSettings(THIS_COMPUTER, { "terminal.colour": "never" });
  expect(await shown()).toBe("Stop");
  leave("not a settings file", THIS_COMPUTER);
  expect(coloured(await shown())).toBe(true);
});

test("terminal.menu leaves the menu out, and nothing brings it back where a menu cannot stand", () => {
  const input = { args: [] as string[], env: {}, stdinTTY: true, stdoutTTY: true, operatorOk: true };
  expect(shouldShowFrontDoor(input)).toBe(true);
  expect(shouldShowFrontDoor({ ...input, env: { AMC_NO_MENU: "1" } })).toBe(false);
  changeSettings(THIS_COMPUTER, { "terminal.menu": false });
  expect(shouldShowFrontDoor(input)).toBe(false);
});

test("terminal.screen-reader, the variable, or a terminal without a cursor give plain lines, with words for a change and no tone", () => {
  const env: NodeJS.ProcessEnv = { TERM: "xterm" };
  expect(plainLines(at.project, env)).toBe(false);
  expect(plainLines(at.project, { TERM: "dumb" })).toBe(true);
  expect(plainLines(at.project, { TERM: "xterm", SCREEN_READER: "1" })).toBe(true);
  changeSettings(THIS_COMPUTER, { "terminal.screen-reader": true });
  expect(plainLines(at.project, env)).toBe(true);
  // The programs that the chat starts learn it too.
  expect(env.SCREEN_READER).toBe("1");
  let written = "";
  const notice = createChatNotice(at.project, { out: { isTTY: true, write: text => written += text }, env, now: () => written.length });
  notice.works(); notice.asks(); notice.ends(); notice.close();
  expect(written).toBe("");
  vi.stubEnv("SCREEN_READER", "1");
  expect(["+new", "-old", " same", "+++ b/notes.md"].map(line => colourChange(line)).slice(0, 3)).toEqual(["added: new", "removed: old", " same"]);
  expect(colourChange("+++ b/notes.md")).toContain("+++ b/notes.md");
});
