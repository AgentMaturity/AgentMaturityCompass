// Questions for the three later parts. Only a confirmed paper contributes values to a write.
import { choiceLabel, inRow, labelFor, missingToolMessage, toolLimits, toolWords, validToolAnswer } from "../a4Choices.js";
import { companyOf, madeUp, modelOf, nameOf, ordered, PROGRAMS, recall } from "../chat/ais.js";
import { html } from "../look/html.js";
import { aiWords } from "./needs.js";

export const STAGES = { setup: "assemble", rules: "adapt", live: "activate" };
export const partOf = stage => Object.keys(STAGES).find(key => STAGES[key] === stage);
export const partAddress = (id, stage) => `./a4?new=1&project=${encodeURIComponent(id)}&part=${partOf(stage)}`;
const unique = list => [...new Set(list)];
const list = v => (Array.isArray(v) ? v : typeof v === "string" ? v.split("\n") : []).map(s => String(s).trim()).filter(Boolean);
const choice = (value, label = value, detail = "") => ({ value, label, detail });
const question = (id, short, ask, help, choices = [], extra = {}) => ({ id, short, ask, help, choices, keys: [id], optional: false, ...extra });
const free = (id, short, ask, help, ideas, values, name = v => v) =>
  question(id, short, ask, help, unique([...ideas, ...list(values[id])]).map(v => choice(v, name(v))), { many: true, add: true });

/** The AIs that the person uses in Chat stand first; the usual one is chosen until they take another. */
export const inChat = ({ providers = [], start }) => [...ordered({ start }), ...recall()].filter(ai => ai.model && !madeUp(ai) && providers.some(p => p.id === ai.provider && p.refused !== "rules"))
  .map((ai, at) => choice(`${ai.provider}:${ai.model}`, nameOf(ai), `${at ? "You use it in Chat" : "Your usual AI"} · ${modelOf(ai) === nameOf(ai) ? companyOf(ai) : modelOf(ai)}`));
/** The second way to a company, and what AMC sends there that it does not send the first way. */
const SECOND = { "openai-responses": ["Responses", "read PDF files"], "gemini-audio": ["Audio", "listen to sound"] };
function aiChoices(state) {
  const { providers = [] } = state, first = inChat(state);
  const ais = providers.filter(p => p.refused !== "rules" && p.id !== "stub" && !["ondevice", "chatgpt", "codex"].includes(p.id)
    && (p.local || p.credential?.configured || (!p.credential && p.models?.length)));
  return [...first, ...ais.flatMap(p => {
    const [way, also] = SECOND[p.id] ?? [], title = [companyOf({ provider: p.id }), way].filter(Boolean).join(" ");
    return p.models?.length ? p.models.map(m => choice(`${p.id}:${m.id}`, `${title} · ${m.name || m.id}`))
      : first.some(({ value }) => value.startsWith(p.id + ":")) ? [choice(p.id + ":", `Another AI ${p.local ? "in" : "of"} ${title}`)]
        : [choice(p.id + ":", title, p.local ? "If installed on this computer" : also ? `Its AIs can also ${also}` : "")];
  }), ...(providers.some(p => p.id === "stub" && p.refused === "rules") ? [] : [choice("stub", "Practice AI. Made-up answers, no key, no cost.")])].filter((one, at, all) => all.findIndex(({ value }) => value === one.value) === at);
}

/** The AIs of the company or program in `prefix` ("mistral:") that do not stand in the question by themselves. The one that AMC suggests is the first. */
export function otherAis(state, prefix) {
  const { models = [], suggested } = state.ais?.[prefix] ?? {}, shown = aiChoices(state).map(({ value }) => value);
  return models.filter(({ id }) => !shown.includes(prefix + id)).sort((one, two) => (two.id === suggested) - (one.id === suggested));
}

const acting = values => values.autonomy === "act_with_approval";
const actions = { READ_ONLY: "Read only", WRITE_LOW: "Make small changes", WRITE_HIGH: "Make important changes",
  DEPLOY: "Put changes into use", SECURITY: "Change security settings", FINANCIAL: "Handle money",
  NETWORK_EXTERNAL: "Contact other services", DATA_EXPORT: "Send data out", IDENTITY: "Manage accounts" };
