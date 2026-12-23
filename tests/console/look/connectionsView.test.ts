import { existsSync } from "node:fs";
import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/connections/view.js";
import { acts } from "../../../src/console/assets/connections/actions.js";

const first = { me: { roles: ["OWNER"] }, can: { providers: [] }, keys: { store: "open", companies: [] },
  plan: { state: "disconnected" }, about: { order: [], work: {}, companies: [] }, stop: { kills: [] },
  tools: { integrity: { status: "trusted" }, groups: [] }, health: {}, usage: { known: true, total: { requests: 0 }, day: [] },
  status: { codingHookProviders: [], signature: { reason: "integrations config missing" }, status: { channels: [] } } };
const one = { ...first, keys: { store: "open", companies: [{ id: "anthropic", name: "<b>Claude", from: "file", saved: true }] } };
const verify = (state: object): string => {
  const text = String(view(state));
  expect(text.match(/<h1\b/g)).toHaveLength(1);
  expect(text.match(/class="btn go\b/g) ?? []).toHaveLength(1);
  expect(text).not.toMatch(/undefined|null|NaN|\[object|<h[1-6][^>]*>\s*<\/h|<b>Claude|href="\//);
  for (const [, name] of text.matchAll(/data-act="([^"]+)"/g)) if (!name!.startsWith("amc-")) expect(Object.hasOwn(acts, name!), name).toBe(true);
  for (const [, path] of text.matchAll(/href="\.\/([\w-]+)/g)) expect(existsSync(`src/console/pages/${path}.html`), path).toBe(true);
  for (const [field] of text.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
    expect(field).toContain('id="');
    expect(field).toContain('name="');
  }
  return text;
};

test("the board counts only known connections", () => {
  expect(verify(first)).toContain("Nothing is connected yet.");
  expect(verify(one)).toContain("&lt;b&gt;Claude");
  expect(verify({ ...first, tools: null })).not.toContain("Nothing is connected");
  expect(verify({ ...first, keys: { store: "locked", companies: [], reason: "Unlock first" } })).toContain("Unlock first");
});

test("AI plates and one connection show real choices, with no promises about automatic fallback", () => {
  expect(verify({ ...first, view: "ais" })).toContain("way=chatgpt");
  expect(verify({ ...one, view: "one", open: "key:anthropic" })).toContain("Test the key");
  expect(verify({ ...one, view: "one", open: "key:unknown" })).toContain("AMC does not know");
  expect(verify({ ...one, view: "one", open: "chatgpt", plan: { state: "connected", renews: true } })).toContain("Manage usage");
  expect(verify({ ...one, view: "ais", keys: { companies: Array.from({ length: 100 }, (_, i) =>
    ({ id: "key" + i, name: "a".repeat(1000), saved: true })) } })).not.toContain("goes on by itself");
});

const codex = { provider: "codex", label: "Codex", control: false, qualifiedVersions: [] };
const full = { ...one, status: { codingHookProviders: [codex], signature: { valid: true },
  status: { channels: [{ id: "ops", type: "teams", enabled: true, routedEvents: ["INCIDENT_CLOSED"] }] } },
  health: { codex: { status: "not_installed", reasonCodes: [], repairCommands: [], installation: { state: "not-installed" }, evidence: { lastEvent: null } } },
  can: { providers: [], scope: { ready: true, tools: [{ name: "fs.read", paths: ["./Letters/**"] }] } } };

test("the board and each detail keep working with real answers and partial failures", () => {
  expect(verify(full)).toContain("Only watch. AMC cannot refuse here.");
  expect(verify({ ...full, status: null })).toContain("programs and messages");
  expect(verify({ ...full, can: null })).toContain("Programs AMC can watch");
  expect(verify({ ...full, view: "one", open: "tools:folder:./Letters/**" })).toContain("fs.read");
  expect(verify({ ...full, view: "one", open: "hook:codex" })).toContain("Look for a record");
  for (const state of [{ view: "one", open: "channel:ops" }, { view: "messages" }]) {
    for (const role of ["OWNER","OPERATOR","VIEWER","APPROVER","AUDITOR"]) {
      expect(verify({ ...full, ...state, me: { roles: [role] } }).includes("Send a test message")).toBe(["OWNER","OPERATOR"].includes(role));
    }
    expect(verify({ ...full, ...state, can: { ...full.can, demo: true } })).not.toContain("Send a test message");
    // In a browser the next step is a command in the terminal, so this page has no green button.
    expect(String(view({ ...full, ...state, me: { roles: ["OPERATOR"], thisComputer: true } }))).toContain("amc account");
  }
});

test("a person without an account sees empty places, never folders or programs they did not connect", () => {
  const me = { roles: ["OPERATOR"], thisComputer: true };
  const tools = { integrity: { status: "trusted" }, groups: [{ name: "fs.read", tools: [{ name: "fs.read", allow: { paths: ["workspace"] } }] }] };
  const text = verify({ ...first, me, tools });
  expect(text).toContain("Nothing is connected yet.");
  expect(text.match(/This needs an account\./g)).toHaveLength(3);
  expect(text).toContain("Ask a question");
  expect(text).not.toMatch(/Unavailable in Chat|Put them in order/);
  expect(verify({ ...one, me })).toMatch(/One connection\.[\s\S]*Put them in order/);
  const locked = String(view({ ...first, me, view: "agent" }));
  expect(locked).toContain("This needs an account.");
  expect(locked).toContain("amc account");
});

test("connect offers setup instructions without starting a program or granting access", () => {
  for (const view of ["wall","bring","ai"]) verify({ ...full, view });
  for (const kind of ["folder","web","mcp"]) expect(verify({ ...full, view: "tool", kind })).toContain("Show me the line");
  for (const app of ["codex","own"]) {
    const page = verify({ ...full, view: "agent", app, mode: "control" });
    expect(page).not.toMatch(/Start watching|--mode control/);
    expect(page).toContain(app === "own" ? "Copy both lines" : "only watches");
  }
});

test("sign-in, loading, offline, unknown state and full stop", () => {
  expect(verify({ signedOut: true })).toContain("Sign in");
  expect(String(view({ loading: true }))).toContain("Checking connections");
  expect(verify({ ...full, can: null, status: null, tools: null })).toContain("Try again");
  expect(verify({ ...full, stop: { kills: [{ scope: { kind: "workspace" }, mode: "stop_all" }] } })).toContain("Stopped");
  const offline = String(view({ ...full, offline: true, now: Date.now() }));
  expect(offline).toContain("AMC did not answer");
  expect(offline).toContain("<div inert>");
});
