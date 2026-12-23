import { agentHead } from "../look/parts/agentHead.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { selected } from "../agentPage/facts.js";
import { stopActs } from "../agentPage/actions.js";
import { load, read } from "../home/read.js";
import { clock, demo } from "../home/facts.js";
import { again, enc, entry, note, requireWords } from "./common.js";

export function agentPage(page, screen) {
  async function initial(api) {
    const specified = new URLSearchParams(location.search).get("agent");
    const s = await load(api, page, ["kill", "inventory", "projects"]);
    if (!specified) {
      const id = s.inventory?.agents?.find(a => a.registered)?.agentId;
      if (!id) return { ...s, id: "" };
      s.id = id;
      history.replaceState(null, "", "./" + page + "?agent=" + enc(id));
    }
    if (s.invalid || s.signedOut) return s;
    const main = page === "agent-rules" ? "rules" : "tasks";
    const data = { ...s, ...await read("freeze", s), ...await read(main, s) };
    if (data.signedOut) return data;
    const extra = await read("options",data);
    return { ...data, ...extra, readOnly: extra.options?.workspace?.readOnly === true };
  }
  function mount(root, api) {
    const s = api.state;
    if (!s.id || s.invalid || s.signedOut) return;
    const picker = root.querySelector("#agentPicker");
    if (picker) picker.onchange = () => location.assign("./" + page + "?agent=" + enc(picker.value));
    requireWords(root);
    if (s.starting) {
      api.set({ starting: false });
      void screen.more(api, selected(s));
    }
    const cleanup = screen.mount?.(root, api);
    const tick = async () => {
      if (document.hidden || api.state.writing || document.querySelector("dialog[open]")) return;
      const before = api.state;
      const patch = { ...await read("kill", before), ...await read("freeze", before) };
      if (api.state !== before) return;
      if (JSON.stringify([before.kill, before.freeze]) !== JSON.stringify([patch.kill, patch.freeze])) {
        api.draw({ kill: null, freeze: null, ...patch, now: Date.now(), rules: null });
        if (page === "agent-rules") api.draw(await read("rules", api.state));
      }
    };
    const timer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); cleanup?.(); };
  }
  return { page, title: screen.title, place: "agents", load: initial, render: screen.view,
    acts: { ...stopActs, ...screen.acts }, mount };
}

export function tab(s, title, body) {
  const first = entry(s, title);
  if (first) return first;
  if (s.invalid || !s.id) return html`<h1>${title}</h1>${note(s)}<p>${s.inventory ? "Choose an agent first." :
    "AMC could not read the agents."}</p>${btn("All agents", { to: "./fleet", go: true })}`;
  const a = selected(s);
  return html`<div class="r-tab">${agentHead(s.page, s, a)}${note(s)}
    ${a.mayLift && btn("Let it work again", { act: "restart" })}
    ${a.alert && html`<p>${a.alert}</p>`}
    ${!s.inventory && html`<p>AMC could not check which programs it controls.</p>`}
    ${!s.kill && html`<p>AMC could not check workspace stops.</p>`}
    ${!s.projects && s.projectsError !== "A4_PREVIEW_DISABLED" && !(demo(s.me) && s.projectsError === "DEMO_REFUSED") && html`<p>AMC could not read the projects.</p>`}
    ${body(a)}<div class="actions"><span class="small soft">As of ${clock(s.now)}</span>${again()}
      ${btn("View stops", { to: "./stop-all", quiet: true })}</div></div>`;
}

export function update(api, patch) {
  if (api.state.signedOut || api.state.writing) return;
  const open = [...document.querySelectorAll("main details[id][open]")].map(d => d.id);
  api.draw(patch);
  for (const id of open) document.getElementById(id)?.setAttribute("open", "");
}
