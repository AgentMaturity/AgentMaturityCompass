import { ABOUT_YOU_LIMITS } from "../../../src/you/aboutYouStore.js";
import { answer as connections } from "./connectionsStandIn.js";
import { fixture } from "./homeFixture.js";
import { newWorkspace, ok } from "./makeAnswers.js";
import type { Answers } from "./standIn.js";
import { facts, tools } from "./toolData.js";

const bare = (body: unknown) => ({ status: 200, body });
const listed = new Set(Object.values(tools).flat().map(path => path.split("?")[0]!));

/** What Studio answers on each page of the console in a workspace with one agent. The folder has this name. */
export function everyPage(name: string): NonNullable<Answers["instead"]> {
  const home = fixture(), start = newWorkspace(), own = "/Users/maya/" + name;
  home.inventory.agents.push({ ...home.agent, agentId: "default", agentName: null });
  const folder = { state: "trusted", asks: false, blocks: false, items: [], complete: true, digest: "0".repeat(64), words: null, path: own };
  const data: Record<string, unknown> = {
    "/api/v1/about-you": { on: true, everywhere: false, allowed: true, reason: null, damaged: false, lines: [], always: null, way: null, goesAlong: null, notice: true, noticed: [], order: [], work: {},
      hiddenFrom: [], companies: [{ name: "Anthropic", ais: ["anthropic"], gets: true }], limits: ABOUT_YOU_LIMITS },
    "/api/v1/about-you/used": { chats: [], turns: [] },
    "/api/v1/skills": { skills: [], byItself: { tool: "missing", onlyWhenAsked: false, told: 0, leftOut: [] }, notes: [], counts: "" },
    "/api/v1/chats/brought": { chats: [], problem: null },
    "/api/v1/fleet/freeze/status": { agentId: "default", active: false, incidentIds: [], incidents: [], integrityProblems: [] },
    "/api/v1/console/house-rules": { limits: { state: "signed", digest: "a".repeat(64), ownNumbers: [], everyAgent: { questionsPerDay: 500, questionsPerMinute: 60, tokensPerDay: 5_000_000, tokensPerMinute: 200_000, dollarsPerDay: null, actionsPerDay: {} } },
      approvals: { state: "signed", digest: "b".repeat(64), kinds: {} }, tools: { state: "signed", count: 0 }, places: { state: "missing", limited: false, hosts: [] }, filter: { state: "missing", mode: null }, ruleSet: null, kinds: [], files: [{ path: ".amc/budgets.yaml", state: "signed", signWith: null }] },
    "/api/v1/a4/examples": { example: true, message: "Made-up data. No AI ran.", id: "00000000-0000-4000-8000-000000000001", revision: 1, state: "stopped", approvalRequestId: null, taskId: "session", incidentId: "incident", killId: "stop", reason: "Check the time." },
    "/api/v1/firewall/status": { enabled: true, mode: "block", trusted: true, integrity: "trusted", policyExists: true, mirrorExists: true, eventCount: 0, latestDecision: null, reason: "" },
    "/api/v1/firewall/events": { events: [] },
    "/api/v1/firewall/check": { mode: "block", examples: [] },
    "/api/v1/governor/outcomes": { outcomes: [] },
    "/api/v1/settings/month": { month: { usd: 0, estimated: 0, uncounted: 0, since: 1 } },
    "/api/v1/fence/downloads": { bytes: 0, sentence: "The folder is empty." },
    "/api/v1/helper-kinds": { kinds: [], ready: [], modes: [], used: true },
    "/api/v1/other-programs": { programs: [], offered: false, inChat: "", stopped: null },
    "/api/v1/instructions": { organisation: null, trusted: true, why: null, switchesBroken: false, files: [], findings: [], searched: ["AGENTS.md"], limits: { fileBytes: 65_536, allBytes: 131_072 }, first: ["AGENTS.md"],
      above: [{ name: "../AGENTS.md", folder: name, state: "new", sha256: "a".repeat(64), bytes: 120, why: null, notes: [] }] },
    "/api/v1/keeping/copies": { folder: "/Users/maya/AMC copies", copies: [{ file: name.replaceAll(" ", "-") + "-a1b2c3-2026-12-29-100000.amcbackup", madeTs: 1, bytes: 1_000_000, planned: false }], plan: null },
    "/api/v1/config/doctor": { ok: true, checks: [{ id: "a", status: "WARN", message: "Look again." }], needs: [{ id: "a", serious: false, says: "Look again.", run: "amc doctor" }] },
    "/api/v1/computer/repairs": { repairs: [] },
    "/api/v1/computer/leaving": { steps: [], folders: [{ what: "Chats, records and keys of this workspace", path: own + "/.amc", bytes: 1, atLeast: false }] },
    "/api/v1/config/status": { workspace: own, vault: { unlocked: true }, fleet: { initialized: false } },
    "/api/v1/evidence/records": { total: 0, firstAgentRecordAt: null, searchedTo: null, nextCursor: null, elsewhere: false, chain: null, records: [] },
    "/api/v1/agents/default/day": { marks: [], strengths: [], first: null, last: null, count: 0, complete: true },
    "/api/v1/agents/default/tests-plan": { damaged: false, seen: "", missing: null, last: null, plan: null },
    "/api/v1/agents/default/score-limits": { damaged: false, seen: "", limits: null, tell: false, places: [], others: 0, usual: { overall: 0.5, area: 0.7, evidence: 15 }, scores: 1, warning: null },
    "/api/v1/console/memory/held": { agentId: "default", total: 0, held: [] },
    "/api/v1/hooks": { state: "none", path: ".amc/hooks.json", mark: null, trustedBefore: false, hooks: [], allOff: false, files: [], why: "", changed: null, organisation: null, counts: "",
      mine: { state: "none", path: "/Users/maya/.amc/hooks.json", mark: null, trustedBefore: false, hooks: [], allOff: false, files: [], why: "", changed: null, counts: "", here: false, leftOut: null } },
    "/api/v1/bring": { found: [], here: { trusted: false, hooks: 0, helpers: 0, rules: 0, skills: 0, commands: 0, settings: false } },
    "/api/v1/folders": { here: folder, starts: true, folders: [{ ...folder, here: true }, { ...folder, path: own + " 2", state: "stopped" }] },
    "/api/v1/folders/key": { state: "open", fingerprint: "b".repeat(64), words: null },
    "/api/v1/account/organisation/draft": { draft: { policyId: "", sequence: 1, floor: {} }, state: "none", tools: [], kinds: [], signs: [], levels: [], ais: [], servers: [], left: [], settings: [] },
    "/api/v1/policy/allowed-ais": { state: "none", vocabulary: [], place: null, registrySha256: null, deviceModel: null, ais: [], practice: false, canChange: false, needsYes: false, waiting: null, choices: [] },
    "/api/v1/addons": { plugins: [], native: { broken: false, addons: [], requests: [], places: [] }, counts: "" },
    "/api/v1/policy/controls": { families: [] },
    "/api/v1/surfaces/enforce": { card: { surface: "enforce", agentId: "default", state: "good", brief: "", at: null, says: "", facts: [], steps: [] } },
    "/api/v1/leaves": { ways: [] },
    "/api/v1/leaves/went": { since: 1, until: 2, known: true, places: [], more: 0 },
    "/api/v1/memory": { agentId: "default", items: [] },
    "/api/v1/drift/alerts/verify": { valid: false, setup: "new" },
    "/api/v1/vault/status": { module: "vault", exists: true, unlocked: true, lastUnlockedTs: 1 },
    "/api/v1/schedules": { digest: "absent", plans: [], off: null, mostTimes: 32, mostTokens: 64000, files: { folder: name, why: null, usualSteps: 24, mostSteps: 64 }, ais: [{ id: "ollama", needsModel: true, models: [{ id: "llama", name: "Llama" }], usualTokens: 512 }] },
    "/api/v1/schedules/all": { studio: [], tests: { damaged: false, seen: "", plans: [] }, online: [] },
    "/api/v1/signing-keys": { complete: true, wall: "up", keys: [{ signs: ["Records"], place: "This computer", since: null, before: 0, fingerprint: "a".repeat(64) }] }
  };
  const plain: Record<string, unknown> = {
    "/api/v1/decision-reads/annotations": { schema: "amc.annotation-inbox/v1", items: [], next: null, unavailable: 0 },
    "/auth/organisation": { message: null },
    "/auth/sessions": [{ id: "one", since: 1, until: 2, here: true, browser: "Safari", system: "Mac", place: "on this computer" }],
    "/api/v1/health": { version: "2.0", status: "ok", uptime: 1, dbStatus: "ok" },
    "/compliance/report": { configTrusted: true, categories: [], coverage: {}, trustTierCoverage: {} },
    "/compliance/verify": { valid: true, frameworks: [{ id: "SOC2", name: "SOC 2", stations: ["health"] }], stations: [{ id: "health", name: "Health" }] },
    "/experiments/history": { agentId: "default", rows: [] },
    "/experiments/optimizers": { agentId: "default", rows: [], problems: [] },
    "/mechanic/targets": { targets: { mechanicTargets: { targets: { "AMC-1.1": 3 } } } },
    "/prompt/policy": { signature: { valid: true }, policy: { promptPolicy: { enforcement: { mode: "ENFORCE" } } } }
  };
  return (path, method) => {
    if (path in data) return ok(data[path]);
    if (path in plain) return bare(plain[path]);
    if (/^\/api\/v1\/(?:native-tasks|about-you|skills|mcp|program-chats|chats|policy\/settings)\b/.test(path)) return false;
    if (/^\/(?:integrations|toolhub\/tools|api\/v1\/watch)\b/.test(path)) return connections(path, method);
    return start(path, method) || home.answer(path, method) || path in facts && bare(facts[path]) || listed.has(path) && bare({});
  };
}
