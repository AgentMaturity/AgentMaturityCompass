// The tools of a tool program, before the yes: its own words, AMC's warnings, and what happens when an AI uses each one.
// All of these words come from outside. They only ever stand here as words.
import { change, get, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { plainCode } from "../plainError.js";
import { count } from "./facts.js";
import { lede } from "./parts.js";

const SAYS = { reads: "only reads", changes: "changes things", deletes: "can delete things" };
const TREAT = { READ_ONLY: "reading", WRITE_LOW: "a small change" };
const lighter = (says, kind) => kind === "READ_ONLY" ? says === "deletes" || says === "changes" : kind === "WRITE_LOW" && says === "deletes";
/** Short, because it has to fit into a list on a phone. */
const outcome = ({ then, people }) => then === "runs" ? "runs without asking" : then === "asks" ? people > 1 ? `asks ${["two", "three", "four"][people - 2] ?? people} people` : "asks you first"
  : "tried out, not called";

// `pre` keeps the ticks of several programs apart (serverMany.js). One program alone has none.
const ticked = ({ marks, pre = "" }, tool, i) => tool.canAllow && (marks[`${pre}tick${i}`] ?? tool.allowed);
const kindOf = ({ marks, pre = "" }, tool, i) => marks[`${pre}kind${i}`] ?? tool.kind;
/** One program of a look at several, or the only one. */
export const partOf = (add, at) => (at ?? "") === "" ? add : { ...add.all[at], at, marks: add.marks, pre: `${at}-` };
/** What the person ticked, as Studio takes it. */
export const ticksOf = (add) => add.seen.tools.flatMap((tool, i) => ticked(add, tool, i) ? [{ name: tool.name, kind: kindOf(add, tool, i), ...(add.marks[`${add.pre ?? ""}sure${i}`] && { sure: true }) }] : []);
export const allTicked = (parts) => parts.every((part) => part.seen.tools.every((tool, i) => !tool.canAllow || ticked(part, tool, i)));
/** All of them, or none when all are ticked already. */
export const tickAll = (parts) => Object.fromEntries(parts.flatMap(({ seen: { tools }, pre = "" }) => tools.map((__, i) => [`${pre}tick${i}`, !allTicked(parts)])));
const box = (key, on, words, off) => html`<label class="l-tick"><input type="checkbox" id="add-${key}" data-mark="${key}"${on && html` checked`}${off && html` disabled`}> <span>${words}</span></label>`;

const beforeNow = ({ before, now }) => html`${before.map((text) => html`<p><b>Before</b> <del>${text}</del></p>`)}${now.map((text) => html`<p><b>Now</b> <ins>${text}</ins></p>`)}`;

function row(add, tool, i) {
  const { kinds, fixed } = add.seen, { pre = "" } = add, kind = kindOf(add, tool, i), on = ticked(add, tool, i);
  return html`<li class="s-row wide l-tool"><div>${box(`${pre}tick${i}`, on, html`<b>${tool.name}</b>${tool.isNew && html` <i>New since your last yes</i>`}${tool.changed && html` <i>Changed since your last yes</i>`}`, fixed || !tool.canAllow)}
    ${tool.changed && tool.changed !== true ? beforeNow(tool.changed) : tool.words && html`<p>${tool.words}</p>`}
    ${tool.says && html`<p>The program says: ${SAYS[tool.says]}.</p>`}
    ${!tool.canAllow && html`<p><b>Its name has hidden signs, so it cannot be allowed.</b></p>`}
    ${tool.warning && html`<p><b>Careful with these words.</b> AMC found: ${tool.warning}</p>`}
    ${tool.argsWarning && html`<p><b>Careful with what it asks for.</b> AMC found: ${tool.argsWarning}</p>`}</div>
    <div><label for="add-${pre}kind${i}">AMC treats it as</label><select id="add-${pre}kind${i}" data-mark="${pre}kind${i}"${(fixed || !tool.canAllow) && html` disabled`}>${kinds.map((one) =>
      html`<option value="${one.kind}"${one.kind === kind && html` selected`}>${plainCode(one.kind)}: ${outcome(one)}</option>`)}</select>
    ${on && !fixed && lighter(tool.says, kind) && box(`${pre}sure${i}`, add.marks[`${pre}sure${i}`], `This tool says that it ${tool.says === "deletes" ? "can delete" : "changes"} things. I treat it as ${TREAT[kind]} all the same.`)}</div></li>`;
}

/** What it means here that a kind of call needs several people. */
export function severalPeople(add) {
  const { tools, kinds, alone } = add.seen, used = new Set(tools.map((tool, i) => kindOf(add, tool, i))), many = kinds.filter(({ people, then }) => then === "asks" && people > 1);
  return alone ? many.length > 0 && html`<p>“Asks two people” means here: you work alone, so such a call waits for a second yes that nobody can give. At the first call AMC offers you a paper, and with it your own yes is enough.</p>`
    : many.some(({ kind }) => used.has(kind)) && html`<p>Some of these need a yes from more than one person in this folder. An owner can change that in the <a href="./house-rules">house rules</a>.</p>`;
}

/** What one program tells and offers, with a tick and a kind for each tool. */
export function offers(add) {
  const { tools, kinds, fixed, pages, instructions, changes, asksAi } = add.seen, { pre = "" } = add;
  const open = tools.filter(({ canAllow }) => canAllow).length, used = new Set(tools.map((tool, i) => kindOf(add, tool, i)));
  return html`${changes?.gone.length > 0 && html`<p>Gone since your last yes: ${changes.gone.join(", ")}.</p>`}${changes?.notes.map((note) => html`<p>${note}</p>`)}
    ${instructions && html`<section class="block"><h2>What it tells your AI</h2>${instructions.changed ? beforeNow(instructions.changed) : html`<p>${instructions.words}</p>`}${instructions.warning && html`<p><b>Careful with these words.</b> AMC found: ${instructions.warning}</p>`}</section>`}
    ${!fixed && open > 1 && btn(allTicked([add]) ? "Untick all" : "Tick all", { act: "addAll", val: add.at })}
    <ul class="s-rows l-tools">${tools.map((tool, i) => row(add, tool, i))}</ul>
    ${kinds.some(({ kind, then }) => used.has(kind) && then === "tried-out") && html`<p>Tried out means: AMC checks the call and writes it down, and the program is never called. The rules of this folder say so.</p>`}
    ${fixed && html`<p>To allow other tools, or to treat one as something else, remove it and add it again.</p>`}
    ${pages && html`<p>${box(`${pre}pages`, add.marks[`${pre}pages`] ?? pages.allowed, `The AI may read the pages that this program offers (${pages.count}).`, fixed)}</p>
      <p>${pages.names.length > 0 && `Such as ${pages.names.join(", ")}. `}In a chat you can take a page into your message.${fixed && !pages.allowed ? " You did not allow them." : ""}</p>
      ${pages.warning && html`<p><b>Careful with the names of its pages.</b> AMC found: ${pages.warning}</p>`}`}
    ${asksAi && html`<p>This program may also ask your AI in a terminal chat. AMC shows you each request first.</p>`}`;
}

export function toolsScreen(add, mcp) {
  const { tools, fixed, already, pages, changes, sameTools } = add.seen, staysOff = mcp?.servers.some(({ scope, id, use }) => use === "unknown" || (use === "nowhere" && `${scope}:${id}` === add.full));
  const home = `./integrations?view=servers${add.saved ? `&name=${encodeURIComponent(add.full)}` : ""}`;
  return html`<a class="l-back" href="${home}">${ico("back")} ${add.saved ? add.id : "Tool programs"}</a>
    ${lede(`What may ${add.id} do?`, "", changes ? "It is not the same as at your yes. Read what changed, then decide again." : already ? "Nothing changed since your yes." : fixed ? "You allowed these tools before. Say yes once more for this folder."
      : tools.length === 0 ? pages ? "It has no tools, but pages that your AIs may read." : "It has no tools, so there is nothing to allow." : sameTools ? "Its tools are the same as at your yes. Allow them again, or change your choice." : "Tick the tools that your AIs may use. The words below come from the program, not from AMC.")}
    <form class="block" data-act="addAllow">${offers(add)}${severalPeople(add)}
      ${!already && (tools.length > 0 || pages) && html`<p>${staysOff ? `${add.id} stays off after your yes, and its page says why.` : `After your yes, each new chat in this folder starts ${add.id}. You can switch it off on its page.`} Chats that are open in this folder cannot go on after this. A new chat starts with the new tools.</p>`}
      <div class="actions">${already || tools.length === 0 && !pages ? btn("See your tool programs", { to: home, go: true }) : html`<button type="submit" class="btn go">${fixed ? "Allow them here too" : "Allow these tools"}</button>
        ${btn("Leave without saving", { to: home })}`}</div></form>`;
}

/** @param {(api: unknown, run: () => Promise<void>) => Promise<void>} fresh a look that ended begins again */
export const toolActs = (fresh) => ({
  addAll: (at, __, api) => {
    const { add } = api.state;
    api.draw({ add: { ...add, marks: { ...add.marks, ...tickAll([partOf(add, at)]) } } });
  },
  ...writes({
    addAllow: async (_, __, api) => fresh(api, async () => {
      const { add } = api.state, { seen, pages } = add.seen, tools = ticksOf(add);
      const { name, tools: saved, on } = await change(api, "mcp/servers/allow", { word: add.word, seen, tools, ...(pages && { pages: add.marks.pages ?? pages.allowed }) });
      const mcp = await get("mcp/servers");
      history.replaceState(null, "", `./integrations?view=servers&name=${encodeURIComponent(name)}`);
      api.draw({ view: "servers", open: name, mcp, add: undefined, tried: {}, gone: "", result: `Saved. ${add.id} may use ${count(saved, "tool").toLowerCase()} here${pages && (add.marks.pages ?? pages.allowed) ? ", and your AIs may read its pages" : ""}.${on ? "" : " It is still off."}` });
      scrollTo(0, 0);
    })
  })
});
