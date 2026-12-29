import { existsSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { changeBox } from "../../../src/console/assets/connections/places.js";
import { view } from "../../../src/console/assets/connections/view.js";
import { AI_COMPANIES } from "../../../src/llm/aiCompanies.js";
import { useChoices } from "../../../src/console/assets/choices.js";
import { askAtOpen } from "../../../src/console/assets/connections/aiMore.js";
import { acts } from "../../../src/console/assets/connections/actions.js";
import { inMenu, recall, remember } from "../../../src/console/assets/chat/ais.js";
import { ais } from "../../../src/console/assets/connections/facts.js";

const first = { remembered: [], me: { roles: ["OWNER"] }, can: { providers: [] }, keys: { store: "open", companies: [] },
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
    if (field.includes('type="hidden"')) expect(field).toMatch(/^<input type="hidden" (?:name="company" value="[a-z0-9-]+"|id="watch-agent" name="agentId" value="clinic")>$/);
    else expect(field).toContain('id="');
    expect(field).toContain('name="');
  }
  return text;
};

test.each(["OPERATOR", "AUDITOR", "APPROVER", "VIEWER"])("%s can inspect connections without an invitation to connect", role => {
  for (const screen of [null, "wall", "ai", "ais"]) {
    const page = String(view({ ...first, view: screen, keys: undefined, me: { roles: [role] } }));
    expect(page).toContain("An owner connects AIs and accounts here.");
    expect(page).not.toMatch(/Connect something|Connect an AI|Connect your first AI|class="btn go|data-act="choose"/);
    if (role !== "OPERATOR") expect(page).not.toMatch(/Ask a question|Ask it something/);
  }
});

test("the board counts only known connections", () => {
  expect(verify(first)).toContain("Connect your first AI.");
  expect(verify(one)).toContain("&lt;b&gt;Claude");
  expect(verify({ ...first, tools: null })).not.toContain("Connect your first AI.");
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

test.each(["OWNER", "OPERATOR"])("an AI that moved says so on Connections and leads to House rules (%s)", role => {
  const addressChange = "LM Studio has a different address from the one on the list. An owner can renew the list.";
  const offer = { id: "lmstudio", local: true, address: "http://[::1]:4340", refused: "rules" };
  for (const screen of [{}, { view: "ais" }, { view: "one", open: "local:lmstudio" }]) {
    const shown = (more: object) => String(view({ ...first, ...screen, me: { roles: [role] }, about: { ...first.about, order: [{ provider: offer.id, model: "firm" }] }, can: { providers: [{ ...offer, ...more }] } }));
    const moved = shown({ addressChange }), refused = shown({});
    expect(moved).toContain(addressChange);
    expect(moved).toContain('<a class="link" href="./house-rules#allowed-ais">Open House rules</a>');
    expect(moved).not.toMatch(/Not allowed by the rules here|Allow it/);
    expect(refused).toContain("Not allowed by the rules here");
    expect([refused.includes("Allow it</a>"), refused.includes("Open House rules")]).toEqual([role === "OWNER", false]);
  }
});

const codex = { provider: "codex", label: "Codex", control: false, qualifiedVersions: [] };
const full = { ...one, direct:true, status: { codingHookProviders: [codex], signature: { valid: true },
  status: { channels: [{ id: "ops", type: "teams", enabled: true, routedEvents: ["INCIDENT_CLOSED"] }] } },
  health: { codex: { status: "not_installed", reasonCodes: [], repairCommands: [], installation: { state: "not-installed" }, evidence: { lastEvent: null } } },
  can: { providers: [], scope: { ready: true, tools: [{ name: "fs.read", paths: ["./Letters/**"] }] } } };

test("the board and each detail keep working with real answers and partial failures", () => {
  expect(verify({...full,pro:true})).toContain("Only watch. AMC cannot refuse here.");
  expect(verify({ ...full, status: null })).toContain("programs and messages");
  expect(verify({ ...full, can: null })).toContain("Programs AMC can watch");
  expect(verify({ ...full, view: "one", open: "tools:folder:./Letters/**" })).toContain("fs.read");
  expect(verify({ ...full, view: "one", open: "hook:codex" })).toContain("Look for a record");
  for (const state of [{ view: "one", open: "channel:ops" }, { view: "messages" }]) {
    for (const role of ["OWNER","OPERATOR","VIEWER","APPROVER","AUDITOR"]) {
      expect(verify({ ...full, ...state, me: { roles: [role] } }).includes("Send a test message")).toBe(role === "OWNER");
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
  expect(text).toContain("Connect your first AI.");
  expect(text.match(/This needs an account\./g)).toHaveLength(3);
  expect(text).toContain("Ask a question");
  expect(text).not.toMatch(/Unavailable in Chat|Put them in order/);
  expect(verify({ ...one, me })).toMatch(/One connection\.[\s\S]*Put them in order/);
  expect(verify({ ...one, me })).toContain("Connect an AI");
  expect(verify({ ...one, me, view: "wall" })).not.toContain("An agent I already have");
  expect(String(view({ ...one, me: { ...me, account: true } }))).not.toContain("Connect an AI");
  const locked = String(view({ ...first, me, view: "agent" }));
  expect(locked).toContain("This needs an account.");
  expect(locked).toContain("amc account");
});

test("Connections offers to count chats only for a signed-in person", () => {
  const ais = { ...one, view: "ais", pro: true };
  expect(verify(ais)).toContain("Count my chats");
  const me = { roles: ["OPERATOR"], thisComputer: true, account: false };
  expect(verify({ ...ais, me })).not.toContain("Count my chats");
});

test("connect offers setup instructions without starting a program or granting access", () => {
  for (const view of ["wall","bring","ai"]) verify({ ...full, view });
  for (const kind of ["folder","web"]) expect(verify({ ...full, view: "tool", kind })).toContain("Look at the change");
  expect(verify({ ...full, view: "tool", kind: "mcp" })).toContain('href="./integrations?view=add-server"');
  for (const app of ["codex","own"]) {
    const page = verify({ ...full, view: "agent", app, mode: "control" });
    expect(page).not.toMatch(/Start watching|--mode control/);
    expect(page).toContain(app === "own" ? "Copy both lines" : "Show me what changes");
  }
});

test("the change of a place says in words what agents gain, lose or only try out", () => {
  const seen = { state: "change", digest: "a".repeat(64), diff: "+ ./Letters/**", tools: ["fs.read"], gone: [], still: false, tried: false };
  const box = (step: object, more: object = {}) => String(changeBox({ step, seen: { ...seen, ...more } }));
  expect(box({ give: "folder", place: "Letters", save: false })).toContain("Agents may read files in Letters?");
  expect(box({ give: "folder", place: "Letters", save: true }, { tried: true })).toMatch(/read, make and change files in Letters[^]*saves nothing/);
  expect(box({ give: "web", place: "clinic.example.org" }, { tried: true })).toMatch(/open pages at clinic\.example\.org[^]*sends nothing/);
  const away = box({ take: "folder", place: "./Letters/**" }, { gone: ["fs.read", "fs.write", "fs.edit"], still: true });
  expect(away).toMatch(/Take Letters away from agents\?[^]*no longer read files, make files or change files here[^]*Another line in the list covers this place too/);
  expect(away).toMatch(/type="password"[^]*Sign this change/);
  expect(box({ take: "folder", place: "./**" })).toContain("Take the whole folder of this workspace away");
  expect(verify({ ...full, view: "one", open: "tools:folder:./Letters/**" })).toContain('data-val="folder ./Letters/**"');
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

import { review } from "./connectionsStandIn.js";

test("every decision shows all changes, warns once and has a single action until it expires", () => {
  for (const [reviewKind,ops] of [["watch",["install","mode","renew","remove"]],["channels",["add","event","disable","remove","recover"]]] as const) {
    for (const op of ops) {
      const paper = {...review(),op,provider:"claude-code",mode:"control",workspace:"/AMC",programDir:"/Clinic",agentId:"doctor",id:"clinic",test:op==="add"};
      const state = {...full,reviewKind,review:paper,now:Date.now()};
      const page = verify(state);
      expect(page).toContain("This look ends in 5 minutes.");
      expect(page).toContain("Check the folder.");
      expect(page).toContain("/Clinic/settings");
      expect(page).toContain("Keep &lt;existing&gt; lines\nAdd one line");
      expect(page).toContain('data-act="applyReview"');
      expect(page).not.toContain(paper.digest);
      expect(verify({...state,now:paper.expiresTs})).not.toContain("applyReview");
      expect(verify({...state,direct:false})).not.toContain("applyReview");
      expect(String(view({...state,me:{roles:["OPERATOR"]}}))).not.toMatch(/applyReview|class="btn go/);
    }
  }
  expect(String(view({...full,changing:true}))).not.toContain("applyReview");
});

test("messages keep secrets out of every result and show limits and examples once", () => {
  const status = {...full.status, noticeWarning:"Check the queue.",placesOpen:false,placesReason:"Places closed.",
    status:{channels:[{id:"ops",type:"teams",enabled:true,routedEvents:[],example:true}]}};
  const state = {...full,view:"messages",status};
  const page = verify(state);
  expect(page).toContain("Example. Not sent.");
  expect(page).not.toContain('data-act="message"');
  expect(page).not.toContain("Places closed.");
  expect(page).toContain("Check the queue.");
  expect(page).toContain('type="password"');
  expect(verify({...state,remote:true})).not.toContain("teams-address");
  for (const failure of ["WRITE_INCOMPLETE","REVIEW_CHANGED","UNTRUSTED","HOOK_DRIFT","LEGACY_HOOK","UNSUPPORTED_MODE","LAST_CHANNEL",
    "LOCKED","SLOW_DOWN","A4_LOCAL_OWNER_ONLY","AGENT_MODE","A4_PREVIEW_DISABLED","DELIVERY_STATUS_UNAVAILABLE"]) {
    const text = verify({...state,failure,recoverId:"ops",address:"private path"});
    expect(text).not.toContain("private path");
    expect(text).toContain("Look again");
    expect(text.includes('data-act="recover"')).toBe(failure === "WRITE_INCOMPLETE");
  }
  const saved = verify({...state,completed:"channels",result:"Saved",address:"private path",host:"clinic.logic.azure.com"});
  expect(saved).toContain("clinic.logic.azure.com");
  expect(saved).not.toMatch(/private path|teams-address|workflows/);
});

test("installed programs can renew, change or stop only with a review, drift offers the supplied diagnostic", () => {
  const h = {...full.health.codex,status:"observed",mode:"control",agentId:"clinic",installation:{state:"installed",expiresAt:null}};
  const state = {...full,view:"one",open:"hook:claude-code",status:{...full.status,codingHookProviders:[
    {provider:"claude-code",label:"Claude Code",control:true,qualifiedVersions:["2"]}]},health:{"claude-code":h}};
  const page = verify(state);
  for (const word of ["Stop watching","Seven more days","Change to Only watch"]) expect(page).toContain(word);
  expect(verify({...state,direct:false})).not.toContain("Seven more days");
  expect(page).not.toContain("program-folder");
  for (const editWatch of ["renew","remove","observe"]) {
    const form = verify({...state,editWatch});
    expect(form).toContain("Type it once more.");
    expect(form).toContain('data-act="watch" data-val="' + editWatch + '"');
  }
  const repair = verify({...state,failure:"HOOK_DRIFT",drift:{repair:"amc connect hooks status",differences:[{path:"/Clinic",expected:"before",actual:"after"}]}});
  for (const word of ["These lines changed","before","after","Copy the repair command"]) expect(repair).toContain(word);
});

test("the board distinguishes incomplete history, a changed program and the last delivery", () => {
  const now = new Date(2026,11,30,14,3).getTime();
  const state = {...full,now,passes:{leases:[{leaseId:"issued",agentId:"clinic",scopes:["read"],revoked:true}],complete:false},
    mcp:{servers:[{id:"letters",scope:"project",state:"changed",tools:["read"]}],problems:[]},
    status:{...full.status,status:{channels:full.status.status.channels.map(c=>({...c,lastDeliveredTs:now}))}}};
  const page = verify(state);
  for (const line of ["Changed since review","Last message 14:03"]) expect(page).toContain(line);
  expect(page).not.toContain("Passes for agents");
  expect(verify({...state,pro:true})).toMatch(/AMC cannot list every older pass\.[\s\S]*Taken back/);
  expect(verify({...state,view:"messages",status:null,statusError:"DELIVERY_STATUS_UNAVAILABLE"})).toContain("AMC could not check message delivery");
});

test("only a confirmed Claude Code preview offers control, and Pro commands retain the server's quoted workspace", () => {
  const page = verify({...full,view:"agent",app:"claude-code",health:{"claude-code":full.health.codex},
    status:{...full.status,codingHookProviders:[{provider:"claude-code",label:"Claude Code",control:true,qualifiedVersions:["2"]}]},
    command:{instruction:"Use the program folder.",command:"amc connect hooks install --provider claude-code --mode observe --agent default --workspace '/Clinic One'"}});
  expect(page).toContain("Check if AMC can refuse actions here");
  expect(page).not.toContain("Watch and refuse");
  for (const op of ["health","status","remove"]) expect(page).toContain(op + " --provider claude-code --workspace &#39;/Clinic One&#39;");
});

test("the review distinguishes the program folder from AMC and leaves literal lines available", () => {
  const row = review().files[0]!;
  const now = Date.now();
  const state = {...full,now,reviewKind:"watch",review:{...review(),op:"install",provider:"codex",
    workspace:"/AMC",programDir:"/Clinic",agentId:"default",mode:"observe",expiresTs:now+215000,
    files:[row,{...row,path:"/AMC/manifest",operation:"update"},{...row,path:"/AMC/old",operation:"remove"}]}};
  const page = verify(state);
  expect(page).toContain("AMC adds one file to this folder.");
  expect(page).toContain("Codex then tells AMC");
  expect(page).toContain("<strong>Clinic</strong>");
  expect(page).toContain("This look ends in 4 minutes.");
  expect(page.match(/Show the file/g)).toHaveLength(3);
  expect(page).not.toContain("<details open");
  expect(verify({...state,pro:true}).match(/<details open/g)).toHaveLength(3);
  expect(verify({...state,now:now+200000})).toContain("ends in 1 minute.");
});

test("setup explains privacy and pasted folders, then shows three steps and evidence only on arrival", () => {
  const state = {...full,view:"agent",app:"codex",platform:"MacIntel"};
  const form = verify(state);
  expect(form).toContain("You have an agent.");
  expect(form).toContain("It does not keep prompts");
  expect(form).toContain("Option, Command and C");
  expect(form).not.toMatch(/Connect another|AMC does not watch it/);
  expect(verify({...state,platform:"Win32"})).toContain("Copy as path");
  const started = {...state,completed:"watch",watchExpiry:"2026-12-30",waitUntil:123,result:"Nothing has arrived yet."};
  const waiting = verify(started);
  expect(waiting).toContain("The file is in the folder");
  expect(waiting).toContain('data-val="/hooks"');
  expect(waiting).toContain("Ask Codex something");
  expect(waiting).not.toContain("./evidence");
  const record = verify({...started,waitUntil:0,arrived:true,result:"First record at 18:52."});
  expect(record).toContain("./evidence");
  expect(record).toContain("First record at 18:52.");
  expect(record).toContain("u-scene on");
  expect(verify({...started,app:"claude-code",waitUntil:0,result:"Ten minutes passed."})).not.toContain("/hooks");
});

test("places belong to folder choices, never AI, program, message or board headings", () => {
  const state = {...full,status:{...full.status,placesOpen:false,placesReason:"Closed here."}};
  for (const view of ["ais","agent","messages",null]) {
    const page = verify({...state,view,app:"codex"});
    expect(page).not.toContain("Closed here.");
    expect(page).not.toContain("AMC could not read Codex");
  }
  for (const route of [{view:"tool",kind:"folder"},{view:"one",open:"tools:folder:./Letters/**"}]) {
    expect(verify({...state,...route}).match(/Closed here\./g)).toHaveLength(1);
  }
});

test("the two template paths and an empty month do not inflate the board", () => {
  const state = {...first,can:{providers:[],scope:{ready:true,tools:[{name:"fs.read",paths:["./workspace/**","./workspace/output/**"]}]}},
    passes:{leases:[],complete:true},mcp:{servers:[],problems:[]}};
  const page = verify(state);
  expect(page).toContain("Connect your first AI.");
  expect(page).not.toMatch(/workspace\/output|Passes for agents|Saved tool programs/);
  expect(page).toContain("Nothing asked yet this month.");
  expect(page.match(/class="next"/g)).toHaveLength(31);
  expect(verify({...state,pro:true})).toMatch(/Folders AMC prepared[\s\S]*workspace\/output/);
  expect(verify(full)).toContain("Not watched");
  expect(verify(full)).not.toMatch(/No verified event|No qualified/);
});

test("Teams starts with four switches and exposes sixteen more, including on saved channels", () => {
  const page = verify({...full,view:"messages"});
  expect(page).toContain("Where do I get this address?");
  expect(page.match(/name="events"[^>]* checked/g)).toHaveLength(4);
  expect(page.match(/name="events"/g)).toHaveLength(20);
  expect(page.match(/<summary>More<\/summary>/g)).toHaveLength(2);
  expect(page.indexOf("teams-address")).toBeLessThan(page.indexOf("event-PROJECT_WAITING"));
});

test("local helpers show discovery state and offer only an available chat alongside Watch", () => {
  for (const enabled of [true,false]) {
    const page = verify({...full,view:"ais",health:{},helpers:{helpers:[{id:"codex",enabled,reason:"Cannot verify."}]}});
    expect(page).toContain("Codex on this Mac");
    expect(page).toContain(enabled ? "Available" : "Cannot verify.");
    expect(page).not.toContain("AMC could not read Codex");
    expect(page).toContain("Watch Codex");
    expect(page.includes("Ask Codex")).toBe(enabled);
    expect(page.includes("./chat?ai=codex")).toBe(enabled);
  }
});

test("what is left: a button where the company tells it, a sentence and its page where it does not, never a guess", () => {
  const at = (id: string, more: object = {}) => verify({ ...first, view: "one", open: "key:" + id, now: Date.now(), ...more,
    keys: { store: "open", companies: AI_COMPANIES.filter((company) => company.id === id).map((company) => ({ ...company, saved: true, from: "file" })) } });
  expect(at("openrouter")).toMatch(/What is left\?[\s\S]*href="https:\/\/openrouter\.ai\/settings\/credits"/);
  expect(at("anthropic")).toContain("Anthropic does not tell AMC what is left. Its own page shows it.");
  expect(at("anthropic")).not.toContain("What is left?");
  const left = { id: "key:openrouter", words: "The limit of this key leaves $7.50 of $10.00.", askedAt: new Date().toISOString() };
  expect(at("openrouter", { left })).toMatch(/leaves \$7\.50 of \$10\.00\.[\s\S]*Ask again/);
  // The answer about one AI is never shown beside another one.
  expect(at("deepseek", { left })).not.toContain("$7.50");
});

test("the page asks by itself only when the person chose so, and once", async () => {
  const asked: string[] = [], state = { open: "key:deepseek", keys: { companies: AI_COMPANIES.map((company) => ({ ...company, saved: true })) } };
  const run = (values: object, open = state.open) => {
    useChoices(values);
    const api = { me: {}, state: { ...state, checked: 1, open, leftAsked: false }, set: (patch: object) => { Object.assign(api.state, patch); }, draw: () => undefined };
    askAtOpen(api, async (id: string) => { asked.push(id); });
    askAtOpen(api, async (id: string) => { asked.push(id); });
  };
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  run({ "ai.show-left": false });
  expect(asked).toEqual([]);
  run({ "ai.show-left": true });
  run({ "ai.show-left": true }, "key:anthropic");
  expect(asked).toEqual(["key:deepseek"]);
  vi.unstubAllGlobals();
});

test.each([
  [[], ["Paste a key"], ["Use Claude", "Use OpenAI", "Stop using it"]],
  [["openai"], ["Use OpenAI"], ["Paste a key", "Use Claude", "Stop using it"]],
  [["anthropic", "openai"], ["Use Claude", "Use OpenAI"], ["Paste a key", "Stop using it"]]
] as const)("Web search offers the saved companies in %j", (ids, shown, hidden) => {
  const companies = ids.map(id => ({ id, name: id, saved: true, from: "file" }));
  const page = String(view({ ...first, view: "ais", keys: { ...first.keys, companies,
    search: { address: "", company: null, problem: null, words: "" } } }));
  const section = page.split('id="web-search"')[1]!.split("</section>")[0]!;
  for (const label of shown) expect(section).toContain(label);
  for (const label of hidden) expect(section).not.toContain(label);
});

test("Web search can move to the other company or stop using the signed address", () => {
  const companies = ["anthropic", "openai"].map(id => ({ id, name: id, saved: true, from: "file" }));
  const page = String(view({ ...first, view: "ais", keys: { ...first.keys, companies,
    search: { address: "https://api.openai.com", company: "openai", problem: null, words: "OpenAI searches here." } } }));
  const section = page.split('id="web-search"')[1]!.split("</section>")[0]!;
  expect(section).toContain("Use Claude");
  expect(section).not.toContain("Use OpenAI");
  expect(section).toContain("Stop using it");
});

test("the cost card explains the scope of a month with requests", () => {
  const total = { requests: 1, usd: 0.01, unknownRequests: 0, estimate: true };
  const page = String(view({ ...first, usage: { known: true, total, day: [{ ...total, key: "2026-12-20" }] } }));
  expect(page).toContain("AI cost, day by day");
  expect(page).toContain("Web searches, pictures, test runs");
  expect(page).toContain("are left out.");
});

test("the empty cost card says nothing was asked this month and gives no exclusions", () => {
  const page = String(view(first));
  expect(page).toContain("Nothing asked yet this month.");
  expect(page).not.toContain("Web searches, pictures, test runs");
});

test("Web search opens once when Connections redraws after a visit from Find", async () => {
  const { mount } = await import("../../../src/console/assets/connections/data.js");
  const state = { ...first, view: "ais", checked: true };
  const scrollIntoView = vi.fn();
  const target = { scrollIntoView };
  const main = Object.assign(new EventTarget(), { querySelector: () => null, contains: (node: unknown) => node === target });
  const api = { state, set: (change: object) => Object.assign(state, change) };
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("location", { hash: "#web-search" });
  vi.stubGlobal("scrollY", 0);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { documentElement: { dataset: {} },
    getElementById: (id: string) => id === "web-search" ? target : null }));
  vi.stubGlobal("MutationObserver", class { observe(): void {} disconnect(): void {} });
  try {
    const { toPart } = await import("../../../src/console/assets/look/frame.js");
    for (let draw = 0; draw < 2; draw++) {
      const clean = mount(main, api);
      toPart(main);
      clean();
    }
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "center" });
  } finally { vi.unstubAllGlobals(); }
});

test("Web search on Connections links to the search settings in AIs", () => {
  const html = String(view({ ...first, connect: true }));
  expect(html).toMatch(/href="\.\/integrations\?view=ais#web-search"[^>]*>[\s\S]*?Web search/);
  expect(String(view({ ...first, connect: true, view: "ais", keys: { ...first.keys, search: { address: "", company: null, problem: null, words: "" } } }))).toContain('id="web-search"');
});

test("Connections still offers the first AI when a program is already watched", () => {
  const health = { codex: { ...full.health.codex, status: "installed", installation: { state: "installed" } } };
  const page = String(view({ ...full, keys: first.keys, can: first.can, connect: true, health }));
  expect(page).toContain("Connect your first AI.");
  expect(page).toContain("Programs that work by themselves");
});

test.each([
  { where: "none", words: "No AI here can look things up yet.", next: "Paste a key" },
  { where: "chat", words: "Claude can look things up in a chat without a folder. No other AI here can yet.", next: "Use Claude" },
  { where: "folder", words: "Every AI here can look things up on the web, also while it works in a folder.", next: "Stop using it" }
])("Connections explains who searches the web with access in $where", ({ where, words, next }) => {
  const providers = [{ id: "anthropic", web: { available: where !== "none" } }];
  const keys = where === "none" ? first.keys : one.keys;
  const search = where === "folder" ? { address: "https://api.anthropic.com", company: "anthropic", problem: null, words: "Claude searches here." }
    : { address: "", company: null, problem: null, words: "" };
  const page = String(view({ ...first, view: "ais", can: { providers }, keys: { ...keys, search } }));
  const section = page.split('id="web-search"')[1]!.split("</section>")[0]!;
  expect(section).toContain(words);
  expect(section).toContain(next);
});

function rememberModels(): void {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
}

test.each(["lmstudio", "anthropic"])("each AI of %s has its own line and menu switch", async provider => {
  const network = await import("../../../src/console/assets/api.js");
  const local = provider === "lmstudio", base = local ? "local:lmstudio" : "key:anthropic";
  const chosen = { provider, model: "first" }, recent = { provider, model: "second" };
  const providers = [{ id: provider, local, credential: { configured: true } }];
  const can = { providers, start: { ais: [chosen] } };
  rememberModels();
  vi.stubGlobal("history", { replaceState: vi.fn() });
  const patch = vi.spyOn(network, "apiNativeRequest");
  try {
    for (const [gone, left, id] of [[chosen, recent, base], [recent, chosen, base + ":second"]] as const) {
      remember(chosen);
      remember(recent);
      const state = { ...(local ? first : one), view: "one", open: id, can, about: { ...first.about, order: [chosen] }, remembered: recall() };
      const set = (change: object) => Object.assign(state, change);
      const page = { state, me: state.me, set, draw: set };
      expect(ais(state)).toMatchObject([{ id: base, rank: 1, ...chosen }, { id: base + ":second", rank: 0, ...recent }]);
      expect(inMenu(can)).toMatchObject([chosen, recent]);
      expect(verify(state)).toContain(`aria-label="Show ${gone.model} in my chat menu" aria-checked="true"`);
      patch.mockClear().mockResolvedValue({ ...first.about, order: [] });
      await acts.inMenu(id, null, page);
      if (gone === chosen) expect(patch).toHaveBeenCalledExactlyOnceWith("/api/v1/about-you",
        expect.objectContaining({ method: "PATCH", body: { order: { was: [chosen], is: [] } } }));
      else expect(patch).not.toHaveBeenCalled();
      expect(inMenu({ providers, start: { ais: state.about.order } })).toMatchObject([left]);
      expect(ais(state)).toMatchObject([left]);
    }
  } finally { patch.mockRestore(); vi.unstubAllGlobals(); }
});

test("moving a recent AI gives it a place and taking one out leaves its neighbour", async () => {
  const network = await import("../../../src/console/assets/api.js");
  const chosen = { provider: "lmstudio", model: "oak" }, recent = { provider: "lmstudio", model: "pine" };
  rememberModels();
  const patch = vi.spyOn(network, "apiNativeRequest");
  try {
    remember(chosen);
    remember(recent);
    const state = { ...first, open: "local:lmstudio", can: { providers: [{ id: "lmstudio", local: true }] },
      about: { ...first.about, order: [chosen] }, remembered: recall() };
    const set = (change: object) => Object.assign(state, change);
    const page = { state, me: state.me, set, draw: set, ask: vi.fn(), shut: vi.fn() };
    expect(verify({ ...state, view: "ais" })).toContain('aria-label="Earlier pine"');
    patch.mockResolvedValueOnce({ ...state.about, order: [recent, chosen] });
    await acts.move("1 -1", null, page);
    expect(patch).toHaveBeenCalledWith("/api/v1/about-you", expect.objectContaining({ body: { order: { was: [chosen], is: [recent, chosen] } } }));
    expect(state).toMatchObject({ result: "pine is in place 1." });
    expect(ais(state)).toMatchObject([{ ...recent, rank: 1 }, { ...chosen, rank: 2 }]);
    acts.remove(state.open, null, page);
    expect(page.ask.mock.calls[0]![0]).toBe("Take out pine?");
    patch.mockResolvedValueOnce({ ...state.about, order: [chosen] });
    await acts.confirmed(state.open, null, page);
    expect(patch).toHaveBeenLastCalledWith("/api/v1/about-you", expect.objectContaining({ body: { order: { was: [recent, chosen], is: [chosen] } } }));
    expect(recall()).toMatchObject([chosen]);
    expect(state).toMatchObject({ remembered: [chosen], removed: "pine is out of your order." });
  } finally { patch.mockRestore(); vi.unstubAllGlobals(); }
});

test("Connections adds recent AIs only when they fit in the chat menu and can answer", () => {
  const chosen = { provider: "openai", model: "first" };
  const providers = [{ id: "openai", credential: { configured: true } },
    { id: "openai-responses", credential: { configured: true }, refused: "rules" },
    { id: "anthropic", credential: { configured: false } }];
  const remembered = [{ provider: "openai-responses", model: "refused" }, { provider: "anthropic", model: "no-key" },
    chosen, ...Array.from({ length: 6 }, (_, index) => ({ provider: "openai", model: "recent-" + index }))];
  const state = { ...first, about: { ...first.about, order: [chosen] }, can: { providers }, remembered,
    keys: { ...first.keys, companies: [{ id: "openai", name: "OpenAI", saved: true }] } };
  expect(ais(state).map(({ model }: { model: string }) => model)).toEqual(["first", "recent-0", "recent-1", "recent-2", "recent-3", "recent-4"]);
  expect(verify({ ...state, view: "ais" })).not.toMatch(/refused|no-key|recent-5/);
});

test("Connections puts the local size warning beside the model that needs it", () => {
  const chosen = { provider: "lmstudio", model: "oak" };
  const can = { providers: [{ id: chosen.provider, local: true }], start: { ais: [chosen] } };
  const models = [{ id: "oak", name: "Oak", reads: 4096 }, { id: "pine", name: "Pine", reads: 16384 }];
  const page = verify({ ...first, can, models: { models }, view: "one", open: "local:lmstudio", remembered: [chosen] });
  expect(page).toMatch(/Oak<\/span><\/button><p>This AI holds only 4,096 tokens[^]*In LM Studio, load the model again[^]*Pine<\/span><\/button>/);
  expect(page.match(/holds only/g)).toHaveLength(1);
});
