import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { search } from "../../../src/console/assets/look/find.js";
import { PLACES, sections, workspaceName } from "../../../src/console/assets/look/places.js";


const pages = sections().flatMap(([, own]) => own);
const names = (typed: string) => search(typed, pages).map((page) => page.name);

describe("everything a person can open", () => {
  test("every page of the menu is there once, the six places first and Experimental last", () => {
    const wanted = (JSON.parse(readFileSync("src/surface.json", "utf8")).pages as { core: string[]; experimental: string[] });
    expect(pages.map((page) => page.to.replace(/\.html$/, "")).sort()).toEqual([...wanted.core, ...wanted.experimental].map(page => `./${page}`).sort());
    expect(sections().map(([title]) => title).at(0)).toBe("Places");
    expect(sections().map(([title]) => title).at(-1)).toBe("Experimental");
    expect(sections()[0]![1].map((place) => place.name)).toEqual(["Home", "Chat", "Agents", "Approvals", "Evidence", "Connections"]);
  });

  test("a phone shows four places and keeps the others behind More", () => {
    expect(PLACES.filter((place) => place.phone).map((place) => place.name)).toEqual(["Home", "Chat", "Agents", "Approvals"]);
  });

  test("the name of the workspace comes from the address", () => {
    expect(workspaceName("/console/chat")).toBe("Local workspace");
    expect(workspaceName("/w/acme%20care/console/chat")).toBe("acme care");
  });
});

describe("Find", () => {
  test("finds words at the start of a word, in the name first", () => {
    expect(names("app")[0]).toBe("Approvals");
    expect(names("limits")).toContain("Budgets");
    expect(names("udget")).toEqual([]);
    expect(names("BUDGETS")).toEqual(["Budgets"]);
  });

  test("finds a place by the name that it has on the old pages", () => {
    expect(names("records")).toContain("Evidence");
    expect(names("fleet")).toContain("Agents");
  });

  test("a single word finds people, rules or scores, including a section’s pages", () => {
    expect(names("rules")).toContain("Budgets");
    const suggested = ["people", "rules", "score"];
    for (const word of suggested) expect(names(word), word).not.toEqual([]);
  });

  test("every typed word has to fit, signs do not matter, and there are never more than eight", () => {
    expect(names("tools allowed")).toEqual(["Tools (ToolHub)"]);
    expect(names("(toolhub)")).toEqual(["Tools (ToolHub)"]);
    expect(search("a", pages).length).toBe(8);
  });
});

test.each(["search the web", "internet", "google", "web-search"])("Find and the slash list offer Web search for %s", async words => {
  const { withOtherNames, OTHER_NAMES } = await import("../../../src/console/assets/look/otherNames.js");
  const { wordsOf } = await import("../../../src/console/assets/chat/slash.js");
  const address = "./integrations?view=ais#web-search";
  expect(search(words, withOtherNames(pages))).toContainEqual(expect.objectContaining({ name: "Web search", to: address }));
  const index = OTHER_NAMES.findIndex(row => row.to === address);
  const offered = { textContent: OTHER_NAMES[index]!.name, dataset: { act: "elsewhere", val: String(index) } };
  expect(wordsOf(offered).split(" ")).toContain(words.replaceAll(" ", "-"));
});

afterEach(() => vi.unstubAllGlobals());

test("Find keeps a folder searchable beside the chat title for the same agent", async () => {
  const { readMore } = await import("../../../src/console/assets/look/findMore.js");
  const task = { taskId: "one", agentId: "default", title: "Holiday opening hours", updatedAt: 2, state: "idle", sessionId: "here" };
  const tasks = [task, { ...task, taskId: "two", agentId: "desk", updatedAt: 1, settings: { "chat.private": true } }];
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, data: { tasks } }));
  const add = vi.fn();
  readMore({ thisComputer: true }, add, { agent: "default", readFolders: { one: "docs", two: "other" } });
  await vi.waitFor(() => expect(add).toHaveBeenCalledWith("chats", expect.any(Array)));
  const rows = add.mock.calls.find(([kind]) => kind === "chats")![1] as { name: string; text: string; readFolder: string }[];
  expect(rows).toMatchObject([{ name: task.title, text: "Chat", readFolder: "docs" }, { name: task.title, text: "Private chat", readFolder: "" }]);
  expect(search("docs", rows)).toEqual([rows[0]]);
  expect(search("other", rows)).toEqual([]);
});

test("Find ignores little words around a subject", () => {
  expect(names("how do I find the budgets")).toEqual(names("find budgets"));
  expect(names("how do I check the approvals")).toEqual(names("check approvals"));
  expect(names("how do I the approvals")).toEqual(["Approvals", "Signatures"]);
});

test("Find uses all the words when every word is little", () => {
  const how = { name: "How do I" }, where = { name: "Where do I" };
  expect(search("how do I", [where, how])).toEqual([how]);
});

test("Find offers chat commands by their labels and everyday words", async () => {
  const { run } = await import("../../../src/console/assets/look/keys.js");
  const { actions, readMore } = await import("../../../src/console/assets/look/findMore.js");
  const { HERE } = await import("../../../src/console/assets/chat/slash.js");
  vi.stubGlobal("document", { body: { dataset: { page: "home" } }, documentElement: { dataset: {} },
    createElement: () => ({ dataset: {} }), querySelector: () => null });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const add = vi.fn();
  readMore({ thisComputer: true }, add);
  await vi.waitFor(() => expect(add).toHaveBeenCalledWith("inChat", expect.any(Array)));
  const rows = add.mock.calls.find(([kind]) => kind === "inChat")![1] as { id: string; name: string }[];
  const choices = [...actions({ thisComputer: true }), ...rows, ...pages];
  const assign = vi.fn();
  vi.stubGlobal("location", { assign });
  for (const [id, [, label, terms]] of Object.entries(HERE)) {
    if (id === "save-chat") continue;
    for (const phrase of [label, ...terms.split(" ")]) {
      if (id === "new") {
        const matches = search(phrase, choices);
        const key = expect.objectContaining({ act: "amc-key", val: "new-chat" });
        expect(matches, phrase).toContainEqual(key);
        if (phrase === label) {
          expect(matches[0]).toEqual(key);
          run(matches[0].val);
          expect(assign).toHaveBeenCalledExactlyOnceWith("./chat?chat=new");
        }
        continue;
      }
      expect(search(phrase, rows, rows.length).map(row => row.id), phrase).toContain("in-chat-" + id);
    }
  }
});

test.each(["AMC", "amc", "Clinic"])("the top bar names a distinct folder for %s", async folder => {
  vi.stubGlobal("location", { pathname: "/console/chat" });
  const { spaceOf } = await import("../../../src/console/assets/look/places.js");
  expect(spaceOf({ folder })).toBe(folder === "Clinic" ? folder : "");
});

test.each([
  ["how much does it cost", "./home#cost"], ["what did I spend", "./home#cost"], ["costs", "./home#cost"],
  ["how do I search the web", "./integrations?view=ais#web-search"], ["how can I add a colleague", "./users"]
])("Find answers %s", async (words, to) => {
  const { withOtherNames } = await import("../../../src/console/assets/look/otherNames.js");
  expect(search(words, withOtherNames(pages))[0]?.to).toBe(to);
});

test.each(["log in", "sign in", "what is on"])("Find keeps the subject of %s", words => {
  const choices = [{ name: "Log" }, { name: "Sign" }, { name: "On" }, { name: "Sign in" }, { name: "Log in" }];
  expect(search(words, choices).map(p => p.name)).toEqual([words === "what is on" ? "On" : words === "log in" ? "Log in" : "Sign in"]);
});
