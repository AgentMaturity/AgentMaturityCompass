/** The tool programs of a person in the chat of the page: the switches, what goes out, and the words for one tool. */
import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { goesWithout, onlyPrograms, programs, programsOf, switched } from "../../../src/console/assets/chat/servers.js";
import { toolOfProgram } from "../../../src/console/assets/chat/serverNames.js";
import { startOptions } from "../../../src/console/assets/chat/send.js";
import { requestTitle, stepLine } from "../../../src/console/assets/chat/workFacts.js";
import { endedBadly, failCard, kindOf } from "../../../src/console/assets/chat/fails.js";
import { CLAUDE, GPT, SHORT, clinic, withChat } from "./clinic.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, OWNER, pageIsThere, picture, startBrowser } from "./standIn.js";

pageIsThere("chat");

const DIGEST = "f".repeat(64);
const can = { scope: { ready: true, digest: DIGEST }, providers: [{ id: "anthropic" }, { id: "chatgpt", tools: false }] };
const saved = (id: string, on: boolean, more: object = {}) => ({ id, scope: id.split(":")[0]!, on, state: "reviewed", tools: ["all_notes", "delete_note"], kinds: ["READ_ONLY", "WRITE_HIGH"], ...more });
const served = [saved("project:notes", true), saved("user:db", true), saved("user:notes", false), saved("user:shop", false, { state: "changed" })];
const task = { tools: "workspace", toolNames: ["tool_search"], mcp: [
  { id: "user:notes", sha256: DIGEST, must: false, tools: [{ name: "delete_note", as: "mcp_notes_1", kind: "WRITE_HIGH" }] },
  { id: "user:db", sha256: DIGEST, must: false, out: true, tools: [{ name: "bash", as: "mcp_db_2", kind: "READ_ONLY" }] }] };

test("a new chat takes the programs that are on, and a plain question always goes out", () => {
  const state = { served, servers: null, can, ai: CLAUDE, web: false, settings: {} };
  expect(programsOf(state)).toEqual({ names: ["project:notes", "user:db"], out: [], why: "" });
  expect(programsOf({ ...state, servers: [] }).names).toEqual([]);
  for (const [patch, why] of [[{ web: true }, "Tool programs stay out of a chat that searches the web."], [{ settings: { detached: true } }, "Tool programs stay out of work that goes on after you leave."],
    [{ ai: { ...GPT, provider: "chatgpt" } }, "cannot use tool programs"], [{ can: { ...can, scope: { ready: false } } }, "no working rules yet"]] as const) {
    const { names, why: said } = programsOf({ ...state, ...patch });
    expect([names, said.includes(why)], why).toEqual([[], true]);
  }
  // Without a folder the AI gets the search for tools, and nothing for files.
  const mcp = { names: ["user:db"], digest: DIGEST };
  expect(startOptions({ mcp })).toEqual({ tools: "workspace", toolsDigest: DIGEST, toolNames: ["tool_search"], mcp: ["user:db"] });
  expect(startOptions({ mcp, folder: DIGEST })).toEqual({ tools: "workspace", toolsDigest: DIGEST, mcp: ["user:db"] });
  expect(startOptions({ mcp, web: true })).toEqual({ tools: "web" });
  expect(startOptions({ mcp: { names: [] } })).toEqual({ tools: "none" });
  // Only a program that is on by itself may stay behind. One that the person chose is never dropped in silence.
  expect(goesWithout({ code: "NATIVE_MCP_NOT_READY" }, { servers: null, mcp })).toBe(true);
  expect(goesWithout({ code: "NATIVE_MCP_NOT_READY" }, { servers: ["user:db"], mcp })).toBe(false);
  expect(goesWithout({ code: "NATIVE_MCP_NEEDED" }, { servers: null, mcp })).toBe(false);
});