/** "It must never send anything itself." is no work. It stands in the Job already, among what the agent never does. */
const FORBIDS = /^((it|you|they|please|and|but|(the|this|my|our) \w+)\s+)*(never|nobody|no one|(must|may|can|should|shall|will|do|does|is|are)\s*(never|not|n['’]t)|(ca|wo)n['’]t)\b/i;
function setup({ job = {}, values, options, scope, providers, start }) {
  const goals = list(job.goals);
  const work = (goals.length ? goals : list(job.problem ?? job.job)).flatMap(g => g.split(/(?<=[.!?])\s+/)).filter(sentence => !FORBIDS.test(sentence));
  const tools = scope?.ready && Array.isArray(scope.tools) ? [...scope.tools].sort((a, b) => Number(b.actionClass === "READ_ONLY") - Number(a.actionClass === "READ_ONLY")) : [];
  const paths = options.choices?.assemble?.path ?? [];
  const act = acting(values);
  return [
    free("capabilities", "The work", "What must it be able to do?", "Name the work, not the program. For example: draft a reply.", work, values),
    question("autonomy", "What it may do", "May it act, or does it only answer?", "Choose how much it may do on its own.", [
      choice("advise", "It only answers", "It reads what you give it and writes an answer. It uses no tool."),
      choice("act_with_approval", "It may act, and asks first", "It may use the tools you choose. It reads without a question, and asks before it changes something.")
    ], { keys: ["autonomy", act ? "path" : "tools"] }),
    ...(act ? [question("tools", "Tools", "Which tools may it use?", "Choose only what it needs. A chat with this agent gets no other tool.",
      tools.map(t => choice(t.name, choiceLabel("tools", t.name, true), html`${toolWords(t)}<span class="pro"> ${toolLimits(t, actions[t.actionClass])}</span>`)), { many: true })] : []),
    question("providers", "Its AI", "Which AI does the work?", "Choose one AI for this agent.", aiChoices({ providers, start }), { initial: inChat({ providers, start })[0]?.value }),
    ...(!act ? [question("path", "Who runs it", "Who runs it?", "Choose where the work happens.",
      paths.map(p => choice(p, p === "native" ? "AMC, on this computer" : labelFor(p))), { initial: "native" })] : [])
  ];
}

export function partQuestions(state) {
  if (state.stage === "assemble") return setup(state);
  if (state.stage === "adapt") return rules(state);
  return live(state);
}

/** A rule or a file that the plan was made with is another one now. */
export const filesChanged = readiness => (readiness?.items ?? []).some(({ id, status }) => id === "resources.current" && status === "BLOCKED");
/** An unseen default or an optional answer from the long form never goes into this request. After a rule or a file changed, an answer counts as it is: saved again, it makes the new version. */
export function partAnswers(state) {
  const out = [], again = filesChanged(state.readiness);
  for (const q of partQuestions(state)) {
    if (!state.seen.includes(q.id)) continue;
    for (const questionId of q.keys) {
      const value = state.values[questionId] ?? null;
      if (again && value !== null && state.saved[questionId] !== undefined || JSON.stringify(value) !== JSON.stringify(state.saved[questionId] ?? null)) out.push({ questionId, value });
    }
  }
  return out;
}

const facts = {
  useCases: ["Work", "What does it do?", "Some rules count only for some work. Choose everything that fits."],
  jurisdictions: ["Places", "Where does it work?", "Choose every place whose rules apply."],
  primaryStation: ["Main field", "Which field matters most?", "Choose one of the fields named in the Job."],
  domains: ["Areas", "Which area of that field?", "Choose every area that fits."],
  roles: ["Your part", "What is your part?", "Choose all the ways you take part."],
  entityTypes: ["Organisation", "What kind of organisation are you?", "Choose all that fit."],
  riskClass: ["Risk", "Which risk class did your expert name?", "Leave it open if you are unsure."],
  dataClasses: ["Data", "Which kinds of data does it see?", "Include what it reads, writes or shares."]
};
const uses = {
  consequential_decision_about_people: "Decides something important about a person",
  interacts_with_natural_persons: "Talks with people directly",
  acts_for_principal_towards_third_parties: "Speaks for someone towards others",
  publishes_synthetic_content: "Publishes text or pictures made by AI",
  payment_proposal: "Proposes payments", reconciliation: "Compares accounts or lists"
};
const roles = { provider: "We build it", deployer: "We use it", distributor: "We pass it on", vendor: "We sell it" };
const factQuestion = id => Object.hasOwn(facts, id) ? facts[id][1] : "";
export function neededFacts(readiness) {
  const codes = readiness?.items?.find(i => i.id === "plan_no_missing_facts")?.reasonCodes ?? [];
  return Object.keys(facts).filter(id => codes.includes("ANSWER_NEEDED:" + id));
}
const language = code => {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code; } catch { return code; }
};
const termNames = id => id === "useCases" ? uses : id === "roles" ? roles : {};
const termLabel = (id, value) => Object.hasOwn(termNames(id), value) ? termNames(id)[value] : labelFor(value);
export function ruleRow({ questionId: id, value }) {
  const state = { values: { [id]: value }, job: {}, options: {}, ask: Object.hasOwn(facts, id) ? [id] : undefined };
  const q = rules(state).find(item => item.id === id);
  if (!q || !filled(value)) return null;
  const label = v => q.choices.find(c => c.value === v)?.label ?? (v === "none" ? "None of these" : termLabel(id, v));
  return { ask: q.ask, answer: list(value).map(label).join(", ") };
}
function rules({ values, job, options, languages = [], readiness, ask }) {
  const needed = neededFacts(readiness);
  const first = ask ? [] : [
    free("audiences", "People", "Who uses it, and who is affected?", "Include people who will read its answers.", list(job.audience), values),
    free("languages", "Languages", "Which languages does it work in?", "Choose all it needs to read or write.", [...languages, "en"], values, language)
  ];
  const ids = Object.keys(facts).filter(id => ask ? ask.includes(id) : id === "useCases" || needed.includes(id));
  return [...first, ...ids.map(id => {
    const bank = options.questions?.adapt;
    const terms = id === "primaryStation" ? list(values.stations ?? job.stations)
      : options.catalogTerms?.[id] ?? (bank?.questions ?? bank ?? []).find(q => q.id === id)?.terms ?? [];
    const names = termNames(id);
    const top = Object.keys(names).filter(t => terms.includes(t));
    const choices = unique([...top, ...terms]).map(t => choice(t, termLabel(id, t)));
    if (terms.length && ["useCases", "domains", "entityTypes", "dataClasses"].includes(id)) choices.push(choice("none", "None of these"));
    const [short, askText, help] = facts[id];
    return question(id, short, askText, help, choices, { optional: true, many: !["primaryStation", "riskClass"].includes(id), top: top.length });
  })];
}

