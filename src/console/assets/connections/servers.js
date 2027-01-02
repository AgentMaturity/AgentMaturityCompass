// The saved tool programs (also called MCP servers) of the owner at this computer: which are on in this folder, what each
// may do, and the steps with one of them. Words of a program come from outside, so they only ever stand here as words.
import { change, get, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { plainCode } from "../plainError.js";
import { count } from "./facts.js";
import { info, lede } from "./parts.js";
import { canManage } from "./review.js";
import { field, lookAgain } from "./serverAdd.js";
import { waitingOf } from "./serverMany.js";

const LIST = "./integrations?view=servers", ADD = "./integrations?view=add-server";
const nameOf = ({ scope, id }) => `${scope}:${id}`;
const placeOf = (one) => `${LIST}&name=${encodeURIComponent(nameOf(one))}`;
const same = (one, name) => nameOf(one) === name;
const isOn = ({ use }) => use === "on" || use === "must";

/** The state in one sentence. What the last try said on this page goes first. */
const SAVED = { "not-here": "Not allowed here yet. Look at its tools first.", changed: "Changed since your yes. Look at its tools again.",
  "not-trusted": "This computer does not trust this folder yet, and the program belongs to the folder.", unreviewed: "Not allowed here yet. Look at its tools first." };
const USED = { on: "On. Each new chat in this folder starts it.", must: "On. A chat does not start without it.", off: "Off. Your yes to its tools stays.", nowhere: "Off in all your folders. Your yes to its tools stays.",
  unknown: "AMC cannot read which programs are on, so none starts by itself." };
const TRIED = { works: ({ tools, ms }) => `Works. ${count(tools, "tool")}, ${(ms / 1000).toFixed(1)} seconds.`, changed: () => SAVED.changed,
  "sign-in": () => "Wants a sign-in.", failed: ({ transport }) => transport === "stdio" ? "Did not start." : "Did not answer.", "not-allowed": () => SAVED["not-here"] };
const stateOf = (one, tried) => tried ? TRIED[tried.state]({ ...one, ...tried }) : SAVED[one.state] ?? (one.signedIn === false ? TRIED["sign-in"]() : USED[one.use]);

/** On or off for new chats in this folder. */
function onOff(one, setting = "on") {
  const id = `server-${setting}-${one.scope}-${one.id}`, on = setting === "must" ? one.use === "must" : setting === "all" ? !["nowhere", "unknown"].includes(one.use) : isOn(one);
  return html`<button type="button" class="s-sw" role="switch" id="${id}" data-act="serverSwitch" data-val="${nameOf(one)} ${setting}" aria-checked="${String(on)}"
    aria-label="${setting === "must" ? `Do not start a chat without ${one.id}` : setting === "all" ? `${one.id} in all my folders` : `${one.id} in new chats`}"${(setting === "all" ? one.use === "unknown" : (one.state !== "reviewed" || ["unknown", "nowhere"].includes(one.use)) && !on) && html` disabled`}><i></i>${on ? "On" : "Off"}</button>`;
}

const away = html`<a class="l-back" href="${LIST}">${ico("back")} Tool programs</a>`;
const connections = html`<a class="l-back" href="./integrations">${ico("back")} Connections</a>`;

/** What the file .mcp.json of this folder names and AMC does not have yet. */
const inFolder = (names) => names !== 0 && html`<div class="l-result"><p>${names === null ? "This folder has a file .mcp.json for tool programs. AMC has not read it yet."
  : `The file .mcp.json of this folder names ${names === 1 ? "a tool program" : `${names} tool programs`} that AMC does not have yet.`}</p>
  <div class="actions">${btn(names === null ? "See why" : names === 1 ? "Look at it" : "Look at them", { to: "./bring" })}</div></div>`;

/** The saved ones that an AI cannot use before a look: all of them together, or the only one. */
const toLookAt = (waits, all) => waits.length > 0 && html`<div class="l-result"><p>${waits.length === 1 ? `${waits[0].id} waits for your look before an AI can use it.` : `${all} tool programs wait for your look before an AI can use them.`}</p>
  <div class="actions">${waits.length === 1 ? btn("Look at its tools", { act: "serverLook", val: nameOf(waits[0]) }) : btn(waits.length < all ? `Look at the first ${waits.length}` : waits.length === 2 ? "Look at both" : `Look at all ${waits.length}`, { act: "manyBegin" })}</div></div>`;

function list({ mcp, tried = {} }) {
  const rows = mcp.servers, waits = waitingOf(mcp);
  return html`${connections}<div class="title-row l-top">${lede("Tool programs.", "", "Also called MCP servers. They give your AIs more tools, such as your notes or your calendar.")}
    ${btn("Add a tool program", { to: ADD, go: true, icon: "plus" })}</div>
    ${toLookAt(waits, rows.filter(({ state }) => !["reviewed", "not-trusted"].includes(state)).length)}
    ${rows.length > 0 ? html`<ul class="s-rows l-servers">${rows.map((one) => html`<li class="s-row"><div><h2><a href="${placeOf(one)}">${one.id}</a></h2>
      <p>${stateOf(one, tried[nameOf(one)])}</p><p class="s-from"><span>${one.scope === "user" ? "Only for you" : "For this folder"}</span></p></div>${onOff(one)}</li>`)}</ul>`
      : html`<p>None yet. A tool program runs on this computer or belongs to a service, such as your calendar.</p>`}
    ${mcp.waiting && inFolder(mcp.waiting.folder)}
    ${mcp.problems.map(({ id }) => html`<p role="status">AMC could not read the settings of ${id ?? "one tool program"}. It does not start.</p>`)}
    ${cmd("amc mcp list", "Tool programs")}`;
}

const LOADING = { "by-itself": "By itself", always: "Always there", "when-needed": "When needed" };
/** The AI reads the words of all these tools with each question, so many of them cost room. */
const MANY = 40;
const seconds = (ms) => (ms / 1000).toLocaleString("en-US");
const about = (tokens) => Number(tokens.toPrecision(2)).toLocaleString("en-US");
const amount = (id, label, hint, ms, most) => field(id, label, hint, html`<input id="${id}" name="${id}" type="number" inputmode="decimal" step="any" min="1" max="${most}" required value="${ms / 1000}" aria-describedby="${id}-hint">`);
/** Pro: how long one call may take, and when an AI gets the tools. */
function timing(server) {
  const { timing: { callMs, allMs, loading }, tokens } = server, many = server.tools.length;
  return html`<section class="block pro"><h2>Time and loading</h2><form class="l-add" data-act="serverTiming" data-val="${nameOf(server)}">
    ${amount("call-seconds", "Seconds for one call", "So long may it stay silent. Between 1 and 300 seconds.", callMs, 300)}
    ${amount("all-seconds", "Seconds in all", "So long may one call take while it says that it still works. At most 3,600 seconds.", allMs, 3600)}
    ${field("tool-loading", "When an AI gets its tools", "By itself: from the start, when the programs of a chat have 20 tools or fewer together. Otherwise the AI searches for them.",
      html`<select id="tool-loading" name="tool-loading" aria-describedby="tool-loading-hint">${Object.entries(LOADING).map(([value, words]) => html`<option value="${value}"${value === loading && html` selected`}>${words}</option>`)}</select>`)}
    ${tokens && html`<p>${many === 1 ? "Its tool takes" : `Its ${many} tools take`} about ${about(tokens)} tokens in each question when ${many === 1 ? "it is" : "they are"} always there.</p>`}
    <button type="submit" class="btn">Look at the change</button></form></section>`;
}
function timingBox(server, next) {
  const { timing: now, tools } = server, row = (name, before, after) => before !== after && html`<p><b>${name}:</b> ${after} instead of ${before}.</p>`;
  return html`<h2 tabindex="-1">Change ${server.id}?</h2>
    ${[row("Seconds for one call", seconds(now.callMs), seconds(next.callMs)), row("Seconds in all", seconds(now.allMs), seconds(next.allMs)), row("When an AI gets its tools", LOADING[now.loading], LOADING[next.loading])]}
    ${next.loading === "always" && tools.length > MANY && html`<p>This server has ${tools.length} tools. The AI reads all of them with each question.</p>`}
    <p>Your yes to its tools stays. Chats that use it take no more questions, so start a new one.${server.scope === "user" && " Your other folders ask you for their yes again."}</p>
    <form data-act="serverTimingSign" data-val="${nameOf(server)}"><label class="field-in" for="timing-word">Your password</label>
      <input id="timing-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">Sign this change</button>${btn("Change nothing", { act: "amc-shut" })}</div></form>`;
}

const kinds = (one) => [...one.tools.map((tool, i) => [tool, plainCode(one.kinds[i])]), ...(one.pages ? [["The pages that it offers", plainCode("READ_ONLY")]] : [])];
function one(s, server) {
  const { tried = {}, trying } = s, name = nameOf(server), last = tried[name], did = s.uses?.[name], changed = server.state === "changed" || last?.state === "changed", allowed = server.state === "reviewed", wants = allowed && (last?.state === "sign-in" || server.signedIn === false);
  return html`${away}${lede(`${server.id}.`, "", stateOf(server, last))}
    ${last?.why && html`<p class="l-result" data-result>${last.why}</p>`}
    ${trying === name && html`<p role="status">AMC starts it once and asks for its tools.</p>`}
    <div class="actions">${wants && btn("Sign in", { act: "serverSignIn", val: name, go: true })}${allowed && btn("Try it", { act: "serverTry", val: name, go: !wants, off: Boolean(trying) })}
      ${btn(changed ? "Look at what changed" : "Look at its tools", { act: "serverLook", val: name, go: !allowed })}${btn("What it did", { act: "serverUses", val: name })}${server.signedIn && btn("Sign out", { act: "serverSignOut", val: name })}${btn("Remove it", { act: "serverRemove", val: name })}</div>
    <ul class="s-rows l-servers"><li class="s-row"><div><h2>In new chats</h2><p>${server.use === "nowhere" ? "It is off in all your folders, so no chat starts it." : "When this is on, each new chat in this folder starts it. One chat can still leave it out."}</p></div>${onOff(server)}</li>
      ${server.scope === "user" && html`<li class="s-row"><div><h2>In my folders</h2><p>${server.use === "nowhere" ? "Off everywhere. No chat, no run and no editor starts it. Switch it on, and each folder counts as it was before."
        : server.use === "unknown" ? html`AMC cannot read which programs are off in all your folders, so no chat, no run and no editor starts this one. In a terminal, <code>amc mcp list</code> says what to do.`
        : "Off means that no chat, no run and no editor starts it, in every folder, whatever a folder says."}${allowed && ' You can still start it once with "Try it".'}</p></div>${onOff(server, "all")}</li>`}
      ${allowed && html`<li class="s-row pro"><div><h2>Needed</h2><p>A chat does not start when this program does not start.</p></div>${onOff(server, "must")}</li>`}</ul>
    <section class="block"><h2>What it may do</h2>${kinds(server).length > 0 ? info(kinds(server)) : html`<p>No tool is allowed yet.</p>`}</section>
    ${allowed && timing(server)}
    ${did && html`<section class="block"><h2>What it did</h2><p>The last ${did.days} days in this folder, from AMC's signed record.</p>${did.tools.length > 0 && info(did.tools.map((tool) => [tool.name, tool.says]))}${did.notes.map((note) => html`<p>${note}</p>`)}</section>`}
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
    <p>This takes away its settings, its tools in this folder and your sign-in to it. If it is allowed here, the open chats of this folder cannot go on after this. A new chat starts with the tools that are left.${
      server.scope === "user" && " It is gone in your other folders too. Where it was on, a new chat says so until you type there: amc mcp off " + server.id}</p>
    ${server.keys.length > 0 && html`<p>Its saved keys stay, because something else may use them: ${server.keys.join(", ")}.</p>`}
    <form data-act="serverGone" data-val="${nameOf(server)}"><label class="field-in" for="server-word">Your password</label>
      <input id="server-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn">Remove it</button>${btn("Keep it", { act: "amc-shut" })}</div></form>`;
}

const signOutBox = (server, others) => html`<h2 tabindex="-1">Sign out of ${server.id}?</h2>
  <p>${others.join(", ")} ${others.length === 1 ? "uses" : "use"} the same sign-in, so it ends there too.</p>
  <div class="actions">${btn("Sign out", { act: "serverSignOut", val: `${nameOf(server)} sure` })}${btn("Stay signed in", { act: "amc-shut" })}</div>`;

/* ---- the steps ---- */

const find = (api, name) => api.state.mcp.servers.find((one) => same(one, name));
const step = (api, one, what, body = {}) => change(api, `mcp/servers/${encodeURIComponent(nameOf(one))}/${what}`, { sha256: one.sha256, ...body });
const keep = (mcp, name, more) => ({ ...mcp, servers: mcp.servers.map((one) => same(one, name) ? { ...one, ...more } : one) });

export const serverActs = {
  serverRemove: (name, _, api) => api.show(removeBox(find(api, name)), { label: "Remove a tool program", look: "ask" }),
  serverTiming: (name, form, api) => {
    const one = find(api, name), typed = (id) => form.elements.namedItem(id).value, next = { callMs: Math.round(typed("call-seconds") * 1000), allMs: Math.round(typed("all-seconds") * 1000), loading: typed("tool-loading") };
    if (next.allMs < next.callMs) return api.draw({ result: "Seconds in all cannot be fewer than the seconds for one call." });
    if (Object.keys(next).every((key) => next[key] === one.timing[key])) return api.draw({ result: "This is how it is already. Nothing has to change." });
    api.set({ timing: next });
    api.show(timingBox(one, next), { label: "Change a tool program", look: "ask" });
  },
  ...writes({
    serverTimingSign: async (name, form, api) => {
      const field = form.elements.password, password = field.value, one = find(api, name), { callMs, allMs, loading } = api.state.timing;
      field.value = "";
      await step(api, one, "timing", { password, callSeconds: callMs / 1000, allSeconds: allMs / 1000, loading });
      api.shut();
      api.draw({ mcp: await get("mcp/servers"), timing: null, result: `Signed. The next chat uses ${one.id} this way.` });
    },
    serverLook: (name, _, api) => lookAgain(api, find(api, name), name),
    // One that was allowed without a sign-in gets that with a new look, because the yes covers its settings too.
    serverSignIn: (name, _, api) => { const one = find(api, name); return lookAgain(api, one, name, one.signedIn !== undefined); },
    serverSignOut: async (value, _, api) => {
      const [name, sure] = value.split(" "), one = find(api, name), { state, others, recorded } = await step(api, one, "sign-out", sure ? { sure: true } : {});
      if (state === "asks") return api.show(signOutBox(one, others), { label: "Sign out", look: "ask" });
      if (sure) api.shut();
      const { [name]: _before, ...tried } = api.state.tried ?? {}, gone = [one.id, ...others];
      api.draw({ tried, mcp: { ...api.state.mcp, servers: api.state.mcp.servers.map((other) => gone.includes(other.id) && other.signedIn ? { ...other, signedIn: false } : other) },
        result: `You are signed out of ${one.id} on this computer. The service may still list AMC in your account there. You can remove it on its page.${recorded === false ? " AMC could not write that into its record, because the vault is locked." : ""}` });
    },
    serverUses: async (name, _, api) => {
      const did = await get(`mcp/servers/${encodeURIComponent(name)}/uses`);
      api.draw({ uses: { ...api.state.uses, [name]: did } });
      api.say(["What it did.", ...did.tools.map((tool) => `${tool.name}: ${tool.says}`), ...did.notes].join(" "));
    },
    serverSwitch: async (value, _, api) => {
      const [name, setting] = value.split(" "), one = find(api, name), to = setting === "all" ? one.use === "nowhere" ? "back" : "off-everywhere" : setting === "must" ? one.use === "must" ? "on" : "must" : isOn(one) ? "off" : "on", { use } = await step(api, one, "switch", { to });
      api.draw({ mcp: keep(api.state.mcp, name, { use }), result: "" });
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
