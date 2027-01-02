// The tool programs of a person (also called MCP servers) in a chat. A new chat takes the ones that are switched on, and the
// box "How the AI works here" (tune.js) switches one on or off for this chat alone. AMC gets names only: it looks each program
// up itself, and it refuses one that nobody allowed. A chat keeps the programs that it began with.
import { apiGet } from "../api.js";
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { row } from "../preferences/rows.js";
import { account, localStudio, owner } from "../self/facts.js";
import { actions } from "../self/policy.js";
import { nameOf, offerOf } from "./ais.js";
import { takeRules } from "./flow.js";
import { isPrivate } from "./private.js";
import { options } from "./server.js";
import { nameOfServer } from "./serverNames.js";
import { planned } from "./toolPick.js";

const inWords = (names) => new Intl.ListFormat("en-GB").format(names);
const PLACE = "./integrations?view=servers";
/** Why a saved program cannot come along. The first word of a sentence is its name. */
const NOT_YET = { "not-here": "Nobody allowed it in this folder yet.", changed: "It changed since you allowed it.",
  "not-trusted": "This computer does not trust this folder yet, and the program belongs to the folder.", unreviewed: "Nobody has looked at its tools yet." };
/** One of the person's own while AMC cannot read which of them are off in all folders. */
const UNREAD = "AMC cannot read which programs are off in all your folders, so this one stays out.";

/** What the person could use here after one more step: how many saved programs wait for a look, and how many the file .mcp.json of
 *  this folder names that AMC does not have yet (null: AMC has not read that file). As the last reading said, for a new chat. */
export let waitingPrograms = { look: 0, folder: 0 };

/** The saved programs. null: AMC could not read them. undefined: they are not for this person, or not for this computer. */
export async function readServers(me) {
  if (!owner(me) || me.isAdmin || !localStudio(location)) return undefined;
  try {
    const { servers, waiting = { look: 0, folder: 0 } } = (await apiGet("/api/v1/mcp/servers")).data;
    waitingPrograms = waiting;
    const all = servers.filter(({ use }) => use !== "nowhere").map(({ id, scope, state, use, tools, kinds = [], sha256, pages }) => ({ id: `${scope}:${id}`, scope, state, tools, kinds, sha256, pages,
      on: state === "reviewed" && ["on", "must"].includes(use), unread: scope === "user" && use === "unknown" }));
    // Two of one name cannot run in one chat. The one that belongs to the folder goes first.
    return all.map((one) => one.scope === "user" && all.some((other) => other.id === `project:${nameOfServer(one.id)}` && other.on) ? { ...one, on: false } : one);
  } catch {
    return null;
  }
}

const chosen = ({ served, servers }) => (served ?? []).filter(({ id, on }) => (servers ? servers.includes(id) : on));

/** Why the chosen programs stay out of a chat, or "". */
const hindered = ({ can, ai, web, settings, tune, setup }) => (setup?.tools === "none" ? "This set-up works without a folder, so tool programs stay out."
  : setup?.toolNames ? "This set-up has its own list of tools, so tool programs stay out."
  : planned(can) ? "The Setup of this agent has its own list of tools, so tool programs stay out."
  : isPrivate({ tune }) ? "Tool programs stay out of a private chat, because AMC keeps the record of their work."
  : web ? "Tool programs stay out of a chat that searches the web."
  : settings?.detached ? "Tool programs stay out of work that goes on after you leave."
  : settings?.folderCopy ? "Tool programs stay out of a chat that works in a copy of the folder."
    : ai && offerOf(can, ai)?.tools === false ? `${nameOf(ai)} cannot use tool programs, so they stay out.`
      : !can.scope?.ready ? "This workspace has no working rules yet, so tool programs stay out." : "");

/** The programs of a chat, for every part of the page: { names, out, why }. `out`: the ones that did not start. */
export function programsOf(state, task) {
  if (task) return { names: task.mcp?.map(({ id }) => id) ?? [], out: task.mcp?.filter(({ out }) => out).map(({ id }) => id) ?? [], why: "" };
  const wanted = chosen(state), why = wanted.length > 0 ? hindered(state) : "";
  return { names: why ? [] : wanted.map(({ id }) => id), out: [], why };
}
/** A chat that has tool programs and no folder: beside them it has only the search that finds their tools. */
export const onlyPrograms = (task) => Boolean(task?.mcp) && task.toolNames?.length === 1 && task.toolNames[0] === "tool_search";

/** What a new chat asks AMC for. The list is read once more, because somebody may have changed it since the page opened, and
 *  with a program also the fingerprint of the tools, because each yes changes that. A chosen folder keeps the one that was seen. */
export async function takeAlong(api, sent) {
  if (sent.servers?.length === 0) return { names: [] };
  const served = await readServers(api.me);
  if (served) api.set({ served });
  if (!chosen({ ...api.state, ...sent }).length) return { names: [] };
  try { takeRules(api, await options()); } catch { /* what the page knows already is good enough to ask with */ }
  return { names: programsOf({ ...api.state, ...sent }).names, digest: api.state.can.scope?.digest };
}

