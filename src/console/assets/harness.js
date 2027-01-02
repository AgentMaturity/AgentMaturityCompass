// Harness record (HP-35): every part that shapes how an agent behaves, as a session started now would see it, and the
// parts that differ between two records of the agent (each a session or a setup fingerprint; never a file). Read-only.
import { pickOne } from "./pickOne.js";
import { stamp } from "./home/facts.js";
import { fill, agentFromUrl, agentPicker, bootPage, card, chartWidth, commandLine, count, el, empty, note, problem, readApi, short, svg, table, TONE, words } from "./hpKit.js";

const LABELS = {
  agentId: "Agent", amcVersion: "AMC version", folderTrust: "Folder trust", instructionFiles: "Instruction files", hooks: "Hooks", skills: "Skills",
  toolsConfig: "Tools policy", actionPolicy: "Action policy", approvalPolicy: "Approval policy", budgets: "Budgets", compiledPolicy: "Compiled policy",
  managedFloor: "Organisation floor", mcpServers: "MCP servers", subagents: "Sub-agent definitions", agentResources: "Agent files", sandbox: "Shell sandbox",
  planMode: "Plan mode", approvalMode: "Approval mode", approvalGate: "Approval gate", runLimits: "Stop limits", turnGuards: "Turn guards",
  verifyOnStop: "Checks when the agent stops", validation: "Validation checks", retries: "Model request retries", delegation: "Delegation bounds",
  shell: "Shell decision", toolMode: "Tool dispatch mode", tools: "Tools mode", toolFilter: "Skill tool filter", subagent: "Sub-agent definition",
  model: "Model", fallbackRoutes: "Fallback routes", providerParams: "Provider settings", loopSettings: "Loop settings", systemPrompt: "System prompt",
  offeredTools: "Tools offered to the model", composition: "Composition"
};
const label = (name) => LABELS[name] ?? words(name);

/** One part in a few words: none, a short digest, a count, or the state it names. */
function summary(value) {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return /^[0-9a-f]{64}$/.test(value) ? short(value) : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "none" : `${value.length}: ${value.slice(0, 6).map((item) => item?.name ?? item?.path ?? item?.id ?? "?").join(", ")}${value.length > 6 ? ", …" : ""}`;
  if ("unreadable" in value) return `could not be read (${words(value.unreadable).toLowerCase()})`;
  if ("trusted" in value) return value.trusted ? "trusted" : "not trusted";
  if ("active" in value) return value.active ? "active" : `not active (${words(value.status).toLowerCase()})`;
  if ("signed" in value) return value.sha256 === null ? "none" : `${short(value.sha256)}${value.signed ? " (signed)" : " (signature does not verify)"}`;
  if ("state" in value) return words(value.state).toLowerCase();
  return count(Object.keys(value).length, "setting");
}
const toneOf = (value) => (value === null || value === undefined || (Array.isArray(value) && value.length === 0) ? "none"
  : typeof value === "object" && !Array.isArray(value) && ("unreadable" in value || value.trusted === false || value.signed === false) ? "stop" : "ok");

/** A grid of tiles, one per part, coloured by `toneFor(name)`; the table after it says the same in words. */
function grid(names, toneFor, title) {
  const w = chartWidth(), cols = w < 600 ? 2 : 3, tileW = w / cols, tileH = 34;
  return el("figure", { style: "margin-inline:0;max-width:100%" }, svg("svg", { viewBox: `0 0 ${w} ${Math.ceil(names.length / cols) * tileH + 4}`, width: String(w), style: { maxWidth: "100%", height: "auto" }, role: "img", "aria-label": title },
    svg("title", {}, title),
    names.map((name, at) => {
      const x = (at % cols) * tileW + 2, y = Math.floor(at / cols) * tileH + 2;
      return svg("g", {}, svg("rect", { x, y, width: tileW - 4, height: tileH - 4, rx: 6, style: { fill: "var(--surface-2)", stroke: TONE[toneFor(name)], strokeWidth: "3" } }),
        svg("text", { x: x + 10, y: y + 20, style: { fill: TONE.ink, fontSize: "13px" } }, label(name).slice(0, cols === 2 ? 22 : 26)));
    })));
}

