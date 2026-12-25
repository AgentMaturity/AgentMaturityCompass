import { expect, test } from "vitest";
import { accountContent, accountNeeded, accountView, keepMyWork, practiceView } from "../../../src/console/assets/look/parts/account.js";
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
  expect(sheet).toContain("Type this in the terminal.");
  expect(sheet).toContain('data-act="amc-copy" data-val="amc account"');
  expect(sheet).toContain("Not now");
  expect(String(accountContent("Keep my work", me, true))).toContain("./keep-my-work");
  expect(String(accountContent("Open", { ...me, account: true }, false))).toContain("./login");
});
test("a page without an account says what will stand there and how to get it", () => {
  const agents = String(accountView("fleet", "Agents", false));
  expect(agents).toContain("<h1>Your agents will stand here.</h1>");
  expect(agents).toContain("Type this in the terminal.");
  expect(agents).toContain('data-act="amc-copy" data-val="amc account"');
  expect(agents).toContain('href="./chat"');
  const mac = String(accountView("fleet", "Agents", true));
  expect(mac).toContain('href="./keep-my-work"');
  expect(mac).not.toContain("terminal");
  // A page that nobody described still says its own name, and never as code.
  expect(String(accountView("constructor", "<b>Benchmarks</b>", false))).toContain("<h1>&lt;b&gt;Benchmarks&lt;/b&gt; needs an account.</h1>");
});
test("the example says what will stand on a page that needs an own AMC, and never asks for a sign-in", () => {
  for (const [page, words] of Object.entries({ "about-you": "What AMC remembers about you will stand here.", skills: "Your skills will stand here.",
    bring: "Your things from other assistants will stand here.", users: "The people you work with will stand here.", profile: "You will stand here.",
    "house-rules": "The rules of the house will stand here.", example: "A clinic, from the question to the sealed file." })) {
    const terminal = String(practiceView(page, page, false));
    expect(terminal, page).toContain(`<h1>${words}</h1>`);
    expect(terminal, page).toContain('data-act="amc-copy" data-val="amc"');
    expect(terminal, page).not.toMatch(/amc account|sign in|\.\/login/i);
    expect(String(practiceView(page, page, true)), page).toContain('href="./open-my-workspace"');
  }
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