/** The programs that are on by themselves must never keep a plain question from going out.
 *  @param {{ code?: string }} error
 *  @param {{ servers: string[] | null, mcp?: { names: string[] }, folder?: string | null }} sent */
export const goesWithout = (error, { servers, mcp, folder }) => !servers && mcp?.names.length > 0
  && (/^NATIVE_MCP_(?:NOT_READY|TWICE|TOO_MANY|OWNER|WATCHED)$/.test(error?.code)
    || !folder && ["NATIVE_SCOPE_CHANGED", "NATIVE_TOOLS_NOT_READY"].includes(error?.code));

/* ---- words ---- */

export const theirNames = ({ names, out = [] }) => {
  const here = names.filter((id) => !out.includes(id)).map(nameOfServer);
  return here.length > 0 ? `the tool ${here.length === 1 ? "program" : "programs"} ${inWords(here)}` : "";
};
/** What the line under the field says when one is missing. */
export const missing = ({ out, why }) => why || (out.length > 0
  ? `${inWords(out.map(nameOfServer))} did not start, so this chat works without ${out.length === 1 ? "it" : "them"}. Try ${out.length === 1 ? "it" : "them"} under Connections, Tool programs.` : "");

/** In "What may it use": the programs with a way to their switches. */
export const programsLine = ({ mcp, served, task }) => (mcp.names.length > 0 || !task && served?.length > 0) && line("connections", "Tool programs", {
  act: "tune", val: "programs", text: mcp.names.length > 0 ? `${inWords(mcp.names.map(nameOfServer))}. AMC asks you before one changes something.` : mcp.why || "None is on in this chat." });

/* ---- in the box ---- */

const FEW = 3; // names of tools that stand in the box
const some = (tools) => (tools.length === 0 ? "No tools are allowed."
  : `${tools.slice(0, FEW).join(", ")}${tools.length > FEW ? ` and ${tools.length - FEW} more` : ""}`);
const settingOf = (id) => `program.${id.replace(":", ".")}`;
const link = (words) => html`<a href="${PLACE}">${words}</a>`;
const section = (inside) => html`<section class="c-programs" aria-labelledby="c-programs"><h3 id="c-programs">Tool programs</h3>${inside}</section>`;
const ABOUT = "Also called MCP servers. They give the AI more tools, such as your notes or your calendar.";

export function programs(view) {
  const { can, task, served } = view, me = view.me, mine = programsOf(view, task);
  if (!can || can.demo) return "";
  if (task) {
    return mine.names.length > 0 ? section(html`<p>This chat keeps the tool programs that it began with.</p>
      <ul>${task.mcp.map(({ id, out, tools }) => html`<li><strong>${nameOfServer(id)}:</strong> ${out ? "It did not start." : some(tools.map(({ name }) => name))}
        <span class="pro">${tools.map(({ name, kind }) => `${name}: ${actions[kind] ?? kind}`).join(" · ")}</span></li>`)}</ul>`)
      : served?.length > 0 && section(html`<p>This chat began without tool programs. A new chat can use them.</p>`);
  }
  if (!account(me)) return me?.thisComputer && section(html`<p>${ABOUT} They need an account on this computer.</p>`);
  if (served === undefined) return section(html`<p>${ABOUT} ${owner(me) ? "Open AMC on the computer where it runs to use them." : "Only the owner of this workspace can use them, at this computer."}</p>`);
  if (served === null) return section(html`<p role="status">AMC could not read your tool programs. Open this box again.</p>`);
  const picked = new Set(chosen(view).map(({ id }) => id));
  return section(html`<p>${ABOUT}</p>${mine.why && html`<p role="status">${mine.why}</p>`}
    ${served.length > 0 && html`<ul class="s-rows">${served.map(({ id, scope, state, tools, unread }) => row({
      id: settingOf(id), title: nameOfServer(id), control: { kind: "switch" }, value: picked.has(id), from: "default", locked: state !== "reviewed" || unread && !picked.has(id),
      help: [some(tools), scope === "project" && "It belongs to this folder."].filter(Boolean).join(tools.length ? ". " : " "), note: NOT_YET[state] ?? (unread ? UNREAD : "")
    }, "server"))}</ul>`}<p>${link(served.length > 0 ? "Add or change tool programs" : "Add a tool program")}</p>`);
}

/** One switch. Of two with one name only one can be on. */
export function switched(state, setting) {
  const id = state.served.find((one) => settingOf(one.id) === setting)?.id, before = chosen(state).map((one) => one.id);
  if (!id) return undefined;
  const on = !before.includes(id), others = before.filter((one) => one !== id && !(on && nameOfServer(one) === nameOfServer(id)));
  return { servers: on ? [...others, id] : others, says: `${nameOfServer(id)}: ${on ? "On" : "Off"}.` };
}
