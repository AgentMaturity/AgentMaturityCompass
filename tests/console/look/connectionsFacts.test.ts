import { expect, test } from "vitest";
import { ais, amount, buckets, hooks, tools, skills, when } from "../../../src/console/assets/connections/facts.js";

test("the same key has one line, and an unavailable store is never empty", () => {
  const credential = { configured: true, ref: "shared", source: "file" };
  const can = { providers: ["openai", "openai-responses"].map(id => ({ id, credential })) };
  expect(ais({ can })).toMatchObject([{ name: "OpenAI", id: "key:openai" }]);
  expect(ais({ can, keys: { store: "locked", companies: [{ id: "openai", saved: null }] } })).toEqual([]);
});

test("the personal order includes local models without calling them and stops apply to one company", () => {
  const state = { about: { order: [{ provider: "ollama", model: "<b>" }] }, can: { providers: [{ id: "ollama" }] },
    plan: { state: "connected", renews: true }, keys: { companies: [{ id: "openrouter", saved: true, name: "OpenRouter" }] },
    stop: { kills: [{ scope: { kind: "provider", id: "openrouter" }, mode: "stop_all" }] } };
  expect(ais(state)).toMatchObject([
    { ai: "<b>", rank: 1, text: expect.stringContaining("Some models") },
    { fig: "Stopped", text: "Text goes to OpenRouter, then to the AI you pick." },
    { fig: "Only you", text: "Text goes to OpenAI." }
  ]);
});

test("show partial prices, never charge zero for unknown requests", () => {
  const rows = buckets([{ key: "openai", usd: null, unknownRequests: 1, requests: 1 },
    { key: "openai-responses", usd: 2.1, estimate: true, unknownRequests: 0, requests: 1 }]);
  expect(rows).toHaveLength(1);
  expect(amount(rows[0])).toBe("About $2.10 (partial)");
  expect(amount({ requests: 1, usd: null })).toBe("Cost unknown");
  expect(amount({ requests: 0 })).toBe("No questions");
  expect(amount({ requests: 1, usd: 0 })).toBe("$0.00");
});

test("one folder for two tools, closed for changes during a partial stop", () => {
  const list = ["fs.read", "fs.write"].map(name => ({ name, paths: ["./Letters/**"] }));
  expect(tools({ can: { scope: { tools: list, ready: true } }, stop: { kills: [{ scope: { kind: "workspace" }, mode: "stop_new_effects" }] } }))
    .toMatchObject([{ name: "Letters", tools: list, fig: "Only reading" }]);
  expect(skills([])).toBe("No skill yet.");
  expect(skills([{ state: "refused" }, { state: "waiting" }, { state: "changed" }])).toBe("Two skills. 1 to read. 1 stopped after a file changed. 1 out of use.");
});

test("only today's records show just a time", () => {
  const now = new Date(2026, 11, 23, 12, 10).getTime();
  expect(when(now, now)).toBe("12:10");
  expect(when(now - 86400000, now)).toBe("22 December 2026, 12:10");
  expect(when(now + 86400000, now, true)).toBe("24 December 2026");
  expect(when(null, now)).toBe("Time unknown");
});

test("history says nothing about a running process, and an empty qualification list allows observation only", () => {
  const status = { codingHookProviders: [{ provider: "gemini-cli", control: true, label: "Gemini CLI", qualifiedVersions: [] }] };
  const read = (state: string, ...reasonCodes: string[]) => hooks({ status, health: { "gemini-cli": {
    status: state, reasonCodes, installation: { state: "installed" } } } })[0];
  expect(read("awaiting_first_event")).toMatchObject({ control: false, text: "AMC waits for the first action." });
  expect(read("fail_closed", "HOOK_EVIDENCE_UNAVAILABLE")).toMatchObject({ problem: false, text: "AMC could not read its records." });
  expect(read("fail_closed", "HOOK_EVIDENCE_INTEGRITY_FAILED")?.text).toContain("Open Evidence");
  expect(read("not_installed")?.text).toBe("AMC does not watch it.");
});

import { delivery } from "../../../src/console/assets/connections/messages.js";
import { installation, instructions } from "../../../src/console/assets/connections/plug.js";

test("only the named destination counts even on a 200", () => {
  const c = { channelId: "ops", name: "Teams" }, now = Date.now(), sent = { channelId: "ops" };
  expect(delivery(c, { dispatched: [sent] }, now)).toContain("AMC sent a test");
  expect(delivery(c, { dispatched: [{ channelId: "other" }], queued: [], skipped: [] }, now)).toContain("sent nothing");
  expect(delivery(c, { queued: [sent] }, now)).toContain("tries again");
  for (const [why, word] of [["disabled","switched off"],["missing-secret","key store"],["owner-mode-required","sends nothing"],
    ["dispatch-artifacts-missing","write down"],["unsupported-event","cannot show"],["other","could not send"]] as const)
    expect(delivery(c, { skipped: ["ops:"+why] }, now)).toContain(word);
});

test("setup uses supported modes and refuses unsafe text in commands or tool rules", () => {
  expect(installation({ mode:"control", dry:true }, { provider:"codex", control:false })).toBe("amc connect hooks install --provider codex --mode observe --dry-run");
  expect(installation({ mode:"control" }, { provider:"pi", control:true })).toContain("--mode control");
  for (const text of ["../secret", "a/**", "a\nnext", ".amc", "/etc", "a;id"]) expect(instructions("folder",text,false)).toBeNull();
  expect(instructions("folder","My letters",true)).toContain("fs.write");
  expect(instructions("web","clinic.example.org",false)).toContain("hostAllowlist");
  expect(instructions("web","http://host",false)).toBeNull();
  expect(instructions("mcp","tool;id",false)).toBeNull();
});

test("expired control and unverified evidence cannot report a healthy watch", () => {
  const h = { provider: "claude-code", status: "fail_closed", mode: "control", installation: { state: "expired", expiresAt: null },
    evidence: { lastEvent: null }, reasonCodes: ["HOOK_INSTALLATION_EXPIRED"] };
  const status = { codingHookProviders: [{ provider: h.provider, label: "Claude Code", control: true, qualifiedVersions: ["2"] }] };
  const read = (reason: string) => hooks({ status, health: { [h.provider]: { ...h, reasonCodes: [reason] } } })[0];
  expect(read("HOOK_INSTALLATION_EXPIRED")).toMatchObject({ control: true, problem: true, text: expect.stringContaining("Claude Code takes no question") });
  for (const [reason, words] of [["HOOK_INSTALLATION_DRIFTED","settings changed"],["HOOK_INSTALLATION_INVALID","incomplete"],
    ["HOOK_EVENT_METADATA_INVALID","cannot read the last record"]] as const) expect(read(reason)?.text).toContain(words);
  expect(hooks({ status, health: { [h.provider]: null } })[0]?.text).toContain("could not read");
  expect(hooks({ status })[0]?.text).toContain("Checking");
});

test("a missing stop check closes access, and untrusted tool groups stay out", () => {
  const can = { providers: [], scope: { ready: true, tools: [{ name:"http.fetch", hosts:["news.example.org"] }] } };
  const group = { groupIdentity:"mcp-server:letters", label:"Letters", kind:"mcp-server", tools:[{ name:"read" }] };
  const read = (status: string) => tools({ can, stop:{ unverifiable:1 }, tools:{ integrity:{ status }, groups:[group] } });
  expect(read("untrusted")).toMatchObject([{ name:"news.example.org", stop:"Stopped" }]);
  expect(read("trusted")[1]).toMatchObject({ name:"Letters", text:"One tool in the terminal." });
  expect(skills(null)).toContain("could not read");
});
