// The fields of a draft, and the way back from the fields to the rules (docs/MANAGED_POLICY.md). What a file holds and no
// field shows stays in the draft as it is. AMC checks every value again (src/managed/draftPolicy.ts).
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { group, table } from "../look/parts/facts.js";
import { typedValue, typedWords } from "../preferences/rows.js";

/** [setting, the value that a tick writes, words, what it means]. Without the tick the rule is not there. */
const NOBODY = [["signing.required", true, "AMC signs every chat", "Without signing no chat starts."],
  ["folderTrust.requirePersonConsent", true, "A person trusts each folder first", "Before that, no AI works in it."],
  ["shell.allowUnconfined", false, "Commands stay inside the fence", "Nobody can let them run outside it."],
  ["tools.shellEgress", false, "Commands get no network", "Also where a folder allows some sites."],
  ["extensions.unreviewedSkills", false, "Only signed skills", "A skill without a signature stays off."],
  ["extensions.workspaceCommandHooks", false, "No hooks of a folder", "Programs that a folder brings do not run."],
  ["person.aboutYou", false, "Nothing about people", "No AI reads what people told AMC about themselves."]];
const SERVERS = [["extensions.workspaceMcpServers", false, "No tool servers at all", "An AI gets no tools from other programs."],
  ["extensions.mcpSampling", true, "Tool servers may ask an AI", "After a person said yes. Without this tick they may not."]];
const PAPERS = [["issuance.requireHeadAnchor", true, "Compare the end of the records first", "With a copy that is kept elsewhere."],
  ["issuance.requireSealCheck", true, "Check the seals of the records first", "A broken seal stops the paper."],
  ["sessions.startAuthentication", "full", "Check all earlier records when a chat starts", "A start can take longer."]];
const TICKS = [...NOBODY, ...SERVERS, ...PAPERS];
/** What only a file can say. The page names it, so that nobody misses it. */
const NO_FIELD = { "residency.rules": "where protected data may go", "actionPolicy.minEffectiveQuestionLevels": "levels that an agent has to reach", "actionPolicy.requireAssurancePacks": "checks that an agent has to pass" };
const EVENTS = [["PreToolUse", "Before an AI uses a tool"], ["UserPromptSubmit", "Before a question goes out"], ["PermissionRequest", "When AMC asks for a yes"]];
const KEPT = [["evidence_events", "Records"], ["payloads", "Contents of requests and answers"], ["receipts", "Receipts"], ["logs", "Logs"]];
const TRUST = [["SELF_REPORTED", "Any record, also its own"], ["ATTESTED", "Records that somebody signed for"], ["OBSERVED", "Records that AMC made itself"], ["OBSERVED_HARDENED", "Records that AMC made in a closed set-up"]];
/** What programs may do on the web through AMC. The first one counts when a file says nothing. */
const WEB = [["refuse-provider-hosts", "Use it, but reach no AI past these rules"], ["refuse-all", "Not use it at all"]];
const HONEST = "This holds as long as nobody changes the signed files of a folder.";
const FIREWALL = [["observe", "Write it down"], ["warn", "Warn"], ["block", "Stop it"]];

const at = (floor, name) => name.split(".").reduce((part, key) => part?.[key], floor);
/** The rules with this one changed, or without it. A part that has nothing in it any more goes too. */
function put(floor, name, value) {
  const [key, ...inner] = name.split("."), { [key]: old, ...rest } = floor;
  const next = inner.length === 0 || old === undefined && value === undefined ? value : put(old ?? {}, inner.join("."), value);
  return next === undefined || inner.length > 0 && Object.keys(next).length === 0 ? rest : { ...rest, [key]: next };
}
const percent = (share) => share === undefined ? "" : String(Math.round(share * 10_000) / 100);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rows = (text) => String(text ?? "").split("\n").map((one) => one.trim()).filter(Boolean);
const words = (text) => String(text ?? "").split(/[\s,]+/).filter(Boolean);

/**
 * The AIs of the draft first, then the others that this AMC knows. AMC asks some AIs under two names, so one row can stand
 * for two entries. Entries that a file treats differently have a row each.
 */
