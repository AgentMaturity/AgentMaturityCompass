import { afterEach, describe, expect, test, vi } from "vitest";
import { FakeDocument, type FakeElement } from "../fakeDom.js";

/** A page of the new look (body data-look="new") draws its own frame. The scripts of the old pages must leave it alone. */
function page(look: string): FakeDocument {
  const doc = new FakeDocument();
  Object.assign(doc.body.dataset, { look, page: "chat" });
  doc.location.pathname = "/console/chat";
  doc.body.appendChild(doc.el("nav", {}, [doc.el("a", { href: "./home" }, "Home"), doc.el("a", { href: "./approvals" }, "Approvals")]));
  doc.body.appendChild(doc.el("main", { id: "main" }, [doc.el("p", { class: "boot-note" }, "Still blank?")]));
  return doc;
}
const shape = (node: FakeElement): unknown => [node.tagName, [...node.attributes], node.children.map(shape)];

/** Loads api.js and everything it brings, as a page script does, and asks who is signed in. */
async function openPage(doc: FakeDocument): Promise<string[]> {
  const asked: string[] = [];
  vi.resetModules();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { addEventListener: () => undefined, location: { pathname: doc.location.pathname, search: "" } });
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    return new Response(JSON.stringify({ userId: "lena", username: "lena", roles: ["OWNER"] }), { status: 200 });
  });
  const { whoami } = await import("../../../src/console/assets/api.js");
  expect(await whoami()).toMatchObject({ username: "lena" });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe("a page of the new look", () => {
  test("gets no old menu, no old top bar, no old number beside Approvals and no second skip link", async () => {
    const doc = page("new");
    const before = shape(doc.body);
    const asked = await openPage(doc);
    expect(shape(doc.body)).toEqual(before);
    expect(doc.body.dataset).toEqual({ look: "new", page: "chat" });
    expect(asked).toEqual(["/auth/me"]);
  });

  test("still gets the shared notices in its main part, with the same words", async () => {
    vi.stubGlobal("setInterval", () => 0);
    const doc = page("new");
    const { showShellNotice } = await import("../../../src/console/assets/shell.js");
    showShellNotice("signedOut", doc as unknown as Document);
    const notice = doc.querySelector("main > section")!;
    expect([notice.id, notice.getAttribute("role")]).toEqual(["shellNotice", "alert"]);
    expect(notice.textContent).toContain("You are signed out.");
    expect(notice.querySelector("a")!.getAttribute("href")).toBe("./login?next=chat");
  });
});

describe("the look a person chooses", () => {
  test("is set on the page and kept for the next one; Auto keeps nothing, so the system decides", async () => {
    const kept = new Map<string, string>();
    const bar = vi.fn();
    vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    vi.stubGlobal("amcThemeBar", bar);
    const { chooseTheme } = await import("../../../src/console/assets/shell.js");
    const root = { dataset: {} as Record<string, string> };
    const choose = (look: string) => chooseTheme(look, root as unknown as HTMLElement);
    choose("dark");
    expect([root.dataset.theme, kept.get("amc-theme")]).toEqual(["dark", "dark"]);
    choose("light");
    expect([root.dataset.theme, kept.get("amc-theme")]).toEqual(["light", "light"]);
    choose("auto");
    expect(root.dataset).toEqual({});
    expect(kept.has("amc-theme")).toBe(false);
    expect(bar).toHaveBeenCalledTimes(3);
  });
});