test("of two programs with one name only one can be on", () => {
  const state = { served, servers: null };
  expect(switched(state, "program.user.notes")).toEqual({ servers: ["user:db", "user:notes"], says: "notes: On." });
  expect(switched(state, "program.project.notes")).toEqual({ servers: ["user:db"], says: "notes: Off." });
  expect(switched(state, "program.user.elsewhere")).toBeUndefined();
});

test("a request and a step say the name that the program gave its tool, and only for the exact tool", () => {
  expect(requestTitle("mcp_notes_1", null, task)).toBe("Use delete_note of notes");
  expect(stepLine({ text: "mcp_notes_1", status: "completed" }, task)).toBe("Used delete_note of notes");
  // A program may call its tool like one of AMC's own. It stays the tool of the program.
  expect(stepLine({ text: "mcp_db_2", status: "completed" }, task)).toBe("Used bash of db");
  for (const other of ["mcp_notes_12", "delete_note", "bash", "__proto__"]) expect(toolOfProgram(task, other), other).toBeUndefined();
  expect([onlyPrograms(task), onlyPrograms({ ...task, toolNames: ["tool_search", "fs.read"] }), onlyPrograms({ ...task, mcp: undefined })]).toEqual([true, false, false]);
  expect(programsOf({}, task)).toEqual({ names: ["user:notes", "user:db"], out: ["user:db"], why: "" });
});

test("each person hears why there is nothing to switch, and names from a program stay words", () => {
  const box = (me: object, more: object = {}) => String(programs({ can, me, servers: null, ai: CLAUDE, ...more }));
  expect(box({ userId: "this-computer", thisComputer: true, account: false })).toContain("They need an account on this computer.");
  expect(box({ ...OWNER, roles: ["OPERATOR"] })).toContain("Only the owner of this workspace can use them");
  expect(box(OWNER, { served: null })).toContain("AMC could not read your tool programs.");
  expect(box(OWNER, { served: [] })).toContain("Add a tool program");
  expect(box(OWNER, { can: { ...can, demo: true } })).toBe("");
  const all = box(OWNER, { served: [...served, saved("user:x", false, { tools: ["<img src=x>"] })] });
  expect(all).toContain("It changed since you allowed it.");
  expect(all).toContain("&lt;img");
  expect(all).not.toContain("<img");
});

