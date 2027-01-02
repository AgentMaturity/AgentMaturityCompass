import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/login/actions.js";
import { noticeWords } from "../../../src/console/assets/ownerNotices.js";

function page() {
  const replace = vi.fn();
  const location = { pathname: "/console/login", search: "", replace };
  vi.stubGlobal("window", { location });
  vi.stubGlobal("location", location);
  const elements = { username: { value: "ada" }, password: { value: crypto.randomUUID() }, setupCode: { value: "" } };
  const api = { state: { step: "password", owner: false }, draw: vi.fn() };
  return { elements, api, replace };
}
afterEach(() => { vi.unstubAllGlobals(); });

test("an uncertain creation clears the form and does not resubmit the link", async () => {
  const { api, elements } = page();
  api.state = { step: "first", owner: true };
  elements.setupCode.value = crypto.randomUUID().replaceAll("-", "");
  let sent = 0;
  vi.stubGlobal("fetch", async () => {
    sent++;
    return Response.json({ error: "unknown" }, { status: 500 });
  });
  await acts.login!({ elements }, api);
  expect(elements.setupCode.value.length + elements.password.value.length).toBe(0);
  await acts.login!({ elements }, api);
  expect(sent).toBe(1);
});

test.each(["challenge", "name", "id"])("the password step checks the same person by %s", async mismatch => {
  const { api, elements, replace } = page();
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/auth/login") return mismatch === "challenge" ? Response.json({ check: true }, { status: 202 })
      : Response.json({ ok: true, user: { username: "ada", userId: "one" } });
    return Response.json({ username: mismatch === "id" ? "ada" : "bob", userId: mismatch === "name" ? "one" : "two", roles: ["VIEWER"], step: "code" });
  });
  await acts.login!({ elements }, api);
  expect(replace).not.toHaveBeenCalled();
  expect(api.draw).toHaveBeenCalledWith(expect.objectContaining({ step: "unavailable" }));
  expect(elements.password.value.length).toBe(0);
});

test("account notices never turn a name into an option", () => {
  const notice = { kind: "new-password", username: "--help", by: "owner", ts: 1 };
  expect(noticeWords(notice, { username: notice.username }).todo).not.toContain("password --help");
});

test("an expired read notifies the page before the rejected request reaches its caller", async () => {
  page();
  const { apiGet, whoami } = await import("../../../src/console/assets/api.js");
  vi.stubGlobal("fetch", async (path: string) => path === "/auth/me"
    ? Response.json({ username: "ada", userId: "one", roles: ["VIEWER"] })
    : Response.json({ error: "expired" }, { status: 401 }));
  await whoami();
  const win = new EventTarget();
  const ended = vi.fn();
  win.addEventListener("amc-session-ended", ended);
  Object.assign(win, { location: { pathname: "/console/profile" } });
  vi.stubGlobal("window", win);
  await expect(apiGet("/status")).rejects.toMatchObject({ status: 401 });
  expect(ended).toHaveBeenCalledOnce();
});

test.each([["chat?chat=abc", "Sign in to open this chat."], [undefined, "Welcome back."]])("login explains the destination %s", async (next, title) => {
  page();
  const { view } = await import("../../../src/console/assets/login/view.js");
  expect(String(view({ step: "password", next }))).toContain(title);
});

test.each([true, false])("the own password form reflects whether this window kept the first password (%s)", async kept => {
  page();
  const { view } = await import("../../../src/console/assets/login/view.js");
  const html = String(view({ step: "own", locked: "guest", madeBy: "ada", given: kept ? "temporary-value" : undefined }));
  expect(html).toContain("Choose a password of your own");
  expect(html.includes("The password you were given")).toBe(!kept);
  expect(html).not.toContain("temporary-value");
});

test.each([true, false])("a first password change returns to the chat or follows the other window, signed in %s", async signedIn => {
  const { elements, api, replace } = page(), reload = vi.fn();
  Object.assign(location, { search: "?next=chat%3Fchat%3Dabc", reload });
  Object.assign(api.state, { given: "temporary-password" });
  vi.stubGlobal("fetch", async () => signedIn ? Response.json({ signedIn }) : Response.json({ code: "NOTHING_TO_CHOOSE", error: "Already chosen" }, { status: 409 }));
  await acts.own({ elements }, api);
  expect(elements.password.value).toBe("");
  if (signedIn) expect(replace).toHaveBeenCalledWith("./chat?chat=abc");
  else expect(reload).toHaveBeenCalledOnce();
});
