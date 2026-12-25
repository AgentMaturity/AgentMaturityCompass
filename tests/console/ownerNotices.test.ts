/** The notice at the top of every page about what somebody else did to an account (src/auth/ownerNotices.ts). */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import { noticeWords, passwordSavedText, showOwnerNotices } from "../../src/console/assets/ownerNotices.js";
import { FakeDocument } from "./fakeDom.js";

const ts = new Date(2026, 11, 23, 14, 5).getTime(), when = "23 December 2026, 14:05";
const ada = { username: "ada", roles: ["OWNER"] }, bob = { username: "bob", roles: ["OWNER"] }, max = { username: "max", roles: ["APPROVER"] };
const code = { kind: "new-password", ts, username: "ada", osUser: "maria", codesLeft: 7 }, terminal = `${when}, with the amc command on the computer that keeps this workspace (computer account: maria).`;

function page(name = "home") {
  const doc = new FakeDocument(), main = doc.el("main", {}, [doc.el("p", {}, "The page itself")]);
  doc.body.appendChild(main);
  doc.body.dataset.page = name;
  return { doc, main, box: () => doc.getElementById("ownerNotices"), show: (me: object | null, read: (seen: number[]) => Promise<unknown> = async () => undefined) => showOwnerNotices(me, read, doc as unknown as Document) };
}

describe("the words of a notice", () => {
  test("a password that came with a spare code: everybody closes the vault first, then the password and the codes are replaced", () => {
    const others = noticeWords(code, bob);
    expect(others.title).toBe("A new password was set for ada");
    expect(others.line).toBe(`${when}, with a spare code, in a terminal on the computer that keeps this workspace (computer account: maria). Spare codes left: 7.`);
    expect(others.todo).toMatch(/^Did ada not do this\? .*amc vault passphrase.*amc down, amc up.*New password beside ada.*The other spare codes of ada still work.*"Use a recovery code".*links the phone again.*Take out switches the account off for good\.$/);
    const self = noticeWords(code, ada);
    expect(self.title).toBe("A new password was set for you");
    expect(self.todo).toMatch(/^Was that not you\? .*amc vault passphrase.*amc down, amc up.*"Use a recovery code".*link your phone again.*amc user password ada\.$/);
    for (const reader of [ada, bob]) {
      expect(noticeWords(code, reader).todo).not.toMatch(/Only that|useless/);
      // After the last code there is no list that could still work.
      const last = noticeWords({ ...code, codesLeft: 0 }, reader).todo;
      expect(last).toMatch(/amc vault passphrase.*amc down, amc up.*[Nn]ew password/);
      expect(last).not.toMatch(/still work|recovery code/);
    }
  });

  test("a password from another owner: the person learns who knows it, whatever the role", () => {
    const page = noticeWords({ kind: "new-password", ts, username: "max", by: "ada" }, max);
    expect([page.title, page.line]).toEqual(["A new password was set for you", `${when}, by ada on the Users page.`]);
    expect(page.todo).toMatch(/^ada knows this password\. .*open Your profile and press Change it beside Your password\. .*Talk to somebody else in charge\.$/);
    const command = noticeWords({ kind: "new-password", ts, username: "max", by: "ada", osUser: "maria" }, bob);
    expect([command.line, command.todo]).toEqual([`${when}, by ada with the amc command (computer account: maria).`,
      "You did not expect this? Ask max in person. ada knows the new password until max changes it."]);
  });

  test("a new owner, an owner who is none any more, and a kind that this version does not know", () => {
    const eve = noticeWords({ kind: "new-owner", ts, username: "eve", osUser: "maria" }, bob);
    expect([eve.title, eve.line]).toEqual(["eve is an owner now", terminal]);
    for (const part of ["approve, sign and change every account", "Change role", "Take out", "amc vault passphrase", "amc down, amc up"]) expect(eve.todo).toContain(part);
    const gone = { kind: "owner-gone", ts, username: "ada", osUser: "maria" };
    expect(noticeWords(gone, bob)).toMatchObject({ title: "ada is not an owner any more", line: terminal });
    expect(noticeWords(gone, { ...ada, roles: ["VIEWER"] })).toMatchObject({ title: "You are not an owner here any more", todo: "You did not expect this? Talk to an owner in person." });
    expect(noticeWords({ kind: "new-owner", ts, username: "eve", osUser: "maria" }, max).todo).toBe("You are not an owner here any more. You did not expect this? Talk to an owner in person.");
    expect(noticeWords({ kind: "from-a-later-version", ts, username: "eve", osUser: "maria" }, bob).title).toBe("Something changed for the account eve");
  });
});

