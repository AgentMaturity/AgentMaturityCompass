// Human-readable titles for the values accepted by the A4 question banks.
// The server supplies the available choices. An absent term is never invented here.
import { esc, shown } from "./a4Html.js";

const labels = {
  US: "United States (US)", "US-CA": "California (US)", "US-CO": "Colorado (US)", "US-NYC": "New York City (US)",
  "US-NY": "New York State (US)", "US-TX": "Texas (US)", "US-IL": "Illinois (US)", EU: "European Union (EU)",
  IN: "India (IN)", INT: "International", hipaa_covered_entity: "HIPAA covered entity",
  hipaa_business_associate: "HIPAA business associate", eu_financial_entity: "EU financial entity",
  non_bank_financial_institution: "Non-bank financial institution", k12_institution: "School (K–12)",
  higher_education_institution: "College or university", public_service_ai: "AI in public services",
  acts_for_principal_towards_third_parties: "Act for someone when dealing with others",
  consequential_decision_about_people: "Make a decision with significant consequences for a person",
  interacts_with_natural_persons: "Interact directly with people", publishes_synthetic_content: "Publish AI-generated content",
  vehicle_ota_update: "Vehicle software update over the air", vehicle_fallback_drill: "Vehicle fallback drill",
  plant_setpoint_change: "Change an operating limit or target at a plant", agency_vendor_inference: "Run a vendor’s model for an agency",
  pii: "Personal information (PII)", phi: "Protected health information (PHI)", bank_account: "Bank account details",
  card_number: "Payment card numbers", customer_financial: "Customer financial information", credential: "Sign-in credentials",
  children_personal_data: "Children’s personal data", ot_telemetry: "Operational technology data (OT telemetry)",
  novice: "Simple explanation", practitioner: "Practical detail", expert: "Technical detail",
  med: "Medium", advise: "Give advice only", act_with_approval: "Use tools, and ask before a change",
  regulated: "Regulated", standard: "Standard", native: "AMC’s built-in tools", "claude-code": "Claude Code",
  "generic-http": "HTTP gateway", other: "Other integration", pi: "Pi", compose: "Docker Compose",
  helm: "Kubernetes with Helm", not_required: "Approval is not required", required: "Approval is required",
  none: "None of these", unknown: "I’m not sure"
};
const help = {
  stations: "Choose every sector this agent will work in. Use a second sector if the work crosses industries.",
  governance: "Choose regulated for a high or critical risk project that needs stronger review.",
  autonomy: "Start with advice if the agent only needs to answer. Tools can change things in your workspace.",
  tools: "Select only what the agent needs. It reads without a question, and asks before it changes something. Give advice only uses no tools.",
  path: "Choose the way this agent will run. Check which actions AMC can see and stop before you rely on it.",
  target: "AMC prepares the deployment files. A person still needs to apply them.",
  jurisdictions: "Leave this blank to use the markets from Aspire. Choose “I’m not sure” to record that the location needs checking.",
  primaryStation: "Choose one of the sectors brought over from Aspire.",
  domains: "Choose the areas the agent works in. You can select several.",
  roles: "Select the roles your organisation has confirmed for this work. You can choose both.",
  entityTypes: "Choose the descriptions that apply to your organisation.",
  useCases: "Select every activity the agent will take part in.",
  riskClass: "Use the classification your reviewer confirmed. If it is still being checked, choose “I’m not sure”.",
  dataClasses: "Include information the agent can read, receive, create or share."
};

const title = value => value.charAt(0).toUpperCase() + value.slice(1);
const words = term => Object.hasOwn(labels, term) ? labels[term] : title(term.replaceAll("_", " ").replaceAll("-", " "));
export const labelFor = term => term.includes(".") ? term.split(".").map(words).join(" · ") : words(term);