test("a chat that cannot go on with its programs says why and offers one way", () => {
  expect(kindOf({ status: 409, code: "NATIVE_MCP_CHANGED" }, CLAUDE)).toBe("programsChanged");
  expect(endedBadly({ state: "failed", history: { status: "not-started" }, error: "db did not start, and a chat here needs it. Look at it under Connections, Tool programs." })).toBe("programs");
  const card = String(failCard({ kind: "programs", ai: CLAUDE, why: "db did not start, and a chat here needs it." }));
  expect(card).toContain("db did not start, and a chat here needs it.");
  expect(card).toContain("Ask without tool programs");
  expect(String(failCard({ kind: "cannot", ai: CLAUDE, programs: true }))).toContain("Not every AI can use tool programs.");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the tool programs of a chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const servers = [{ id: "notes", scope: "user", state: "reviewed", use: "on", tools: ["all_notes", "delete_note"], kinds: ["READ_ONLY", "WRITE_HIGH"] },
    { id: "calendar", scope: "user", state: "reviewed", use: "off", tools: ["today"], kinds: ["READ_ONLY"] },
    { id: "shop", scope: "project", state: "changed", use: "on", tools: ["order"], kinds: ["FINANCIAL"] }];

  for (const [mode, width, height] of [["dark", 1440, 900], ["light", 390, 844]] as const) {
    test(`the switches work with the keyboard, and the chat keeps what it began with (${mode}, ${width})`, () => {
      const chats = clinic({ say: () => ({ text: SHORT }), folder: true, servers, broken: ["user:calendar"] });
      return withChat(browser, async ({ page, trouble }) => {
        const box = page.getByRole("dialog"), open = page.getByRole("button", { name: "How the AI works in this chat" });
        await page.getByText("It may use the tool program notes, and asks before it changes something.").waitFor();
        await page.getByRole("button", { name: "What it may use: this chat and notes" }).click();
        await picture(page, `servers-may-${width}-${mode}`);
        await box.getByRole("button", { name: /^Tool programs/ }).click();
        const toggle = (name: string) => box.getByRole("switch", { name, exact: true });
        await toggle("notes").waitFor();
        expect(await Promise.all(["notes", "calendar", "shop"].map(async (name) => [await toggle(name).getAttribute("aria-checked"), await toggle(name).isDisabled()]))).toEqual([["true", false], ["false", false], ["false", true]]);
        await toggle("calendar").focus();
        await page.keyboard.press("Space");
        await expect.poll(() => toggle("calendar").getAttribute("aria-checked")).toBe("true");
        await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("set-program-user-calendar");
        await expect.poll(() => page.locator("#live").textContent()).toBe("calendar: On.");
        await picture(page, `servers-${width}-${mode}`);
        await page.keyboard.press("Escape");
        await page.locator("#c-in").fill("What do my notes say?");
        await page.locator("#c-in").press("Enter");
        await expect.poll(() => page.locator(".c-turn.is-last .c-text").innerText()).toBe(SHORT);
        expect(chats.sent[0]!.body).toMatchObject({ tools: "workspace", toolNames: ["tool_search"], toolsDigest: DIGEST, mcp: ["user:notes", "user:calendar"] });
        await page.getByText("calendar did not start, so this chat works without it.").waitFor();
        await open.click();
        await box.getByText("This chat keeps the tool programs that it began with.").waitFor();
        const kept = box.getByRole("region", { name: "Tool programs" });
        expect(await kept.locator("li strong").allTextContents()).toEqual(["notes:", "calendar:"]);
        expect(await kept.getByRole("switch").count()).toBe(0);
        await picture(page, `servers-kept-${width}-${mode}`);
        expect(trouble).toEqual([]);
        for (const measure of [faint, cutOff, outOfReach, tooSmall]) expect(await measure(page), measure.name).toEqual([]);
      }, { chats, at: "?chat=new", options: { colorScheme: mode, viewport: { width, height } } });
    });
  }

  test("a program that is on by itself never keeps a question from going out", () => {
    const chats = clinic({ say: () => ({ text: SHORT }), folder: true, servers });
    chats.instead = (action, body) => action === "start" && body.mcp ? { status: 409, body: { ok: false, code: "NATIVE_MCP_NOT_READY", error: "notes changed since somebody allowed it." } } : undefined;
    return withChat(browser, async ({ page }) => {
      await page.locator("#c-in").fill("When do we close?");
      await page.locator("#c-in").press("Enter");
      await expect.poll(() => page.locator(".c-turn.is-last .c-text").innerText()).toBe(SHORT);
      await page.locator("#toast").getByText("Your question goes out without tool programs. notes changed since somebody allowed it.").waitFor();
      expect(chats.sent.map(({ body }) => [body.tools, body.mcp])).toEqual([["workspace", ["user:notes"]], ["none", undefined]]);
    }, { chats, at: "?chat=new" });
  });
});

test("an unreadable list locks unpicked personal programs and leaves a project available", () => {
  const served = [saved("user:notes", false, { unread: true }), saved("project:mail", false)];
  const state = { can, me: OWNER, ai: CLAUDE, served, servers: [] as string[] };
  const box = String(programs(state));
  expect(box).toContain("AMC cannot read which programs are off in all your folders");
  expect(box.match(/disabled/g)).toHaveLength(1);
  const picked = { ...state, servers: ["user:notes"] };
  expect(String(programs(picked))).not.toContain("disabled");
  expect(switched(picked, "program.user.notes")!.servers).toEqual([]);
  expect(switched(state, "program.project.mail")!.servers).toEqual(["project:mail"]);
});