describe("the notice on the page", () => {
  test("stands there until the person has read it, and AMC is told exactly which ones stood there", async () => {
    const { doc, main, box, show } = page(), sent: number[][] = [];
    show({ ...bob, ownerNotices: [{ kind: "new-owner", ts: ts + 1, username: "<b>eve</b>", osUser: "maria" }, code] }, async seen => { sent.push(seen); });
    expect(box()!.parent).toBe(main);
    expect(box()!.querySelectorAll("h3").map(title => title.textContent)).toEqual(["<b>eve</b> is an owner now", "A new password was set for ada"]);
    expect(box()!.querySelectorAll("b")).toEqual([]);
    expect(doc.getElementById(box()!.getAttribute("aria-labelledby")!)!.textContent).toBe("Accounts changed");
    // A second look at who is signed in does not double it.
    show({ ...bob, ownerNotices: [code] }, async seen => { sent.push(seen); });
    expect(doc.querySelectorAll("#ownerNotices")).toHaveLength(1);
    box()!.querySelector("button")!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect([sent, box()]).toEqual([[[ts]], null]);
  });

  test("stays and says so when AMC cannot save it, and never covers the sign-in page or a page without news", async () => {
    const { box, show } = page();
    show({ ...bob, ownerNotices: [code] }, async () => { throw new Error("vault closed"); });
    box()!.querySelector("button")!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(box()!.textContent).toContain("AMC could not save that you read this. The notice comes back on the next page.");
    expect(box()!.querySelector("[role]")!.getAttribute("role")).toBe("alert");
    for (const [name, me] of [["login", { ...bob, ownerNotices: [code] }], ["home", bob], ["home", null]] as const) {
      const other = page(name);
      other.show(me);
      expect(other.box()).toBeNull();
    }
  });

  test("every page with the shared session client shows it, also without a network", () => {
    expect(readFileSync("src/console/assets/api.js", "utf8")).toContain('showOwnerNotices(state.me, (seen) => apiPost("/users/notices/read", { seen }))');
    expect(readFileSync("src/console/assets/sw.js", "utf8")).toContain('assetPath("assets/ownerNotices.js")');
  });
});

describe("the button New password on the Users page", () => {
  type Question = { label: string; type?: string; check?: (text: string) => string | null };
  /** The code of the page with stand-ins around it. ada presses the button beside max; null closes a question. */
  async function press(password: string | null, digits: string | null) {
    const app = readFileSync("src/console/assets/app.js", "utf8"), start = app.indexOf("async function renderUsers()");
    const sent: unknown[] = [], asked: Question[] = [], said: string[] = [], pressed: Array<() => Promise<void>> = [], button = { getAttribute: () => "max" };
    const rows = { dataset: {}, querySelectorAll: (which: string) => which === "button[data-password]" ? [button] : [] };
    const page = vm.createContext({ root: {}, window: { location: { pathname: "/console/users" } }, document: { getElementById: (id: string) => id === "userRows" ? rows : {} },
      getCurrentUser: () => ada, apiGet: async () => ({ users: [max] }), apiPost: async (path: string, body: object) => { sent.push([path, body]); },
      card: String, htmlEscape: String, plainCodeHtml: String, userRolesSelect: String, pageRows: () => undefined, passwordSavedText, setStatus: (text: string) => { said.push(text); },
      askInline: async (_beside: object, question: Question) => { asked.push(question); return question.label.startsWith("New password for max") ? password : digits; },
      onAction: (what: object, _event: string, run: () => Promise<void>) => { if (what === button) pressed.push(run); } });
    vm.runInContext(app.slice(start, app.indexOf("\n}\n", start) + 2), page);
    await (page.renderUsers as () => Promise<void>)();
    await pressed[0]!();
    return { sent, asked, said };
  }

  test("sends each answer in its own field, and a closed question sends nothing", async () => {
    const { sent, asked, said } = await press("max-new-pass-123", "123456");
    expect(sent).toEqual([["/users/password", { username: "max", password: "max-new-pass-123", oneTimeCode: "123456" }]]);
    expect([asked[0]!.type, asked[0]!.check!("eleven-char"), asked[0]!.check!("twelve-chars")]).toEqual(["password", "Use at least 12 characters.", null]);
    expect(said).toEqual([passwordSavedText("max", false)]);
    for (const [password, digits] of [[null, "123456"], ["max-new-pass-123", null]] as const) expect((await press(password, digits)).sent).toEqual([]);
  });
});