// Gateway defaults in gateway/config.ts. A practice answer has no route. Sites may use custom routes.
export function liveRoute(ai = "") {
  const id = ai.split(":")[0];
  if (Object.hasOwn(PROGRAMS, id)) return "/local";
  if (id === "xai") return "/grok";
  if (id === "openai-responses") return "/openai";
  if (id === "gemini-audio") return "/gemini";
  return ["openai", "anthropic", "gemini", "openrouter", "groq", "mistral", "deepseek", "together", "fireworks"].includes(id) ? "/" + id : "";
}
export const routes = ["stagingRoutes", "productionRoutes"];
export const budgets = ["budgetRequestsPerMinute", "budgetTokensPerMinute"];
const scopes = ["gateway:llm", "toolhub:intent", "toolhub:execute"];
function live({ setup = {}, values }) {
  const model = setup.providers?.split(":").slice(1).join(":").trim();
  return [
    question("target", "Where", "Where will it run?", "AMC writes the files. A person puts them in place.",
      [choice("compose", "On one computer", "with Docker"), choice("helm", "In a cluster", "with Kubernetes")]),
    question("destinationRef", "Address", "At which address will AMC answer there?", "Use a host name and port, for example amc.example.internal:443."),
    { ...free("modelAllowlist", "AI and routes", "Which AI may it ask there?", "Choose the models and check both routes.", model ? [model] : [], values),
      keys: ["modelAllowlist", ...routes] },
    question("leaseScopes", "Access", "What may it reach?", "Give it only the access it needs.",
      [choice(scopes[0], "Only the AI"), choice(scopes.join(","), "The AI, and the tools it asks for")],
      { initial: acting(setup) ? scopes : scopes.slice(0, 1) }),
    question(budgets[0], "Limits", "How much may it use in a minute?", "A token is a small piece of text.", [
      choice("10,20000", "A little: 10 requests, 20,000 tokens"), choice("30,60000", "Normal: 30 requests, 60,000 tokens"),
      choice("120,240000", "A lot: 120 requests, 240,000 tokens"), choice("own", "My own numbers")
    ], { keys: budgets })
  ];
}

const single = ["autonomy", "path", "providers", "primaryStation", "riskClass", "target", "destinationRef", ...budgets];
export function partValues(rows) {
  return Object.fromEntries(rows.filter(r => r.value != null).map(({ questionId: id, value }) =>
    [id, single.includes(id) ? String(value).trim() : list(value)]));
}
const filled = value => list(value).length > 0 && !list(value).includes("unknown");
export function complete(q, values) {
  if (q.id === "autonomy") return filled(values.autonomy) && (!acting(values) || values.path === "native");
  return q.keys.every(id => filled(values[id]));
}
export function papers(state) {
  const v = state.values;
  return Object.fromEntries(partQuestions(state).map(q => {
    const name = value => q.choices.find(c => c.value === value)?.label ?? value;
    const text = q.id === "providers" ? aiWords(v.providers) : q.id === budgets[0] ? budgets.map((key, i) => Number(v[key]).toLocaleString("en") + (i ? " tokens" : " requests")).join(", ")
      : q.id === "autonomy" && acting(v) ? name(v.autonomy) + " · AMC, on this computer"
      : q.id === "leaseScopes" ? name(list(v[q.id]).join(","))
        : q.id === "modelAllowlist" ? [list(v.modelAllowlist).join(", "), "Test: " + list(v.stagingRoutes).join(", "), "Live: " + list(v.productionRoutes).join(", ")].join(" · ")
          : inRow(list(v[q.id]).map(name));
    return [q.id, complete(q, v) ? text : ""];
  }));
}

