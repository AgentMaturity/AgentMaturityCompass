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
const full = { ...one, direct:true, status: { codingHookProviders: [codex], signature: { valid: true },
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
    expect(page).toContain(app === "own" ? "Copy both lines" : "Show me what changes");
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

import { review } from "./connectionsStandIn.js";

test("every decision shows all changes, warns once and has a single action until it expires", () => {
  for (const [reviewKind,ops] of [["watch",["install","mode","renew","remove"]],["channels",["add","event","disable","remove","recover"]]] as const) {
    for (const op of ops) {
      const paper = {...review(),op,provider:"claude-code",mode:"control",workspace:"/AMC",programDir:"/Clinic",agentId:"doctor",id:"clinic",test:op==="add"};
      const state = {...full,reviewKind,review:paper,now:Date.now()};
      const page = verify(state);
      expect(page).toContain("This look lasts 5 minutes.");
      expect(page).toContain("Check the folder.");
      expect(page).toContain("/Clinic/settings");
      expect(page).toContain("Keep &lt;existing&gt; lines\nAdd one line");
      expect(page).toContain('data-act="applyReview"');
      expect(page).not.toContain(paper.digest);
      expect(verify({...state,now:paper.expiresTs})).not.toContain("applyReview");
      expect(verify({...state,direct:false})).not.toContain("applyReview");
      expect(verify({...state,me:{roles:["OPERATOR"]}})).not.toContain("applyReview");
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
  expect(page.match(/Places closed\./g)).toHaveLength(1);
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
  for (const word of ["Stop watching","Renew for seven days","Change to Only watch"]) expect(page).toContain(word);
  expect(verify({...state,direct:false})).not.toContain("Renew for seven days");
  const repair = verify({...state,failure:"HOOK_DRIFT",drift:{repair:"amc connect hooks status",differences:[{path:"/Clinic",expected:"before",actual:"after"}]}});
  for (const word of ["These lines changed","before","after","Copy the repair command"]) expect(repair).toContain(word);
});

test("the board distinguishes incomplete history, a changed program and the last delivery", () => {
  const now = new Date(2026,11,30,14,3).getTime();
  const state = {...full,now,passes:{leases:[{leaseId:"issued",agentId:"clinic",scopes:["read"],revoked:true}],complete:false},
    mcp:{servers:[{id:"letters",scope:"project",state:"changed",tools:["read"]}],problems:[]},
    status:{...full.status,status:{channels:full.status.status.channels.map(c=>({...c,lastDeliveredTs:now}))}}};
  const page = verify(state);
  for (const line of ["AMC cannot list every older pass.","Changed since review","Taken back","Last message 14:03"]) expect(page).toContain(line);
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
