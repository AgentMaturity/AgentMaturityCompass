import { afterEach, expect, test, vi } from "vitest";
import { whoami } from "../../../src/console/assets/api.js";
import { draft, keepDraft } from "../../../src/console/assets/chat/bar.js";
import { begin, options, skills, used } from "../../../src/console/assets/chat/server.js";

afterEach(() => vi.unstubAllGlobals());

function tab() {
  const data = new Map<string, string>();
  const path = { pathname: "/console/chat" };
  const win = Object.assign(new EventTarget(), { location: path });
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", path);
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k)
  });
  const person = { userId: "a", createdTs: 1, roles: ["OWNER"], nativeCsrfToken: "a", thisComputer: false };
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/auth/me")) return Response.json(person);
    if (url.includes("/options")) return Response.json({ ok: true, data: { nativeCsrfToken: person.nativeCsrfToken } });
    return Response.json({ code: "NATIVE_CSRF_REQUIRED" }, { status: 403 });
  });
  return { path, person, calls, win };
}

test("a draft belongs to one workspace, account and chat across sign-ins", async () => {
  const { path, person } = tab();
  await whoami();
  keepDraft("new", "first question");
  keepDraft("other", "other question");
  path.pathname = "/w/second/console/chat";
  expect(draft("new")).toBe("");
  path.pathname = "/console/chat";
  person.userId = "b";
  await whoami();
  expect(draft("new")).toBe("");
  person.userId = "a";
  person.createdTs++;
  await whoami();
  expect(draft("other")).toBe("");
  person.createdTs--;
  person.nativeCsrfToken = "next";
  await whoami();
  expect(draft("new")).toBe("first question");
  expect(draft("other")).toBe("other question");
});

test("a change of session cannot authorize a retry from the open page", async () => {
  const { person, calls, win } = tab();
  const ended = vi.fn();
  win.addEventListener("amc-session-ended", ended);
  await whoami();
  await options();
  person.nativeCsrfToken = "b";
  await expect(begin({ provider: "stub", prompt: "Hello" })).rejects.toBeDefined();
  expect(calls.filter(path => path.endsWith("native-tasks"))).toHaveLength(1);
  expect(ended).toHaveBeenCalledOnce();
});

test("a person without an account makes no request for skills or personal lines", async () => {
  const { person, calls } = tab();
  person.thisComputer = true;
  await whoami();
  expect(await skills()).toEqual([]);
  expect(await used("chat-id", 1)).toEqual([]);
  expect(calls).toEqual(["/auth/me"]);
});
