import { expect, test } from "vitest";
import { accountContent, accountNeeded, keepMyWork } from "../../../src/console/assets/look/parts/account.js";
import { noticeWords } from "../../../src/console/assets/ownerNotices.js";

const me = { thisComputer: true, account: false, username: "<b>", roles: ["OPERATOR"] };
test("only the first person sees an invitation, without an interruption", () => {
  for (const other of [null, { ...me, account: true }, { ...me, thisComputer: false }]) expect(String(keepMyWork(other))).toBe("");
  const line = String(keepMyWork(me));
  expect(line).toContain("Kept on this computer.");
  expect(line).toContain("Keep my work");
  expect(line).toContain('data-act="amc-account"');
});
test("only the precise refusal needs an account, with different next steps by computer and account", () => {
  expect(accountNeeded({ code: "ACCOUNT_NEEDED", status: 403 })).toBe(true);
  expect(accountNeeded({ code: "ACCOUNT_NEEDED", status: 401 })).toBe(false);
  expect(accountNeeded({ code: "OTHER", status: 403 })).toBe(false);
  const sheet = String(accountContent("Replace <b>", me, false, "A key from Anthropic is saved already. To replace it, make an account."));
  expect(sheet).toContain("Replace &lt;b&gt;");
  expect(sheet).toContain("A key from Anthropic");
  expect(sheet).toContain("This needs an account, so that AMC knows who decided.");
  expect(sheet).toContain("AMC takes everybody who uses this computer account for one person.");
  expect(sheet).toContain("Type amc account in the terminal.");
  expect(sheet).toContain("Not now");
  expect(String(accountContent("Keep my work", me, true))).toContain("./keep-my-work");
  expect(String(accountContent("Open", { ...me, account: true }, false))).toContain("./login");
});
test("every chat-link notice gives its time without claiming who opened it", () => {
  for (const count of [1, 100]) {
    for (let index = 0; index < count; index++) {
      const ts = Date.now() + (index - 1) * 86400000;
      const words = noticeWords({ kind: "chat-link", ts, username: me.username }, me);
      expect(words.title).toBe("A chat link was used on this computer");
      expect(words.line).toContain(new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
      expect(words.line).not.toMatch(/undefined|<b>/);
    }
  }
});