const aiRows = ({ draft, ais }) => {
  const listed = at(draft.floor, "models.allow") ?? [], one = (entry) => ({ on: true, entries: [entry], name: entry.provider });
  const known = ais.map(({ name, entries }) => ({ name, entries, there: listed.filter(({ provider }) => entries.some((entry) => entry.provider === provider)) }));
  return [...known.filter(({ there }) => there.length > 0).flatMap(({ name, entries, there }) => there.some((entry) => !same(entry.models, there[0].models)) ? there.map((entry) => ({ ...one(entry), name: `${name} (${entry.provider})` }))
    : [{ on: true, entries: there, name: there.length < entries.length ? `${name} (${there.map(({ provider }) => provider).join(", ")})` : name }]),
  ...listed.filter((entry) => !known.some(({ there }) => there.includes(entry))).map(one),
  ...known.filter(({ there }) => there.length === 0).map(({ name, entries }) => ({ on: false, name, entries: entries.map((entry) => ({ ...entry, models: ["*"] })) }))];
};
/** The entries of the ticked rows, with their models, in the order of the file. */
function aisOf(state, said) {
  const listed = at(state.draft.floor, "models.allow") ?? [], place = (entry) => listed.includes(entry) ? listed.indexOf(entry) : listed.length;
  return aiRows(state).flatMap(({ entries }, index) => said.has(`ai:${index}`) ? entries.map((entry) => [place(entry), { ...entry, models: words(said.get(`models:${index}`)) }]) : [])
    .sort(([a], [b]) => a - b).map(([, entry]) => entry);
}
const serverRows = ({ draft, servers }) => {
  const listed = at(draft.floor, "extensions.onlyMcpServers") ?? [], name = (entry) => entry.url ?? [entry.command, ...entry.args ?? []].join(" ");
  return [...listed.map((entry) => ({ entry, on: true, name: name(entry) })), ...servers.filter(({ entry }) => !listed.some((one) => same(one, entry))).map((one) => ({ entry: one.entry, on: false, name: `${one.name}: ${name(one.entry)}` }))];
};
const hookRows = ({ draft, blank = 1 }) => [...Object.entries(draft.floor.requiredHooks ?? {}).flatMap(([event, hooks]) => hooks.map((hook) => ({ event, ...hook }))), ...Array.from({ length: blank }, () => ({ event: "PreToolUse" }))];
const settingRows = ({ draft, settings }) => [["fixed", "person.settings"], ["start", "person.startSettings"]].flatMap(([how, name]) =>
  Object.entries(at(draft.floor, name) ?? {}).map(([id, value]) => ({ how, id, value, one: settings.find((row) => row.id === id) })));

