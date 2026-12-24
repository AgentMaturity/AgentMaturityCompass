import { expect, test } from "vitest";
import { ais, amount, buckets, hooks, pick, tools, skills, when } from "../../../src/console/assets/connections/facts.js";
import { useNames } from "../../../src/console/assets/chat/ais.js";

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

test("two AIs of one company have a line each, with one price and the place in the order", () => {
  const order = [{ provider: "anthropic", model: "small" }, { provider: "ollama", model: "here" }, { provider: "anthropic", model: "large" }];
  const state = { about: { order }, can: { providers: [{ id: "ollama" }] }, keys: { companies: [{ id: "anthropic", saved: true, name: "Anthropic" }] },
    usage: { company: [{ key: "anthropic", usd: 2, requests: 3, unknownRequests: 0 }] } };
  useNames([{ ...order[0], called: "Quick one" }]);
  try {
    const list = ais(state);
    expect(list.map(({ id, ai, rank, fig }: Record<string, unknown>) => [id, ai, rank, fig])).toEqual([
      ["key:anthropic", "Quick one", 1, "$2.00"], ["local:ollama", "here", 2, ""], ["key:anthropic:large", "large", 3, ""]]);
    expect(list[0].text).toBe("small. Text goes to Anthropic.");
    expect(pick(list, "key:anthropic:large")).toBe(list[2]);
    expect(pick(list, "key:anthropic:gone")).toBe(list[0]);
    expect(pick(list, "key:openai")).toBeUndefined();
    expect(pick(list, null)).toBeUndefined();
  } finally { useNames([]); }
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
  for (const path of ["**", "./**"]) expect(tools({ can: { scope: { tools: [{ name: "fs.read", paths: [path] }], ready: true } } }))
    .toMatchObject([{ path, name: "The workspace folder" }]);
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

import { canManage, ends, notice, refusal, testResult, watchRecord } from "../../../src/console/assets/connections/review.js";

test("only the local owner can review changes or send a test", () => {
  const owner = { me: { roles:["OWNER"] }, direct:true, can:{ demo:false } };
  expect(canManage(owner)).toBe(true);
  for (const patch of [{direct:false},{remote:true},{offline:true},{can:{demo:true}},{me:{roles:["OWNER"],thisComputer:true}}])
    expect(canManage({...owner,...patch})).toBe(false);
  for (const role of ["OPERATOR","APPROVER","VIEWER","AUDITOR"])
    expect(canManage({...owner,me:{roles:[role]}})).toBe(false);
});

test("each refusal names a next step without repeating request text", () => {
  const codes = ["REVIEW_CHANGED","UNTRUSTED","HOOK_DRIFT","LEGACY_HOOK","UNSUPPORTED_MODE","LAST_CHANNEL","LOCKED","SLOW_DOWN",
    "WRITE_INCOMPLETE","A4_LOCAL_OWNER_ONLY","AGENT_MODE","A4_PREVIEW_DISABLED","DELIVERY_STATUS_UNAVAILABLE","INPUT_INVALID","NOT_FOUND"];
  const words = codes.map(code => refusal(code));
  expect(new Set(words).size).toBe(codes.length);
  for (const line of words) expect(line).toMatch(/\w+\. .+\./);
  expect(refusal("unexpected")).not.toContain("unexpected");
  expect(refusal("WRITE_INCOMPLETE")).toContain("part");
  expect(refusal("UNSUPPORTED_MODE")).toContain("only watch");
});

test("only records after applying count and every test result has its own meaning", () => {
  const now = new Date(2026,11,30,14,3).getTime();
  expect(ends(now)).toBe("Watching ends on Wednesday, 30 December.");
  const h = {status:"observed",evidence:{lastEvent:{eventId:"a",observedAt:new Date(now).toISOString()}}};
  expect(watchRecord(h,{previous:"a",started:now-100},now)).toBe("");
  expect(watchRecord(h,{started:now+100},now)).toBe("");
  expect(watchRecord(h,{started:now-100},now)).toBe("First record at 14:03.");
  expect(new Set(["accepted","queued","unknown","failed"].map(testResult)).size).toBe(4);
  expect(notice({id:"ops",recovered:true,saved:false})).toContain("again");
  expect(notice({installed:false,manualRepair:true})).toContain("files");
});

test("Pi setup offers control but shows it only after a verified start", () => {
  const status = { codingHookProviders: [{ provider: "pi", label: "Pi", control: true, qualifiedVersions: ["1.0.4"] }] };
  const note = "Installed. Not seen in Pi yet.";
  const read = (claim: string) => hooks({ status, health: { pi: { provider: "pi", mode: "control", status: "awaiting_first_event",
    installation: { state: "installed", governance: { claim, note } } } } })[0];
  expect(read("not_governed")).toMatchObject({ waiting: true, text: note, controlLabel: "Request control" });
  expect(read("enforced_at_pi_tool_call")).toMatchObject({ waiting: false, controlLabel: "Watch and refuse" });
});