// Keep the browser check identical to DESTINATION_REF in spec/activate.ts.
const destination = /^(?=.{1,253}(:|$))[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/;
export function problem(state, id, v) {
  if (id === "destinationRef" && !destination.test(v[id] ?? "")) return "Use a lowercase host name and optional port. Leave out https://, paths and sign-in details.";
  if (id === budgets[0] && budgets.some(key => !/^[1-9][0-9]{0,8}$/.test(v[key]))) return "Use two whole numbers from 1 to 999,999,999.";
  if (!filled(v[id])) return "Choose an answer or fill in the field first.";
  if (id === "providers" && !aiChoices(state).some(c => c.value.endsWith(":") ? v.providers.startsWith(c.value) : v.providers === c.value)) return "Choose an AI from the current list.";
  if (id === "tools") return !validToolAnswer(state.scope, v.tools) ? "Choose tools from the current list." : missingToolMessage(v.tools);
  if (id === "providers" && v.providers !== "stub" && !/^[^:]+:.{1,200}$/.test(v.providers)) return "Choose one of its AIs, or write the name of one.";
  if (id === "modelAllowlist") {
    if (v[id].length > 64 || v[id].some(m => m.length > 128)) return "Choose up to 64 models with names up to 128 letters long.";
    if (routes.some(key => !v[key]?.length || v[key].some(r => !/^\/[A-Za-z0-9._~/-]{0,199}$/.test(r)))) return "Enter a route starting with / for testing and for live work.";
  }
  return "";
}

/** A rule that must be settled waits for an answer. Until then AMC lets nobody ask for approval, so no request can be open. */
export function planWaits(readiness) {
  const item = readiness?.items?.find(i => i.id === "plan_unresolved");
  return Boolean(item?.mandatory && item.status === "WAITING" && !item.acknowledged && neededFacts(readiness).length);
}
export const missingText = n => `AMC needs ${n} answer${n === 1 ? "" : "s"} for this part. It takes about a minute.`;
const withFacts = (n, open, strict) => `AMC has ${n + open} short questions for this part. ${
  strict ? "This plan is strict, so each one needs an answer." : `You can leave ${open} of them open.`}`;
export function partMove(ctx, missing = []) {
  const { stage, project, readiness } = ctx;
  if (!partOf(stage)) return null;
  const allowed = ctx.allowed ?? readiness?.allowed, change = allowed?.ask?.allowed === true;
  const href = partAddress(project.projectId, stage);
  const waiting = "An owner or builder of this agent can answer.";
  const item = readiness?.items?.find(i => i.id === "plan_unresolved"), ids = neededFacts(readiness);
  if (missing.length) {
    // The page asks for the work of the agent and for every fact a rule waits for in the same go.
    const work = stage === "adapt" && !ids.includes("useCases") && !ctx.answers?.some(a => a.questionId === "useCases" && filled(a.value));
    const open = stage === "adapt" ? ids.length + Number(work) : 0;
    return { title: "A few questions first", questions: true,
      now: open ? withFacts(missing.length, open, item?.reasonCodes?.includes("REGULATED_READY_PLAN_ONLY")) : missingText(missing.length),
      ...(change ? { act: { label: "Answer them", href } } : { why: waiting, waits: true }) };
  }
  if (stage !== "adapt" || !planWaits(readiness)) return null;
  const strict = item.reasonCodes.includes("REGULATED_READY_PLAN_ONLY");
  const acknowledge = !strict && allowed?.acknowledge?.allowed === true;
  // Readiness lists at most 32 mandatory rules. The resolved plan has the full count.
  const listed = item.reasonCodes.filter(c => c.startsWith("UNRESOLVED:")).length;
  const count = ctx.stageRevision?.spec?.plan?.requirements?.filter(r => r.applicability === "unresolved" && r.missingFacts?.some(id => ids.includes(id))).length
    || (listed < 32 ? listed : 0);
  const rules = count === 1 ? "1 rule depends" : count ? `${count} rules depend` : "Some rules depend";
  const why = strict ? "This plan is strict, so AMC needs the answer." : acknowledge ? "" : "Only a project owner can go on without the answer.";
  return { questions: true, open: ids.length, acknowledge, title: `Some rules need ${ids.length === 1 ? "one more answer" : ids.length + " more answers"}`,
    now: `${rules} on something AMC does not know yet: ${ids.map(factQuestion).join(" ")}`,
    why: [!change && waiting, why].filter(Boolean).join(" "),
    ...(change ? { act: { label: "Answer", href: href + "&ask=" + ids.join(",") } } : { waits: true }) };
}