const toolLabels = {
  "fs.read": "Read files", folder_read: "Read in other folders", "fs.write": "Write files", "fs.edit": "Edit files", apply_patch: "Apply file changes",
  ls: "List a folder", glob: "Find files by name", grep: "Search text in files", bash: "Run a command",
  tool_search: "Find tools", memory_search: "Search memory", amc_look: "Look at what AMC knows about the agent", ask_user: "Ask you a question",
  web_fetch: "Read a web page", web_search: "Search the web", todo: "Track tasks", plan: "Plan work",
  plan_exit: "Ask to finish planning", "skill.load": "Read a skill", get_goal: "Read the current goal",
  job_start: "Start a job", job_list: "List jobs", job_output: "Read job output", job_kill: "Stop a job",
  terminal_open: "Open a terminal", terminal_list: "List terminals", terminal_read: "Read terminal output",
  terminal_send: "Send terminal input", terminal_signal: "Signal a terminal", terminal_resize: "Resize a terminal",
  terminal_close: "Close a terminal", acp_delegate: "Ask another agent", acp_delegate_permission: "Review another agent’s request",
  delegate: "Ask a helper", delegate_continue: "Go on with a helper", workflow: "Let helpers work in steps",
  "session.spill_read": "Read a long result again", "session.spill_inspect": "Look at a long result", "session.spill_query": "Search a long result"
};
const toolLabel = (name, plain) => Object.hasOwn(toolLabels, name) ? toolLabels[name] + (plain ? "" : " (" + name + ")") : name;
export const choiceLabel = (id, name, plain = false) => id === "tools" ? toolLabel(name, plain) : labelFor(name);

/** What AMC does when an agent works with tools. The question, the plan and the box before a run say the same. */
export const ASKS = "It reads without a question, and asks before it changes something. House rules can ask more often.";
/** What the tools do, as a part of a sentence: "read files and list a folder". */
export const toolsInWords = (names) => {
  const all = names.map((name) => toolLabel(name, true)).map((label) => label[0].toLowerCase() + label.slice(1));
  return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
};

/** What a tool may touch, for a person. The signed limits with their patterns (`toolLimits`) are for Pro. */
export function toolWords({ name, actionClass, paths = [], deniedPaths = [], hosts = [] }) {
  const where = paths.length && !paths.includes("./**") ? `in ${paths.join(", ")}` : "in this folder";
  const closed = deniedPaths.some((path) => path.includes(".env")) ? " Keys and passwords stay closed." : "";
  const also = name === "job_start" ? " Also needs Run a command." : name === "acp_delegate_permission" ? " Also needs Ask another agent." : "";
  if (name === "bash") return "A command can read and change files. AMC asks first, unless House rules allow it.";
  if (actionClass === "NETWORK_EXTERNAL") return `It reaches ${hosts.length ? hosts.join(", ") : "the web"}.${also}`;
  if (actionClass === "READ_ONLY") return (paths.length ? `It only reads, ${where}.${closed}` : "It changes nothing.") + also;
  return (paths.length ? `It changes files ${where}, and asks first.${closed}` : "It asks first.") + also;
}

export function toolLimits(tool, action = tool.actionClass) {
  const name = tool.name;
  const limits = [["Paths", tool.paths], ["Excluded", tool.deniedPaths], ["Hosts", tool.hosts], ["Programs", tool.binaries]]
    .filter(([, items]) => Array.isArray(items) && items.length)
    .map(([label, items]) => label + " " + items.join(", "));
  if (name === "job_start") limits.push("Also needs Run a command.");
  if (name === "acp_delegate_permission") limits.push("Also needs Ask another agent.");
  return [action, ...limits].filter(Boolean).join(" · ");
}

function toolDetails(ctx, name) {
  const tool = ctx.toolScope.tools.find(item => item.name === name);
  return tool ? `<br><small class="a4-q-help muted">${esc(toolWords(tool))}<span class="pro"> ${esc(toolLimits(tool))}</span></small>` : "";
}

/** The approved revision names the tools. Only the very same signed policy can explain their limits. */
export function buildAccess(session, scope) {
  if (!session) return "";
  if (session.tools === "none") return "<p>It gives advice only and uses no tool. A chat with it opens no folder.</p>";
  const names = session.toolNames;
  if (!Array.isArray(names) || !names.length) {
    return '<p class="status-bad">This earlier plan uses the entire signed tool list. Propose again to choose individual tools.</p>';
  }
  const current = scope?.ready && session.toolsDigest && scope.digest === session.toolsDigest &&
    names.every(name => scope.tools.some(tool => tool.name === name));
  const rows = names.map(name => `<li>${esc(toolLabel(name, true))}<code class="pro"> ${esc(name)}</code>${current ? toolDetails({ toolScope: scope }, name) : ""}</li>`);
  return `<p><strong>What it may do.</strong> ${ASKS} A chat with it gets no other tool.</p><ul class="a4-rows">${rows.join("")}</ul>
    ${current ? "" : '<p class="status-bad">Check access again before approving. AMC could not confirm the limits for this plan. Run Understand and propose again.</p>'}`;
}

