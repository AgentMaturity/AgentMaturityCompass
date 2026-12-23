import { afterEach, expect, test, vi } from "vitest";
import { acts, view } from "../../../src/console/assets/profile/view.js";
import { person } from "./selfChecks.js";

afterEach(() => vi.unstubAllGlobals());

test.each(["OPERATOR", "AUDITOR", "APPROVER", "VIEWER"])("%s sees who connects an AI", role => {
  const page = String(view({ me: { ...person, roles: [role] } }));
  expect(page).not.toContain("Connect an AI");
  expect(page).toContain("An owner connects AIs and accounts here.");
  expect(String(view({ me: person }))).toContain("Connect an AI");
  expect(String(view({ me: person, remote: true }))).not.toContain("Connect an AI");
});

test("only a signed-in owner can issue a LAN sign-in code", () => {
  expect(String(view({ me: person }))).toContain('data-act="pair"');
  for (const patch of [{ roles: ["OPERATOR"] }, { userId: "local-demo" }, { userId: "bootstrap-admin" }, { thisComputer: true }]) {
    expect(String(view({ me: { ...person, ...patch } }))).not.toContain('data-act="pair"');
  }
});

test.each([true, false])("the owner requests a ten-minute login code with pairing enabled=%s", async enabled => {
  const api = { me: person, state: { saving: false }, set: vi.fn(), ask: vi.fn(), toast: vi.fn() };
  const calls: unknown[] = [];
  vi.stubGlobal("window", { location: { pathname: "/console/profile" } });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/auth/me") return Response.json(person);
    calls.push([path, init.method, JSON.parse(String(init.body))]);
    return enabled ? Response.json({ mode: "LAN_LOGIN", pairingId: "stand-in", expiresTs: Date.now() + 600000,
      code: String(Math.floor(1e8 + Math.random() * 1e8)) }) : Response.json({ error: "pairing is not enabled" }, { status: 400 });
  });
  await acts.pair("", null, api);
  expect(calls).toEqual([["/pair/create", "POST", { ttlSeconds: 600 }]]);
  expect(api.ask.mock.calls.length).toBe(enabled ? 1 : 0);
  if (!enabled) expect(api.toast.mock.calls[0]?.[0]).toContain("LAN");
  expect(JSON.stringify(api.set.mock.calls)).not.toMatch(/\d{8}/);
});