async function diffCard(agentId, sessions) {
  const options = sessions.filter((session) => !session.unreadable).map((session) => el("option", { value: session.sessionId, text: `${stamp(new Date(session.startedAt).getTime())} (${session.sessionId.slice(0, 12)}…)` }));
  const out = el("div", { "aria-live": "polite" });
  const pick = (name, at) => el("label", {}, el("span", { class: "muted", text: name === "a" ? "First record (A)" : "Second record (B)" }),
    el("input", { name, list: "harnessSessions", required: true, maxlength: "128", value: options[at]?.value ?? "", placeholder: "session id or harness digest" }));
  const form = el("form", { class: "row wrap", "aria-label": "Compare two harness records" }, pick("a", 1), pick("b", 0), el("button", { type: "submit", text: "Compare" }),
    el("datalist", { id: "harnessSessions" }, options));
  const rows = sessions.filter((session) => !session.unreadable).map((session) => ({ value: session.sessionId, at: new Date(session.startedAt).getTime(), name: `${session.turns} ${session.turns === 1 ? "answer" : "answers"}, ${session.actions.length + session.moreActions} ${session.actions.length + session.moreActions === 1 ? "action" : "actions"}` })).sort((a, b) => b.at - a.at);
  pickOne(form.elements.a, "First record (A)", rows, "No record yet");
  pickOne(form.elements.b, "Second record (B)", rows, "No record yet");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    fill(out, note("Comparing…"));
    try {
      const query = new URLSearchParams({ agentId, a: form.elements.a.value.trim(), b: form.elements.b.value.trim() });
      const data = await readApi(`/api/v1/console/harness/diff?${query}`);
      const changed = new Set(data.diff.changed), notCompared = new Set(data.diff.notCompared);
      const names = [...new Set([...Object.keys(data.a.record.workspace ?? {}), ...Object.keys(data.a.record.run ?? {}).filter((key) => key !== "settings"),
        ...Object.keys(data.a.record.run?.settings ?? {}), ...changed, ...notCompared])];
      fill(out, 
        grid(names, (name) => (changed.has(name) ? "stop" : notCompared.has(name) ? "none" : "ok"), "Parts that differ (red), match (green) or were not compared (grey)"),
        note("Red: differs. Green: the same. Grey: not compared."),
        el("p", {}, data.diff.same ? "Same harness: every part matches." : data.diff.changed.length ? `Changed: ${data.diff.changed.map(label).join(", ")}.` : "Nothing that both records name changed."),
        data.diff.notCompared.length ? note(`Not compared (one record has no session part): ${data.diff.notCompared.map(label).join(", ")}.`) : null,
        table([["A", `${data.a.label}, harness ${short(data.a.digest)}`], ["B", `${data.b.label}, harness ${short(data.b.digest)}`]]));
    } catch (error) {
      fill(out, problem(error));
    }
  });
  return card("Compare two records", options.length < 2 ? note("This needs two records of this agent.") : null, form, out);
}

void bootPage(async (app) => {
  const agentId = agentFromUrl();
  const [shown, sessions] = await Promise.all([readApi(`/api/v1/console/harness/agents/${encodeURIComponent(agentId)}`),
    readApi(`/api/v1/evidence/sessions?agentId=${encodeURIComponent(agentId)}&limit=50`).then((data) => data.sessions ?? []).catch(() => [])]);
  const parts = Object.entries(shown.record?.workspace ?? {});
  fill(app, agentPicker(agentId),
    card(`Setup of agent ${agentId} now`,
      parts.length ? grid(parts.map(([name]) => name), (name) => toneOf(shown.record.workspace[name]), "Parts of the setup, cannot be read or not trusted (red)")
        : empty("Record a session to see the tools, rules and settings this agent used.", `amc harness show --agent ${agentId}`),
      parts.length ? note("Green: set. Grey: empty. Red: cannot be read, or not trusted. The table says the same in words.") : null,
      table(parts.map(([name, value]) => [label(name), summary(value)]), { caption: "Harness parts" }),
      note(`Fingerprint of the workspace settings ${short(shown.workspaceDigest)}. The model, prompt, tools offered and run settings are fixed when a session starts, so they are in that session's record.`),
      el("p", {}, el("a", { href: "./folder-instructions", text: "See what this folder tells the AI" })),
      commandLine("In a terminal: ", `amc harness show --agent ${agentId}`)),
    await diffCard(agentId, sessions));
});
