import { clock, day as dayOf } from "../look/dates.js";
import { ruled, whyRefused } from "../look/parts/aiRules.js";
import { alike, calledOf, companyOf, inMenu, known as remembered, modelOf, nameOf, PLAN, PROGRAMS, SMALL } from "../chat/ais.js";

export const count = (n, thing) => `${["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"][n] ?? n} ${thing}${n === 1 ? "" : "s"}`;
export const family = id => id.replace(/-(responses|audio)$/, "");
export function when(value, now, dateOnly = false) {
  const date = new Date(value);
  if (value == null || !Number.isFinite(date.getTime())) return "Time unknown";
  if (!dateOnly && date.toDateString() === new Date(now).toDateString()) return clock(date);
  const day = dayOf(date);
  return dateOnly ? day : `${day}, ${clock(date)}`;
}

export function amount(row) {
  if (!row) return "Cost unknown";
  if (!row.requests) return "No questions";
  if (!Number.isFinite(row.usd)) return "Cost unknown";
  if (row.usd === 0 && !row.unknownRequests) return "No cost";
  return `${row.estimate ? "About " : ""}$${row.usd.toFixed(2)}${row.unknownRequests ? " (partial)" : ""}`;
}

// One charge can be split across two routes. A missing price never counts as zero.
export function buckets(rows = [], by = row => family(row.key)) {
  const result = new Map();
  for (const row of rows) {
    const key = by(row), old = result.get(key);
    result.set(key, !old ? { ...row, key } : {
      ...row, key, requests: old.requests + row.requests, estimate: old.estimate || row.estimate,
      usd: row.usd == null ? old.usd : old.usd == null ? row.usd : old.usd + row.usd,
      unknownRequests: old.unknownRequests + row.unknownRequests
    });
  }
  return [...result.values()];
}

export function stopped(s, provider) {
  if (s.me?.thisComputer) return s.can?.executionBlocked ? "Stopped" : "";
  if (s.stop === undefined) return "";
  if (!s.stop || s.stop.unverifiable) return "Stopped";
  const all = s.stop.kills.filter(k => k.scope.kind === "workspace");
  if (all.some(k => k.mode === "stop_all") || s.stop.kills.some(k =>
    k.scope.kind === "provider" && k.scope.id === provider && k.mode === "stop_all")) return "Stopped";
  return !provider && all.some(k => k.mode === "stop_new_effects") ? "Only reading" : "";
}

function companies(s) {
  if (s.keys) return s.keys.companies.filter(c => c.saved === true || c.host);
  const byRef = new Map();
  for (const { id, credential } of s.can?.providers ?? []) {
    if (!credential?.configured || byRef.has(credential.ref || family(id))) continue;
    byRef.set(credential.ref || family(id), { id: family(id), name: companyOf({ provider: id }), from: credential.source, variable: credential.ref });
  }
  return [...byRef.values()];
}

const words = (provider, name) => {
  if (provider === "ollama") return "AMC asks Ollama here. Some models run on Ollama’s computers.";
  if (provider === "openrouter") return "Text goes to OpenRouter, then to the AI you pick.";
  if (provider === SMALL) return "Your words stay on this Mac.";
  if (Object.hasOwn(PROGRAMS, provider)) return `AMC asks ${name} on the computer running AMC.`;
  return `Text goes to ${provider === PLAN ? "OpenAI" : name}.`;
};

/** One AI of the list by its id. Its company answers for an AI that changed its place or is out of the order. */
export const pick = (list, id) => list.find(c => c.id === id) ?? list.find(c => id?.startsWith(c.id + ":"));

/** Every AI that the menu of a chat offers has a line of its own: the order first, then the ones that answered in this browser. A company without one there has one line too. */
export function ais(s) {
  // A program on this computer has no key that would show it. It stands here when somebody chose it, asked it this month, or signed its address.
  const order = s.about?.order ?? [], asked = (s.usage?.model ?? []).map(({ key }) => ({ provider: key.split("/")[0], model: key.slice(key.indexOf("/") + 1) }));
  const known = [...order, ...s.remembered ?? [], ...asked.filter(({ provider }) => Object.hasOwn(PROGRAMS, provider))];
  const costs = buckets(s.usage?.company);
  const list = companies(s).map(c => ({ ...c, kind: "key" }));
  if (s.plan?.state === "connected") list.push({ id: PLAN, name: "ChatGPT plan", kind: PLAN });
  for (const p of s.can?.providers ?? []) {
    if (p.id === SMALL || (Object.hasOwn(PROGRAMS, p.id) && (p.address || known.some(ai => ai.provider === p.id)))) {
      list.push({ id: p.id, name: companyOf({ provider: p.id }), kind: "local", place: p.address });
    }
  }
  const byItself = s.can ? inMenu(s.can, undefined, undefined, order.map(remembered), s.remembered ?? []).filter(ai => !order.some(one => alike(one, ai))) : [];
  return list.flatMap(c => {
    const mine = [...order, ...byItself].filter(ai => family(ai.provider) === c.id && ai.model);
    return (mine.length ? mine : [known.find(ai => family(ai.provider) === c.id && ai.model) ?? {}])
      .map((choice, i, { length }) => ({ c, choice, extra: i > 0, several: length > 1 }));
  }).map(({ c, choice, extra, several }) => {
    const id = c.id, p = s.can?.providers.find(one => one.id === id);
    const rank = order.indexOf(choice) + 1;
    const provider = choice.provider ?? id, model = choice.model ?? p?.models?.[0]?.id ?? null;
    const offer = s.can?.providers.find(one => one.id === provider);
    const blocked = c.kind === PLAN ? Boolean(s.can && ruled(s.can)) : offer?.refused === "rules";
    const stop = stopped(s, provider), price = costs.find(row => row.key === id);
    const one = remembered({ provider, model }), called = calledOf(one);
    return { ...c, provider, model, rank, stop, price, blocked, addressChange: offer?.addressChange, extra, called, ai: called || (several ? modelOf(one) : nameOf(one)),
      text: blocked ? whyRefused(offer) : `${called ? `${modelOf(one)}. ` : ""}${c.host ? `Text goes to ${c.host}, the address that this workspace uses.` : words(id, c.name)}`,
      id: (c.kind === PLAN ? PLAN : `${c.kind}:${id}`) + (extra ? `:${model}` : ""), icon: c.kind === PLAN ? "person" : c.kind === "local" ? "computer" : "key",
      pay: c.kind === PLAN ? "Your ChatGPT plan" : c.kind === "local" ? "No key needed" : "Pay as you go",
      fig: stop || (id === PLAN ? "Only you" : price && !extra ? amount(price) : "") };
  }).sort((a, b) => (a.rank || Infinity) - (b.rank || Infinity) || Number(!a.model) - Number(!b.model)); // nobody can move past one without a model
}