export function missingToolMessage(raw) {
  const names = entries(raw);
  if (names.includes("job_start") && !names.includes("bash")) return "To start a job, also select Run a command or remove Start a job.";
  if (names.includes("acp_delegate_permission") && !names.includes("acp_delegate")) return "To review another agent’s requests, also select Ask another agent or remove the review tool.";
  return "";
}

export function validToolAnswer(scope, raw) {
  const names = entries(raw);
  return scope?.ready && names.length > 0 && new Set(names).size === names.length &&
    names.every(name => scope.tools.some(tool => tool.name === name));
}

function entries(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split("\n") : [];
  return list.filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean);
}

function choices(ctx, question) {
  const id = question.id;
  if (ctx.stage === "assemble" && id === "tools") {
    const values = ctx.toolScope?.ready ? ctx.toolScope.tools.map(tool => tool.name) : [];
    return { values, single: false, uncertain: false };
  }
  if (ctx.stage === "adapt" && id === "primaryStation") {
    const carried = entries(ctx.answers.find(row => row.questionId === "stations")?.value);
    const stations = ctx.options?.choices?.aspire?.stations ?? [];
    return { values: stations.filter(term => carried.includes(term)), single: true, uncertain: true };
  }
  if (ctx.stage === "adapt" && Array.isArray(question.terms)) return {
    values: ["useCases", "entityTypes", "dataClasses", "domains"].includes(id) ? [...question.terms, "none"] : question.terms, single: id === "riskClass", uncertain: true
  };
  const values = ctx.options?.choices?.[ctx.stage]?.[id];
  if (Array.isArray(values)) return { values, single: id !== "stations", uncertain: false };
  return null;
}

function canDisplay(answer, spec) {
  if (answer?.value == null) return true;
  const raw = answer.value;
  if (typeof raw !== "string" && (spec.single || !Array.isArray(raw) || raw.some(value => typeof value !== "string"))) return false;
  const selected = entries(raw);
  if (spec.single && selected.length > 1 || (selected.includes("unknown") || selected.includes("none") && spec.values.includes("none")) && selected.length > 1) return false;
  return selected.every(value => spec.values.includes(value) || (spec.uncertain && value === "unknown"));
}

/** Preserve historical answers. A previous tool grant can be replaced, never silently reselected. */
export function choiceField(ctx, question, answer, label) {
  const spec = choices(ctx, question);
  if (!spec || (question.id !== "tools" && !canDisplay(answer, spec))) return null;
  const id = esc(question.id);
  const removed = id === "tools" ? entries(answer?.value).filter(value => !spec.values.includes(value)) : [];
  const warning = id !== "tools" ? "" : `<p class="status-bad" data-choice-retired${removed.length ? "" : " hidden"}>No longer available · ${esc(removed.join(", "))}. Review your selection or clear it.</p>`;
  const advice = id === "tools" && !spec.values.length ?
    '<p class="muted">No approved tools are available. Choose Give advice only or ask an owner to check workspace setup.</p>' : "";
  if (id !== "tools" && spec.values.length === 0) return `<div class="a4-q-label">${esc(label)}</div><p class="muted">${question.id === "primaryStation" ?
    "Finish Understand to bring over your sectors from Aspire. Then choose the main one here." : "There are no choices for this question yet."}</p>`;
  const options = spec.uncertain ? [...spec.values, "unknown"] : spec.values;
  const required = question.id === "stations" ? ctx.project?.industryPack?.stationId : undefined;
  const field = `<textarea name="${id}" data-choice-value hidden${Array.isArray(answer?.value) ? " data-json" : ""}>${esc(answer?.value == null ? "" : shown(answer.value))}</textarea>`;
  const hint = help[question.id];
  const body = spec.single
    ? `<select data-choice data-choice-focus="${id}" aria-labelledby="a4-choice-${id}"><option value="">Choose an answer</option>
      ${options.map(value => `<option value="${esc(value)}">${esc(labelFor(value))}</option>`).join("")}</select>`
    : `<details data-a4-open="choice-${id}"><summary><span data-choice-summary>Choose all that apply</span></summary>
      <div class="a4-choice-list">${options.map(value => `<label><input type="checkbox" data-choice data-choice-focus="${id}-${esc(value)}"
        value="${esc(value)}"${value === required ? " disabled data-pack-station" : ""}><span>${esc(choiceLabel(id, value))}${id === "tools" ? toolDetails(ctx, value) : ""}${value === required ? " (required by this pack)" : ""}</span></label>`).join("")}</div>
      <button class="secondary" type="button" data-choice-clear data-choice-focus="${id}-clear">${required ? "Clear other selections" : "Clear selection"}</button></details>`;
  return `<fieldset class="a4-choices" data-choice-group="${id}"><legend><span class="a4-q-label" id="a4-choice-${id}">${esc(label)}</span>
    ${question.required ? "(required)" : id === "tools" ? "(for tool use)" : "(optional)"}</legend>
    ${hint ? `<small class="a4-q-help muted">${esc(hint)}</small>` : ""}${field}${warning}${advice}${body}</fieldset>`;
}

