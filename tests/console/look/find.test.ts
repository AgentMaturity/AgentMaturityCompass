import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { search } from "../../../src/console/assets/look/find.js";
import { PLACES, sections, workspaceName } from "../../../src/console/assets/look/places.js";
import { CANONICAL_NAV } from "../../../src/console/assets/shell.js";

const pages = sections().flatMap(([, own]) => own);
const names = (typed: string) => search(typed, pages).map((page) => page.name);

describe("everything a person can open", () => {
  test("every page of the menu is there once, the six places first and Experimental last", () => {
    const wanted = CANONICAL_NAV.filter((link) => !link.person).map((link) => link.href);
    expect(pages.map((page) => page.to).sort()).toEqual([...new Set([...wanted, ...PLACES.map((place) => place.to)])].sort());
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

  test("the name of a section finds its pages, and every word that Find suggests finds something", () => {
    expect(names("rules")).toContain("Budgets");
    const suggested = [...readFileSync("src/console/assets/look/find.js", "utf8").matchAll(/“(\w+)”/g)].map(([, word]) => word!);
    expect(suggested).toHaveLength(3);
    for (const word of suggested) expect(names(word), word).not.toEqual([]);
  });

  test("every typed word has to fit, signs do not matter, and there are never more than eight", () => {
    expect(names("tools allowed")).toEqual(["Tools (ToolHub)"]);
    expect(names("(toolhub)")).toEqual(["Tools (ToolHub)"]);
    expect(search("a", pages).length).toBe(8);
  });
});
