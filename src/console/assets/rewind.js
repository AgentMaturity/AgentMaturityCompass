// File rewind (HP-06): per session, the file checkpoints it kept and what a rewind to an earlier turn would put back and
// what it cannot. Read-only: the rewind itself needs a person at an interactive terminal who types the word "rewind",
// so this page names that command and changes nothing.
import { fill, visible, agentFromUrl, agentPicker, bars, bootPage, card, commandLine, count, el, empty, note, pill, problem, readApi, short, table, when, words } from "./hpKit.js";

const ACTIONS = { restore: ["Put back", "ok"], recreate: ["Re-create (the session deleted it)", "ok"], remove: ["Remove (the session created it)", "wait"], already: ["Already back", "none"] };
const NOT_COVERED = "A rewind never undoes changes made by shell commands, background jobs, terminals, child agents, workflows, MCP tools or code runs; "
  + "files outside this workspace; anything sent or done elsewhere; files too large to keep a copy of; or folders the session created.";

function planView(sessionId, plan, data) {
  const files = plan.files ?? [], conflicts = plan.conflicts ?? [];
  // Short names for the chart; the table below says each in full.
  const SHORT = { restore: "Put back", recreate: "Re-create", remove: "Remove", already: "Already back" };
  const counts = Object.entries(ACTIONS).map(([action, [, tone]]) => ({ label: SHORT[action], tone, value: files.filter((file) => file.action === action).length }));
  return el("div", {},
    bars([...counts, { label: "Cannot be put back", tone: "stop", value: conflicts.length }, { label: "Other calls not covered", tone: "wait", value: plan.uncoveredCalls ?? 0 }],
      { label: `What a rewind of this session to turn ${plan.toTurn} would do` }),
    plan.unfinishedIntendedEventId ? note("An earlier rewind of this session did not finish; files already back count as done.", "status-bad") : null,
    files.length || conflicts.length ? null : note("No file changed by this session's file tools after that turn."),
    files.length ? table(files.map((file) => {
      const [label, tone] = ACTIONS[file.action] ?? [words(file.action), "none"];
      return [visible(file.path), pill(label, tone), file.toSha256 === null ? "removed" : `${file.bytes} bytes`, `${short(file.fromSha256)} to ${short(file.toSha256)}`, file.flags.length ? `Look twice: ${file.flags.join(", ")}` : ""];
    }), { head: ["File", "What happens", "Size", "Content", "Note"] }) : null,
    data.moreFiles ? note(`${count(data.moreFiles, "more file is", "more files are")} in the terminal plan.`) : null,
    conflicts.length ? el("div", {}, el("h3", { class: "tool-subhead", text: "Cannot be put back" }), table(conflicts.map((conflict) => [visible(conflict.path), conflict.words]), { head: ["File", "Why"] })) : null,
    plan.uncoveredCalls ? note(`${count(plan.uncoveredCalls, "other tool call")} that can change things ran after turn ${plan.toTurn}; whatever they changed stays as it is.`) : null,
    note(NOT_COVERED),
    commandLine("To rewind, a person runs this at an interactive terminal, reads the plan and types rewind: ", `amc session rewind ${sessionId} --to-turn ${plan.toTurn}`),
    conflicts.length ? note("With files that cannot be put back, a rewind changes nothing unless --only-clean is added.") : null,
    commandLine("Then continue the conversation from that turn: ", `amc agent-loop chat --fork-from ${sessionId}`));
}

void bootPage(async (app) => {
  const agentId = agentFromUrl();
  const list = await readApi(`/api/v1/evidence/sessions?agentId=${encodeURIComponent(agentId)}&limit=50`);
  const sessions = (list.sessions ?? []).filter((session) => !session.unreadable);
  if (sessions.length === 0) {
    fill(app, agentPicker(agentId), card("Sessions", empty("This agent has no sessions yet, so there is nothing to put back. This command starts a chat with an agent in the terminal. Afterwards the chat stands here, and you see which of its changes AMC can put back.", "amc agent-loop chat")));
    return;
  }
  const out = el("div", { "aria-live": "polite" });
  const params = new URLSearchParams(window.location.search);
  const sessionSelect = el("select", { name: "session", required: true }, sessions.map((session) => el("option", { value: session.sessionId,
    text: `${when(session.startedAt)}, ${count(session.turns, "turn")}${session.sealed ? ", sealed" : ""}`, selected: session.sessionId === params.get("session") })));
  const turnInput = el("input", { name: "turn", type: "number", min: "0", step: "1", required: true, value: params.get("turn") ?? "0" });
  const form = el("form", { class: "row wrap", "aria-label": "Rewind plan" },
    el("label", {}, el("span", { class: "muted", text: "Session" }), sessionSelect),
    el("label", {}, el("span", { class: "muted", text: "Keep turns up to (0 means before the first turn)" }), turnInput),
    el("button", { type: "submit", text: "Show the plan" }));
  const syncMax = () => { turnInput.max = String(sessions.find((session) => session.sessionId === sessionSelect.value)?.turns ?? 0); };
  sessionSelect.addEventListener("change", syncMax);
  syncMax();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const sessionId = sessionSelect.value, turn = turnInput.value.trim();
    fill(out, note("Working out the plan…"));
    try {
      const data = await readApi(`/api/v1/console/rewind/sessions/${encodeURIComponent(sessionId)}?toTurn=${encodeURIComponent(turn)}`);
      fill(out, planView(sessionId, data.plan, data),
        data.checkpointLines?.length ? card("Checkpoints and earlier rewinds", el("ul", {}, data.checkpointLines.map((line) => el("li", { text: line })))) : null);
    } catch (error) {
      fill(out, problem(error));
    }
  });
  fill(app, agentPicker(agentId), card("Plan a rewind", note("Pick a session and the last turn to keep. The plan reads the files as they are now; nothing is changed."), form, out));
});