/** Show the actual saved answer in ordinary language without changing its provenance or the stored value. */
/** Several answers in one line: whole sentences keep their dots, everything else gets commas. */
export const inRow = (values) => (values.some(value => /[.!?]$/.test(value))
  ? values.map(value => (/[.!?]$/.test(value) ? value : value + ".")).join(" ") : values.join(", "));

export function answerSummary(ctx, answer) {
  if (answer.value == null) return "No answer yet";
  const question = ctx.questions.find(row => row.id === answer.questionId);
  const spec = question && choices(ctx, question);
  if (spec && canDisplay(answer, spec)) return entries(answer.value).map(value => choiceLabel(question.id, value)).join(", ");
  if (Array.isArray(answer.value) && answer.value.every(value => typeof value === "string")) return inRow(answer.value);
  return shown(answer.value);
}

export const choiceTarget = field => field?.matches("[data-choice-value]") ?
  field.closest("[data-choice-group]").querySelector("[data-choice]") : field;

function readItems(field, value) {
  if (!value) return [];
  if (!field.hasAttribute("data-json")) return entries(value);
  try { return entries(JSON.parse(value)); } catch { return []; }
}
const sameSet = (left, right) => left.every(entry => right.includes(entry)) && right.every(entry => left.includes(entry));

// Aspire uses the first sector as the agent's domain. Checkbox layout must not change it.
function orderedSectors(current, selected, required) {
  const retained = current.filter(value => selected.includes(value));
  return [...new Set([...(required ? [required] : []), ...retained, ...selected])];
}

/** Restore each control after draft replay and emit the same input event as ordinary answers. */
export function bindChoices(root, focus) {
  for (const group of root.querySelectorAll("[data-choice-group]")) {
    const original = group.querySelector("[data-choice-value]");
    const items = [...group.querySelectorAll("[data-choice]")];
    const select = group.querySelector("select");
    const summary = group.querySelector("[data-choice-summary]");
    const clear = group.querySelector("[data-choice-clear]");
    const retired = group.querySelector("[data-choice-retired]");
    const saved = readItems(original, original.defaultValue);
    const sectors = group.dataset.choiceGroup === "stations";
    const required = group.querySelector("[data-pack-station]")?.value;
    const refresh = () => {
      const current = readItems(original, original.value);
      if (retired) {
        const unavailable = current.filter(value => !items.some(item => item.value === value));
        retired.hidden = !unavailable.length;
        if (!retired.hidden) retired.textContent = "No longer available · " + unavailable.join(", ") + ". Review your selection or clear it.";
      }
      if (select) select.value = current[0] ?? "";
      else {
        for (const item of items) item.checked = current.includes(item.value);
        summary.textContent = current.length ? current.map(value => choiceLabel(group.dataset.choiceGroup, value)).join(", ") : "Choose all that apply";
        clear.disabled = !current.some(value => value !== required);
      }
    };
    const set = selected => {
      const values = sectors ? orderedSectors(readItems(original, original.value), selected, required) : selected;
      const unchanged = sameSet(saved, values) && (!sectors || saved[0] === values[0]);
      original.value = unchanged ? original.defaultValue : values.length === 0 ? "" :
        original.hasAttribute("data-json") ? JSON.stringify(values) : values.join("\n");
      original.dispatchEvent(new Event("input", { bubbles: true }));
    };
    original.addEventListener("input", refresh);
    group.addEventListener("change", ({ target }) => {
      if (!target.matches("[data-choice]")) return;
      if (select) return set(select.value ? [select.value] : []);
      if (target.checked) {
        for (const other of items) {
          if (target !== other && (["unknown", "none"].includes(target.value) || ["unknown", "none"].includes(other.value))) other.checked = false;
        }
      }
      set(items.filter(item => item.checked).map(item => item.value));
    });
    clear?.addEventListener("click", () => {
      set([]);
      items[0]?.focus({ preventScroll: true });
    });
    refresh();
  }
  if (focus) [...root.querySelectorAll("[data-choice-focus]")].find(el => el.dataset.choiceFocus === focus)?.focus({ preventScroll: true });
}