const faults = {
  HOOK_INSTALLATION_DRIFTED: "Its settings changed. Take it out and paste the line again.",
  HOOK_INSTALLATION_INVALID: "The setup is incomplete. Take it out and paste the line again.",
  HOOK_EVENT_METADATA_INVALID: "AMC cannot read the last record.",
  HOOK_EVIDENCE_INTEGRITY_FAILED: "A record did not pass the check. Open Evidence.",
  HOOK_EVIDENCE_UNAVAILABLE: "AMC could not read its records."
};
function history(h, now) {
  if (!h) return "AMC could not read its records.";
  if (h.status === "not_installed") return "AMC does not watch it.";
  if (h.status === "awaiting_first_event") return "AMC waits for the first action.";
  const last = h.evidence?.lastEvent;
  if (h.status === "observed" && last) return `Last record ${when(last.observedAt, now)}.`;
  const reasons = h.reasonCodes.map(code => faults[code]).filter(Boolean);
  if (h.installation.state === "expired" || h.reasonCodes.includes("HOOK_INSTALLATION_EXPIRED")) {
    reasons.unshift(h.installation.expiresAt ? `Watching ended on ${when(h.installation.expiresAt, now, true)}.` : "Watching ended.");
    if (h.mode === "control") reasons.push("AMC refuses every action until you start again.",
      h.provider === "claude-code" ? "Claude Code takes no question either." : "");
  }
  return reasons.join(" ").trim() || "AMC could not check this program.";
}

export function hooks(s) {
  return (s.status?.codingHookProviders ?? []).map(p => {
    const h = s.health?.[p.provider], installed = h && h.installation.state !== "not-installed";
    const control = ["claude-code", "pi"].includes(p.provider) && p.control && p.qualifiedVersions.length > 0;
    const problem = ["expired", "invalid", "drifted"].includes(h?.installation.state);
    const piControl = p.provider === "pi" && h?.mode === "control";
    const verified = installed && !problem && (!piControl || h.installation.governance?.claim === "enforced_at_pi_tool_call");
    const waiting = piControl && installed && !problem && !verified;
    const controlLabel = p.provider !== "pi" || (piControl && verified) ? "Watch and refuse" : "Request control";
    return { ...p, control, controlLabel, waiting, installed, problem, h, name: p.label, id: `hook:${p.provider}`, kind: "hook", icon: "terminal",
      modes: control ? `Watch or refuse with ${p.qualifiedVersions.join(", ")}`
        : p.control ? "Only watch. No qualified control version." : "Only watch. AMC cannot refuse here.",
      text: s.health === undefined ? "Checking records…" : waiting ? h.installation.governance?.note || "AMC could not check Pi." : history(h, s.now), fig: verified && h.installation.expiresAt ? `Until ${when(h.installation.expiresAt, s.now, true)}` : "" };
  });
}

export function tools(s) {
  const places = new Map();
  for (const tool of s.can?.scope?.tools ?? []) {
    for (const key of ["paths", "hosts"]) for (const path of tool[key] ?? []) {
      const folder = key === "paths", id = `tools:${folder ? "folder" : "web"}:${path}`;
      const name = folder ? path.replace(/^\.\//, "").replace(/\/?\*\*$/, "") || "The workspace folder" : path;
      if (!places.has(id)) places.set(id, { id, path, name, icon: folder ? "folder" : "globe", tools: [],
        text: !s.can.scope.ready ? "Unavailable in Chat" : "Each use in Chat asks first." });
      places.get(id).tools.push(tool);
    }
  }
  for (const g of s.tools?.integrity?.status === "trusted" ? s.tools.groups : []) if (g.kind === "mcp-server") {
    places.set(g.groupIdentity, { id: `tools:${g.groupIdentity}`, icon: "tool", name: g.label, tools: g.tools,
      text: `${count(g.tools.length, "tool")} for your chats.` });
  }
  const stop = stopped(s);
  return [...places.values()].map(p => ({ ...p, kind: "tools", stop, fig: stop }));
}

export function skills(list) {
  if (!list) return "AMC could not read the skills.";
  const n = state => list.filter(k => k.state === state).length;
  const used = list.length - n("refused");
  return [used ? `${count(used, "skill")}.` : "No skill yet.", n("waiting") ? `${n("waiting")} to read.` : "",
    n("changed") ? `${n("changed")} stopped after a file changed.` : "", n("refused") ? `${n("refused")} out of use.` : ""].filter(Boolean).join(" ");
}