/** The draft that the fields say, on top of the draft that they were drawn from. */
export function collect(form, state) {
  const said = new FormData(form), has = (name) => said.has(name), text = (name) => String(said.get(name) ?? "").trim();
  let { floor } = state.draft;
  const set = (name, value) => { floor = put(floor, name, value); };
  for (const [name, value] of TICKS) if (has(name) || same(at(floor, name), value)) set(name, has(name) ? value : undefined);
  for (const [name, field] of [["execute.denyClasses", "deny"], ["approvals.requiredClasses", "ask"]]) { const kinds = said.getAll(field); set(name, kinds.length ? kinds : undefined); }
  const deny = words(said.get("tools.deny"));
  set("tools.deny", deny.length ? deny : undefined);
  for (const name of ["tools.allowOnly", "tools.shellEgressHosts"]) set(name, has(name) ? words(said.get(`${name}:list`)) : undefined);
  if (has("models.allow")) {
    const paths = words(said.get("models.nonModelPaths")), web = text("models.proxyTraffic"), old = at(floor, "models.proxyTraffic");
    set("models.allow", aisOf(state, said));
    set("models.nonModelPaths", paths.length ? paths : undefined);
    set("models.proxyTraffic", web === (old ?? WEB[0][0]) ? old : web);
  } else set("models", undefined); // its other rules count only beside the list
  const numbers = (field, names) => { const own = names.filter((one) => text(`${field}:${one}`)); return own.length ? Object.fromEntries(own.map((one) => [one, Number(text(`${field}:${one}`))])) : undefined; };
  set("approvalQuorum.minApprovals", numbers("yeses", state.kinds.map(({ id }) => id)));
  set("approvalQuorum.maxTtlMinutes", text("waits") ? Number(text("waits")) : undefined);
  set("retention.minimumDays", numbers("days", KEPT.map(([id]) => id)));
  for (const [name, field] of [["approvalQuorum.requireDistinctUsersFor", "distinct"], ["esign.requireSelectors", "sign"]]) { const chosen = said.getAll(field); set(name, chosen.length ? chosen : undefined); }
  const whole = at(floor, "actionPolicy.requireRunIntegrityAtLeast"), share = text("whole");
  if (share !== percent(whole)) set("actionPolicy.requireRunIntegrityAtLeast", share ? Number(share) / 100 : undefined);
  set("extensions.onlyMcpServers", has("extensions.onlyMcpServers") ? [...serverRows(state).flatMap(({ entry }, index) => has(`server:${index}`) ? [entry] : []),
    ...rows(said.get("servers")).map((line) => { const [command, ...args] = line.split(/\s+/); return /^https?:\/\//i.test(line) ? { url: line } : { command, ...(args.length ? { args } : {}) }; })] : undefined);
  for (const name of ["thinking.highest", "firewall.mode", "message.text", "message.contact", "actionPolicy.requireTrustTierAtLeast"]) set(name, text(name) || undefined);
  const forAis = String(said.get("person.textForEveryAi") ?? "").replaceAll("\r\n", "\n");
  set("person.textForEveryAi", forAis.trim() ? forAis : undefined);
  const hooks = hookRows(state).flatMap((_, index) => text(`program:${index}`) ? [{ event: text(`event:${index}`), command: text(`program:${index}`), ...(text(`matcher:${index}`) && { matcher: text(`matcher:${index}`) }), ...(text(`seconds:${index}`) && { timeout: Number(text(`seconds:${index}`)) }) }] : []);
  set("requiredHooks", hooks.length ? Object.fromEntries(EVENTS.flatMap(([event]) => { const own = hooks.filter((hook) => hook.event === event).map(({ event: _, ...hook }) => hook); return own.length ? [[event, own]] : []; })) : undefined);
  const chosen = settingRows(state).map((row, index) => ({ ...row, how: text(`how:${index}`), value: row.one ? valueOf(row.one.control, said, index) : row.value }));
  for (const [how, name] of [["fixed", "person.settings"], ["start", "person.startSettings"]]) { const own = chosen.filter((row) => row.how === how); set(name, own.length ? Object.fromEntries(own.map(({ id, value }) => [id, value])) : undefined); }
  const day = text("ends"), { expiresAt: old, ...draft } = state.draft;
  return { ...draft, policyId: text("policyId"), sequence: Number(text("sequence")) || 1, ...(day && { expiresAt: old?.startsWith(day) ? old : `${day}T23:59:59Z` }), floor };
}

const NOTHING = { text: "", list: [], map: {} };
function valueOf(control, said, index) {
  const typed = said.get(`value:${index}`);
  if (control.kind === "switch") return typed === "true";
  if (control.kind === "choice") return typed;
  if (control.kind === "list" && control.values) return said.getAll(`value:${index}`);
  return typedValue({ control }, String(typed ?? "").replaceAll("\r\n", "\n")) ?? NOTHING[control.kind] ?? null;
}
/** What a setting begins with when somebody adds it. A number that AMC leaves open needs one here. */
export const firstValue = ({ control }) => control.default ?? control.min;

const tick = (name, on, title, more, value = "yes") => html`<label class="o-tick"><input type="checkbox" name="${name}" value="${value}"${on && html` checked`}><span><strong>${title}</strong>${more && html`<small>${more}</small>`}</span></label>`;
const ticks = (list, floor) => html`<div class="o-ticks">${list.map(([name, value, title, more]) => tick(name, same(at(floor, name), value), title, more))}</div>`;
const field = (label, control, hint) => html`<label class="field-in"><span>${label}</span>${control}${hint && html`<small>${hint}</small>`}</label>`;
const input = (name, value, more = "") => html`<input type="text" name="${name}" value="${value ?? ""}" spellcheck="false" autocapitalize="off" autocomplete="off"${more}>`;
const area = (name, value, example = "", count = 3) => html`<textarea name="${name}" rows="${count}" spellcheck="false" autocapitalize="off" placeholder="${example}">${value ?? ""}</textarea>`;
const picks = (name, options, chosen) => html`<select name="${name}">${options.map(([value, title]) => html`<option value="${value}"${value === chosen && html` selected`}>${title}</option>`)}</select>`;
const asNow = (title) => ["", title];
/** A list that counts only while its tick stands. An empty list under the tick allows nothing. */
const only = (name, on, title, more, inside) => html`<div class="o-only">${tick(name, on, title, more)}<div class="o-under">${inside}</div></div>`;

function settingField({ one, value }, index) {
  const { control } = one, name = `value:${index}`;
  if (control.kind === "switch") return picks(name, [["true", "On"], ["false", "Off"]], String(value));
  if (control.kind === "choice") return picks(name, Object.entries(control.values), value);
  if (control.kind === "number") return html`<input type="number" name="${name}" min="${control.min}" max="${control.max}" step="${control.step ?? 1}" value="${value ?? ""}">`;
  if (control.kind === "list" && control.values) return html`<div class="o-ticks">${Object.entries(control.values).map(([key, title]) => tick(name, value.includes(key), title, "", key))}</div>`;
  return control.kind === "text" && !control.lines ? input(name, value) : area(name, typedWords(value), control.line?.example ?? control.example);
}
function settingsPart(state) {
  const chosen = settingRows(state), groups = [...new Set(state.settings.map((one) => one.group))];
  return html`<p class="soft">A fixed setting is the same for everybody, and nobody can change it. A start value only stands there first.</p>
    ${chosen.length > 0 && html`<ul class="o-set">${chosen.map((row, index) => html`<li><div><strong>${row.one?.title ?? row.id}</strong>${!row.one && html`<small>This AMC does not know this setting. It stays in the draft as it is.</small>`}</div>
      ${row.one && (row.one.control.kind === "list" && row.one.control.values ? html`<fieldset><legend class="sr">${row.one.title}</legend>${settingField(row, index)}</fieldset>` : html`<label><span class="sr">${row.one.title}</span>${settingField(row, index)}</label>`)}
      <label><span class="sr">What counts for ${row.one?.title ?? row.id}</span>${picks(`how:${index}`, [["fixed", "Nobody can change it"], ["start", "Only to begin with"], ["", "Take it out of the draft"]], row.how)}</label></li>`)}</ul>`}
    <div class="o-add"><label class="field-in"><span>One more setting</span><select name="add">${groups.map((title) => html`<optgroup label="${title}">${state.settings.filter((one) => one.group === title && !chosen.some(({ id }) => id === one.id)).map((one) => html`<option value="${one.id}">${one.title}</option>`)}</optgroup>`)}</select></label>${btn("Add this setting", { act: "o-add" })}</div>`;
}

const number = (name, value, min, max, step = 1) => html`<input type="number" name="${name}" min="${min}" max="${max}" step="${step}" value="${value ?? ""}">`;
const upper = (text) => text[0].toUpperCase() + text.slice(1);
const kindsPart = ({ draft: { floor }, kinds }) => {
  const box = (name, field, id, title) => html`<label class="o-box"><input type="checkbox" name="${field}" value="${id}"${(at(floor, name) ?? []).includes(id) && html` checked`}><span class="sr">${title}</span></label>`;
  return html`${table(["What an AI wants to do", "A person says yes first", "AMC refuses it", "How many yeses", "Each from another person"], kinds.map(({ id, words: what }) => [upper(what),
    box("approvals.requiredClasses", "ask", id, `Ask a person before ${what}`), box("execute.denyClasses", "deny", id, `Refuse ${what}`),
    html`<label class="o-count"><span class="sr">How many yeses for ${what}</span>${number(`yeses:${id}`, at(floor, "approvalQuorum.minApprovals")?.[id], 1, 10)}</label>`,
    box("approvalQuorum.requireDistinctUsersFor", "distinct", id, `Each yes for ${what} from another person`)]), "What an AI wants to do")}
  <p class="soft">The number and the last tick count where a yes is needed. Empty: as each workspace says. Without the last tick, one person can say yes more than once. With it, whoever started the agent does not count.</p>
  ${field("A question waits at most so many minutes", number("waits", at(floor, "approvalQuorum.maxTtlMinutes"), 1, 525_600), `Empty: as each workspace says. ${HONEST}`)}`;
};
const signsPart = ({ draft: { floor }, signs }) => html`<p class="soft">Whoever says yes types the password again, and AMC keeps the signature with the record.</p>
  <div class="o-ticks">${signs.map(({ id, words: what }) => tick("sign", (at(floor, "esign.requireSelectors") ?? []).includes(id), upper(what), "", id))}</div>`;
const agentPart = ({ draft: { floor } }) => html`${field("How much of its record has to be whole, in percent", number("whole", percent(at(floor, "actionPolicy.requireRunIntegrityAtLeast")), 0, 100, "any"))}
  ${field("What its score has to rest on", picks("actionPolicy.requireTrustTierAtLeast", [asNow("As each workspace says"), ...TRUST], at(floor, "actionPolicy.requireTrustTierAtLeast")))}
  <p class="soft">Until an agent has this, it does not act on its own. ${HONEST}</p>`;
const keptPart = ({ draft: { floor } }) => html`<p class="soft">At least so many days. AMC deletes nothing earlier. Empty: as each workspace says. ${HONEST}</p>
  <div class="o-days">${KEPT.map(([id, title]) => field(title, number(`days:${id}`, at(floor, "retention.minimumDays")?.[id], 1, 36_500)))}</div>`;
const toolsPart = ({ draft: { floor }, tools }) => html`${field("Tools that no AI may use", area("tools.deny", at(floor, "tools.deny")?.join("\n"), "web_fetch"), "One name on each line.")}
  ${only("tools.allowOnly", at(floor, "tools.allowOnly") !== undefined, "Only these tools", "AMC refuses every other tool, also a new one.", field("Names, one on each line", area("tools.allowOnly:list", at(floor, "tools.allowOnly")?.join("\n"), "fs.read\nfs.edit"), "With no name here, an AI may use no tool."))}
  ${only("tools.shellEgressHosts", at(floor, "tools.shellEgressHosts") !== undefined, "Commands reach only these sites", "A folder can allow fewer of them, never another one.", field("Sites, one on each line", area("tools.shellEgressHosts:list", at(floor, "tools.shellEgressHosts")?.join("\n"), "registry.npmjs.org")))}
  <details class="o-names"><summary>Names of the tools</summary><dl>${tools.map(({ name, words: what }) => html`<div><dt><code>${name}</code></dt>${what && html`<dd>${what}</dd>`}</div>`)}</dl></details>`;
const aisPart = (state) => html`${only("models.allow", at(state.draft.floor, "models.allow") !== undefined, "Only these AIs", "AMC sends no question to another one.", html`<ul class="o-ais">${aiRows(state).map(({ entries, on, name }, index) =>
    html`<li>${tick(`ai:${index}`, on, name, [...new Set(entries.flatMap(({ origins }) => origins))].join(" "))}<label><span class="sr">Models of ${name}</span>${input(`models:${index}`, entries[0].models.join(" "))}</label></li>`)}</ul>
    <p class="soft">Beside each AI stand its models. A * stands for any letters, so * alone means all of them.</p>
    ${field("What programs may do on the web through AMC", picks("models.proxyTraffic", WEB, at(state.draft.floor, "models.proxyTraffic")))}
    ${field("What programs may ask these AIs beside questions", area("models.nonModelPaths", at(state.draft.floor, "models.nonModelPaths")?.join("\n"), "/v1/models", 2), "The beginning of an address, one on each line. Claude Code and others ask /v1/models for the list of models.")}`)}
  ${field("The hardest that an AI may think", picks("thinking.highest", [asNow("As each workspace says"), ...state.levels.map(({ id, words: title }) => [id, title])], at(state.draft.floor, "thinking.highest")))}`;
const serversPart = (state) => html`${ticks(SERVERS, state.draft.floor)}
  ${only("extensions.onlyMcpServers", at(state.draft.floor, "extensions.onlyMcpServers") !== undefined, "Only these tool servers", "By address, or by the whole command. The name in a folder does not matter.", html`
    <div class="o-ticks">${serverRows(state).map(({ entry, on, name }, index) => tick(`server:${index}`, on, name, entry.env ? `Gets ${entry.env.join(", ")}` : ""))}</div>
    ${field("More of them, one on each line", area("servers", "", "https://tools.example.org/mcp\n/usr/local/bin/tool-server --read-only"), "An address, or a program and its words. A word with a blank in it needs the file. Everybody on a computer can read its rules, so write no key here.")}${state.left.length > 0 && html`<p class="soft">Not offered, because there may be a key in the address or command: ${state.left.join(", ")}.</p>`}`)}`;
const hooksPart = (state) => html`<p class="soft">Each program can refuse what an AI wants to do, and it can never allow more. It has to belong to root, in folders that only root can change, so that nobody swaps it.</p>
  <ul class="o-hooks">${hookRows(state).map((hook, index) => html`<li>${field("When", picks(`event:${index}`, EVENTS, hook.event))}${field("The program", input(`program:${index}`, hook.command, html` placeholder="/usr/local/bin/check-tool"`))}
    ${field("Only for these tools", input(`matcher:${index}`, hook.matcher, html` placeholder="Every tool"`))}${field("Seconds", html`<input type="number" name="seconds:${index}" min="1" max="60" value="${hook.timeout ?? ""}" placeholder="10">`)}</li>`)}</ul>
  <p class="soft">An empty line falls away.</p><div class="actions">${btn("Add another program", { act: "o-more" })}</div>`;
const wordsPart = ({ draft: { floor } }) => html`${field("One line for everybody at the page", input("message.text", at(floor, "message.text"), html` maxlength="500"`), "It stands on the page for signing in too, so everybody who reaches it can read it.")}
  ${field("Whom to ask", input("message.contact", at(floor, "message.contact"), html` maxlength="200"`))}
  ${field("One text for every AI", area("person.textForEveryAi", at(floor, "person.textForEveryAi"), "Write dates like 5 March 2027.", 8), "Every AI on the computer gets it with each chat. People can read it word for word and cannot change it. Write no key and no secret in it.")}`;

export function draftForm(state) {
  const { draft } = state, { floor } = draft, kept = Object.entries(NO_FIELD).filter(([name]) => at(floor, name) !== undefined).map(([, title]) => title);
  return html`<form id="o-form" class="o-form" data-act="o-look" novalidate>
    <div class="o-top">${field("Name of the rules", input("policyId", draft.policyId, html` maxlength="64" placeholder="north-clinic"`), "Small letters, digits, dots, _ and -.")}
      ${field("Number", html`<input type="number" name="sequence" min="1" value="${draft.sequence}">`, "One more than last time.")}
      ${field("Last day", html`<input type="date" name="ends" value="${draft.expiresAt?.slice(0, 10) ?? ""}">`, "Empty: no end. After it no AI works until new rules are there.")}</div>
    ${kept.length > 0 && html`<p class="o-kept">The file also has rules about ${new Intl.ListFormat("en").format(kept)}. They have no field here and stay as they are.</p>`}
    ${group("o-nobody", "What nobody can loosen", html`${ticks(NOBODY, floor)}${field("When the checks find something dangerous", picks("firewall.mode", [asNow("As each workspace says"), ...FIREWALL], at(floor, "firewall.mode")), "The least that AMC does. A workspace can be stricter.")}`)}
    ${group("o-kinds", "What needs a yes, and what AMC refuses", kindsPart(state))}
    ${group("o-signs", "What a person signs with the password", signsPart(state))}
    ${group("o-agent", "Before an agent acts on its own", agentPart(state))}
    ${group("o-tools", "Tools and sites", toolsPart(state))}
    ${group("o-ais", "Which AIs", aisPart(state))}
    ${group("o-servers", "Tool servers (MCP)", serversPart(state))}
    ${group("o-hooks", "Programs that have to run", hooksPart(state))}
    ${group("o-papers", "Checks before a paper goes out", ticks(PAPERS, floor))}
    ${group("o-kept", "How long records stay", keptPart(state))}
    ${group("o-settings", "Fixed settings and start values", settingsPart(state))}
    ${group("o-words", "Words of the organisation", wordsPart(state))}
    <div class="actions" data-lamp><button type="submit" class="btn go">Look at the draft</button></div></form>`;
}
