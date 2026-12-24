// The saved tool programs (also called MCP servers) of the owner at this computer: which are on in this folder, what each
// may do, and the steps with one of them. Words of a program come from outside, so they only ever stand here as words.
import { change, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { actions } from "../self/policy.js";
import { count } from "./facts.js";
import { command, info, lede } from "./parts.js";
import { canManage } from "./review.js";

const LIST = "./integrations?view=servers", ADD = "./connect?what=tool&kind=mcp";
const nameOf = ({ scope, id }) => `${scope}:${id}`;
const placeOf = (one) => `${LIST}&name=${encodeURIComponent(nameOf(one))}`;
const same = (one, name) => nameOf(one) === name;
const isOn = ({ use }) => use === "on" || use === "must";

/** The state in one sentence. What the last try said on this page goes first. */
const SAVED = { "not-here": "Not allowed here yet. Look at its tools first.", changed: "Changed since your yes. Look at its tools again.",
  "not-trusted": "This computer does not trust this folder yet, and the program belongs to the folder.", unreviewed: "Not allowed here yet. Look at its tools first." };
const USED = { on: "On. Each new chat in this folder starts it.", must: "On. A chat does not start without it.", off: "Off. Your yes to its tools stays.",
  unknown: "AMC cannot read which programs are on, so none starts by itself." };
const TRIED = { works: ({ tools, ms }) => `Works. ${count(tools, "tool")}, ${(ms / 1000).toFixed(1)} seconds.`, changed: () => SAVED.changed,
  "sign-in": () => "Wants a sign-in.", failed: ({ transport }) => transport === "stdio" ? "Did not start." : "Did not answer.", "not-allowed": () => SAVED["not-here"] };
const stateOf = (one, tried) => tried ? TRIED[tried.state]({ ...one, ...tried }) : SAVED[one.state] ?? USED[one.use];

/** On or off for new chats in this folder. */
function onOff(one, setting = "on") {
  const id = `server-${setting}-${one.scope}-${one.id}`, on = setting === "must" ? one.use === "must" : isOn(one), other = setting === "must" ? "on" : "off";
  return html`<button type="button" class="s-sw" role="switch" id="${id}" data-act="serverSwitch" data-val="${nameOf(one)} ${on ? other : setting}" aria-checked="${String(on)}"
    aria-label="${setting === "must" ? `Do not start a chat without ${one.id}` : `${one.id} in new chats`}"${(one.state !== "reviewed" || one.use === "unknown") && !on && html` disabled`}><i></i>${on ? "On" : "Off"}</button>`;
}

const away = html`<a class="l-back" href="${LIST}">${ico("back")} Tool programs</a>`;
const connections = html`<a class="l-back" href="./integrations">${ico("back")} Connections</a>`;

function list({ mcp, tried = {} }) {
  const rows = mcp.servers;
  return html`${connections}<div class="title-row l-top">${lede("Tool programs.", "", "Also called MCP servers. They give your AIs more tools, such as your notes or your calendar.")}
    ${btn("Add a tool program", { to: ADD, go: true, icon: "plus" })}</div>
    ${rows.length > 0 ? html`<ul class="s-rows l-servers">${rows.map((one) => html`<li class="s-row"><div><h2><a href="${placeOf(one)}">${one.id}</a></h2>
      <p>${stateOf(one, tried[nameOf(one)])}</p><p class="s-from"><span>${one.scope === "user" ? "Only for you" : "For this folder"}</span></p></div>${onOff(one)}</li>`)}</ul>`
      : html`<p>None yet. A tool program runs on this computer or belongs to a service, such as your calendar.</p>`}
    ${mcp.problems.map(({ id }) => html`<p role="status">AMC could not read the settings of ${id ?? "one tool program"}. It does not start.</p>`)}
    ${cmd("amc mcp list", "Tool programs")}`;
}

const kinds = (one) => one.tools.map((tool, i) => [tool, actions[one.kinds[i]] ?? "Not known"]);
function one(s, server) {
  const { tried = {}, trying } = s, name = nameOf(server), last = tried[name], allowed = server.state === "reviewed", twice = s.mcp.servers.filter(({ id }) => id === server.id).length > 1;
  return html`${away}${lede(`${server.id}.`, "", stateOf(server, last))}
    ${last?.why && html`<p class="l-result" data-result>${last.why}</p>`}
    ${trying === name && html`<p role="status">AMC starts it once and asks for its tools.</p>`}
    <div class="actions">${allowed && btn("Try it", { act: "serverTry", val: name, go: true, off: Boolean(trying) })}
      ${btn("Look at its tools", { act: "serverLook", go: !allowed })}${btn("Remove it", { act: "serverRemove", val: name })}</div>
    ${s.look && html`<section class="block" data-result><h2>Look at its tools</h2><p>The terminal shows each tool with a warning, and asks for your yes. Type this in this folder.</p>
      ${command(`amc mcp review ${twice ? name : server.id}`)}</section>`}
    <ul class="s-rows l-servers"><li class="s-row"><div><h2>In new chats</h2><p>Each new chat in this folder starts it. One chat can still leave it out.</p></div>${onOff(server)}</li>
      ${allowed && html`<li class="s-row pro"><div><h2>Needed</h2><p>A chat does not start when this program does not start.</p></div>${onOff(server, "must")}</li>`}</ul>
    <section class="block"><h2>What it may do</h2>${server.tools.length > 0 ? info(kinds(server)) : html`<p>No tool is allowed yet.</p>`}</section>
    <section class="block"><h2>What AMC keeps about it</h2>${info([["Saved", server.scope === "user" ? "Only for you, in every folder" : "For this folder"],
      [server.transport === "stdio" ? "Starts with" : "Address", server.runs], server.keys.length > 0 && ["Saved keys it gets", server.keys.join(", ")]])}
      <div class="pro">${info([["File", server.path], ["Fingerprint", server.sha256]])}</div></section>`;
}

export function servers(s) {
  if (!canManage(s) || !s.mcp) return html`${connections}${lede("Tool programs.", "", s.mcp === null ? "AMC could not read your tool programs."
    : "Open AMC on the computer where it runs, as its owner. Tool programs start there.")}${s.mcp === null && btn("Try again", { act: "amc-again", go: true })}`;
  if (!s.open) return html`${s.gone && html`<p class="l-result" data-result>${s.gone}</p>`}${list(s)}`;
  const server = s.mcp.servers.find((candidate) => same(candidate, s.open));
  return server ? one(s, server) : html`${away}${lede("AMC has no such tool program.", "", "It may be removed or have another name now.")}${btn("See all tool programs", { to: LIST, go: true })}`;
}

export function removeBox(server) {
  return html`<h2 tabindex="-1">Remove ${server.id}?</h2>
    <p>This takes away its settings, its tools in this folder and your sign-in to it. Chats that use it take no more questions.${
      server.scope === "user" && " It is gone in your other folders too."}</p>
    ${server.keys.length > 0 && html`<p>Its saved keys stay, because something else may use them: ${server.keys.join(", ")}.</p>`}
    <form data-act="serverGone" data-val="${nameOf(server)}"><label class="field-in" for="server-word">Your password</label>
      <input id="server-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn">Remove it</button>${btn("Keep it", { act: "amc-shut" })}</div></form>`;
}

/* ---- the steps ---- */

const find = (api, name) => api.state.mcp.servers.find((one) => same(one, name));
const step = (api, one, what, body = {}) => change(api, `mcp/servers/${encodeURIComponent(nameOf(one))}/${what}`, { sha256: one.sha256, ...body });
const keep = (mcp, name, more) => ({ ...mcp, servers: mcp.servers.map((one) => same(one, name) ? { ...one, ...more } : one) });

export const serverActs = {
  serverLook: (_, __, api) => api.draw({ look: true }),
  serverRemove: (name, _, api) => api.show(removeBox(find(api, name)), { label: "Remove a tool program", look: "ask" }),
  ...writes({
    serverSwitch: async (value, _, api) => {
      const [name, to] = value.split(" "), one = find(api, name), { use } = await step(api, one, "switch", { to });
      api.draw({ mcp: keep(api.state.mcp, name, { use }) });
      api.say(`${one.id}. ${USED[use]}`);
    },
    serverTry: async (name, _, api) => {
      const { [name]: _before, ...others } = api.state.tried ?? {};
      api.draw({ trying: name, tried: others });
      try {
        const answer = await step(api, find(api, name), "try");
        api.draw({ trying: "", tried: { ...others, [name]: answer } });
        api.say(stateOf(find(api, name), answer));
      } finally { if (api.state.trying) api.draw({ trying: "" }); }
    },
    serverGone: async (name, form, api) => {
      const field = form.elements.password, password = field.value, one = find(api, name);
      field.value = "";
      const { keys } = await step(api, one, "remove", { password });
      api.shut();
      history.replaceState(null, "", LIST);
      const { mcp } = api.state;
      api.draw({ open: null, mcp: { ...mcp, servers: mcp.servers.filter((other) => other !== one) },
        gone: `${one.id} is removed.${keys.length > 0 ? ` Its saved keys are still there: ${keys.join(", ")}.` : ""}` });
    }
  })
};
