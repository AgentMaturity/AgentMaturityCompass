import { expect, test } from "vitest";
import { identity, configured } from "../../../src/console/assets/profile/facts.js";

test("a profile describes this sign-in and only the things the role allows", () => {
  const issuedTs = new Date(2026, 11, 23, 22, 0).getTime();
  const facts = identity({ username: "<b>", roles: ["OWNER", "AUDITOR"], issuedTs, expiresTs: issuedTs + 28800000 });
  expect(facts.roles).toBe("Owner, Auditor");
  expect(facts.window).toBe("Since 23 December 2026, 22:00. Ends by itself on 24 December 2026, 06:00.");
  expect(facts.length).toBe("8 hours");
  expect(facts.name).toBe("<b>");
  expect(identity({ roles: ["VIEWER"] }).window).toBe("AMC cannot tell when this sign-in ends.");
  expect(identity({ roles: ["APPROVER"] }).may).toHaveLength(1);
  expect(identity({ roles: ["OPERATOR"] }).may).toHaveLength(0);
  expect(identity({ roles: ["AUDITOR"] }).may).toHaveLength(1);
});

test("each configured key appears once, a local server or a stub alone says nothing", () => {
  const credential = { configured: true, ref: "same" };
  expect(configured({ providers: [{ id: "openai", credential }, { id: "openai-responses", credential },
    { id: "chatgpt", plan: true }, { id: "ollama", local: true }, { id: "stub", local: true }] })).toEqual(["OpenAI", "ChatGPT plan"]);
  expect(configured({ providers: [] })).toEqual([]);
  expect(configured(null)).toBeNull();
});

import { checkView, person, states } from "./selfChecks.js";
import { view, acts } from "../../../src/console/assets/profile/view.js";

test("the badge, role links and sign-in help use account data", () => {
  for (const state of states) checkView(view({ me: person, ...state }), "profile", acts);
  const page = String(view({ me: person, ais: ["A", "B"] }));
  expect(page).toContain("&lt;b&gt;Jo");
  expect(page).toContain("How to use another phone");
  expect(page).not.toContain("Sign out everywhere");
  const operator = String(view({ me: { ...person, roles: ["OPERATOR"] }, ais: [] }));
  expect(operator).toContain("Add a second step");
  expect(operator).not.toContain("How to use another phone");
  expect(String(view({ me: person, ais: null }))).toContain("cannot read");
});

test("a signature name does not become a terminal username and all sessions can be ended", () => {
  const me = { ...person, username: "jo", fullName: "<b>Jo Kay", createdTs: 1000 };
  const sessions = Array.from({ length: 100 }, (_, i) => ({ id: String(i), since: i, until: i + 1000, here: i === 0 }));
  const page = checkView(view({ me, sessions, about: { lines: [{}] }, used: [{ chat: "one&two", at: 100, kinds: ["work"] }] }), "profile", acts);
  expect(page).toContain("&lt;b&gt;Jo Kay");
  expect(page).toContain("amc user password jo");
  expect(page.match(/data-act="endSession"/g)).toHaveLength(100);
  expect(page).toContain("End all the others");
  expect(page).toContain("./connect?what=ai");
  expect(page).toContain("1 line");
  expect(page).toContain("./chat?chat=one%26two");
  expect(page).not.toContain('data-act="name"');
  const empty = String(view({ me: { ...person, createdTs: 1 }, sessions: [], about: { lines: [] }, used: [] }));
  expect(empty).toContain('data-act="name"');
  expect(empty).not.toContain("End all the others");
  expect(empty).toContain("No saved lines");
  expect(String(view({ me, sessions: null, about: null, used: null }))).toContain("cannot read your sign-ins");
});

import { afterEach, vi } from "vitest";
import { start } from "../../../src/console/assets/look/frame.js";
import * as requests from "../../../src/console/assets/api.js";
import "../../../src/console/assets/profile.js";

vi.mock("../../../src/console/assets/look/frame.js", () => ({ start: vi.fn() }));
vi.mock("../../../src/console/assets/look/places.js", () => ({ workspaceName: () => "Local" }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function profile() {
  const { load } = vi.mocked(start).mock.calls[0]![0] as unknown as { load: (api: object) => Promise<Record<string, unknown>> };
  const api = { me: person, state: {} as Record<string, unknown>, draw: vi.fn((patch: object) => Object.assign(api.state, patch)) };
  const pending = new Map<string, { resolve: (data: object) => void; reject: (error: Error) => void }>();
  const read = (path: string) => new Promise<object>((resolve, reject) => { pending.set(path, { resolve, reject }); });
  vi.spyOn(requests, "apiGet").mockImplementation(read);
  vi.spyOn(requests, "apiNativeRequest").mockImplementation(read);
  vi.stubGlobal("location", { hostname: "localhost" });
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: vi.fn() });
  return { api, pending, open: async () => { api.state = await load(api); } };
}

test("Profile appears before all four replies and a failure stays in its own section", async () => {
  const { open, pending, api } = profile();
  await open();
  expect(pending.size).toBe(4);
  expect(String(view(api.state))).toContain("&lt;b&gt;Jo");
  pending.get("/api/v1/about-you")!.resolve({ lines: [{}] });
  await vi.waitFor(() => expect(String(view(api.state))).toContain("1 line"));
  expect(api.state).not.toHaveProperty("sessions");
  pending.get("/auth/sessions")!.reject(new Error("unavailable"));
  pending.get("/api/v1/native-tasks/options")!.resolve({ providers: [{ id: "chatgpt", plan: true }] });
  pending.get("/api/v1/about-you/used")!.resolve({ chats: [{ chat: "one", at: 100, kinds: ["work"] }] });
  await vi.waitFor(() => expect(api.draw).toHaveBeenCalledTimes(4));
  const page = String(view(api.state));
  for (const text of ["AMC cannot read your sign-ins now.", "ChatGPT plan", "./chat?chat=one", "1 line"]) expect(page).toContain(text);
});

test.each(["reload", "sign out"])("Profile discards a late reply after %s", async operation => {
  const { open, pending, api } = profile();
  vi.spyOn(Date, "now").mockReturnValue(10);
  await open();
  const old = pending.get("/auth/sessions")!;
  if (operation === "reload") { vi.mocked(Date.now).mockReturnValue(20); await open(); }
  else api.state = { signedOut: true };
  old.resolve([{ id: "old" }]);
  await new Promise(resolve => setImmediate(resolve));
  expect(api.draw).not.toHaveBeenCalled();
});
