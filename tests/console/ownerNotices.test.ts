/** The notice at the top of every page about what somebody else did to an account (src/auth/ownerNotices.ts). */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { noticeWords, showOwnerNotices } from "../../src/console/assets/ownerNotices.js";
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
  test("a password that came with a spare code: the others learn what stops a person who holds the list, and ada what makes it useless", () => {
    const others = noticeWords(code, bob);
    expect(others.title).toBe("A new password was set for ada");
    expect(others.line).toBe(`${when}, with a spare code, in a terminal on the computer that keeps this workspace (computer account: maria). Spare codes left: 7.`);
    for (const part of ["Did ada not do this?", "The spare codes of ada still work", '"Use a recovery code"', "links the phone again", "Revoke switches the account off for good"]) expect(others.todo).toContain(part);
    const self = noticeWords(code, ada);
    expect(self.title).toBe("A new password was set for you");
    for (const part of ["Was that not you?", "link your phone again", "amc user password ada"]) expect(self.todo).toContain(part);
    // After the last code there is no list that could still work.
    for (const reader of [ada, bob]) expect(noticeWords({ ...code, codesLeft: 0 }, reader).todo).not.toMatch(/still work|recovery code/);
  });

  test("a password from another owner: the person learns who knows it, whatever the role", () => {
    const page = noticeWords({ kind: "new-password", ts, username: "max", by: "ada" }, max);
    expect([page.title, page.line]).toEqual(["A new password was set for you", `${when}, by ada on the Users page.`]);
    expect(page.todo).toMatch(/^ada knows this password\. .*amc user password max .*Talk to somebody else in charge\.$/);
    const command = noticeWords({ kind: "new-password", ts, username: "max", by: "ada", osUser: "maria" }, bob);
    expect([command.line, command.todo]).toEqual([`${when}, by ada with the amc command (computer account: maria).`,
      "You did not expect this? Ask max in person. ada knows the new password until max changes it."]);
  });

  test("a new owner, an owner who is none any more, and a kind that this version does not know", () => {
    const eve = noticeWords({ kind: "new-owner", ts, username: "eve", osUser: "maria" }, bob);
    expect([eve.title, eve.line]).toEqual(["eve is an owner now", terminal]);
    for (const part of ["approve, sign and change every account", "Set roles", "Revoke", "amc vault passphrase"]) expect(eve.todo).toContain(part);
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
