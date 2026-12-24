// A key that only this agent uses, so that the AI company bills it apart. An owner at this computer sees it, in Pro.
import { keys, signKept } from "../chat/server.js";
import { owner } from "../home/facts.js";
import { html } from "../look/html.js";
import { address, btn } from "../look/kit.js";

const SETTING = "ai.agent-keys", FORM = 'form[data-act="agentKey"]';
const read = async (agent) => ({ agentKeys: (await keys("status", { agent })).companies });

/** Once for each visit. From another computer AMC answers with a no, and the page leaves the part out. */
export async function readKeys(api) {
  const { id, agentKeys, invalid, host } = api.state;
  if (agentKeys !== undefined || invalid || host || !owner(api.me)) return;
  api.set({ agentKeys: null });
  const found = await read(id).catch(() => null);
  if (found && api.me) api.draw(found);
}

/** What AMC writes when the person gives no name: SHOP_ANTHROPIC_KEY. */
const nameFor = (agent, company) => `${agent.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_${company.toUpperCase()}_KEY`.slice(-57)
  .replace(/^[^A-Z]+/, "").replace(/^(?=(?:AMC|CHATGPT|CODEX|AWS)_)/, "MY_"); // AMC takes no key name that begins so
const says = ({ name, saved, problem }) => problem ?? (saved === true ? `Saved as ${name}.` : saved === null ? `AMC cannot look whether ${name} is saved.` : `${name} is not saved any more. Paste the key again. Until then this agent cannot ask.`);

export function ownKeys(s, a) {
  if (!s.agentKeys) return "";
  const mine = s.agentKeys.filter(({ agentKey }) => agentKey);
  return html`<section class="pro block" id="agentKeys"><h2>A key of its own</h2>
    <p>An AI company counts the cost for each key. When only ${a.name} uses a key, you see at the company what it costs. ${mine.length ? "" : "Now it uses the same key as every agent."}</p>
    ${mine.length > 0 && html`<ul>${mine.map(({ id, name, host, usagePage, agentKey }) => html`<li><strong>${placed({ name, host })}</strong> · ${says(agentKey)}
      ${!host && html`<a class="link" href="${address(usagePage)}" target="_blank" rel="noopener noreferrer">See its cost at ${name}</a>`}
      ${btn("Use the usual key again", { act: "usualKey", val: id, quiet: true })}</li>`)}</ul>`}
    <form data-act="agentKey"><label for="agent-company">AI company</label><select class="l-input" id="agent-company" name="company">${
      s.agentKeys.map((one) => html`<option value="${one.id}">${placed(one)}</option>`)}</select>
      <label for="agent-key">Its key, made for this agent at the company</label><input type="password" class="l-input" id="agent-key" name="key" maxlength="16384" autocomplete="off" spellcheck="false" placeholder="Paste it here">
      <label for="agent-key-name">Name of the key, in capital letters</label><input class="l-input" id="agent-key-name" name="keyName" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${nameFor(s.id, "anthropic")}">
      <p class="tiny">Leave the name empty and AMC makes one. If a key is saved already, write its name and paste nothing.</p>
      <div class="actions"><button class="btn">Use this key</button></div></form></section>`;
}

function typed(agent) {
  const at = (name) => document.querySelector(FORM)?.elements.namedItem(name).value.trim() ?? "";
  const company = at("company");
  return { company, key: at("key"), keyName: at("keyName") || nameFor(agent, company) };
}
const placed = ({ name, host }) => (host ? `${name} at ${host}` : name);
const nameOf = (api, id) => placed(api.state.agentKeys.find((one) => one.id === id));
const change = (agent, company, line) => signKept(SETTING, ({ [`${agent}/${company}`]: _, ...others }) => (line === null ? others : { ...others, [`${agent}/${company}`]: line }));

function askKey(_, __, api) {
  const { company, key, keyName } = typed(api.state.id), name = nameOf(api, company);
  if (!key && !document.querySelector(FORM).elements.namedItem("keyName").value.trim()) return api.toast("Paste the key, or write the name of a saved one.");
  api.ask(`Ask ${name} with this key?`, `AMC tests the key at ${name} first. This agent then never uses the usual key. ${key ? `AMC saves the key as ${keyName}. One that is saved under this name already is replaced.` : `The key ${keyName} is saved already.`}`,
    html`${btn("Use this key", { act: "agentKeyYes" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}
async function agentKeyYes(_, __, api) {
  const { id } = api.state, { company, key, keyName } = typed(id), name = nameOf(api, company);
  api.shut();
  // The key is tested and saved first. No agent uses it before the owner's line is signed.
  const { reason, line } = await keys("agent-key", { provider: company, keyName, ...(key && { key, confirmed: true }) });
  await change(id, company, line);
  const field = document.querySelector(FORM)?.elements.namedItem("key");
  if (field) field.value = "";
  const now = await read(id);
  if (api.me) api.draw({ ...now, message: `${reason} This agent asks ${name} with it from now on.` });
}
function usualKey(company, _, api) {
  const name = nameOf(api, company);
  api.ask(`Use the usual key for ${name} again?`, "The cost of this agent then stands under the usual key. Its own key stays saved until you take it out in the terminal.",
    html`${btn("Use the usual key", { act: "usualKeyYes", val: company })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}
async function usualKeyYes(company, _, api) {
  const { id } = api.state, name = nameOf(api, company);
  api.shut();
  await change(id, company, null);
  const now = await read(id);
  if (api.me) api.draw({ ...now, message: `This agent asks ${name} with the usual key again.` });
}

export const keyActs = { agentKey: askKey, agentKeyYes, usualKey, usualKeyYes };
