// The pages where an agent is made: its five questions and the list (a4.html), its plan and the way to live work
// (a4Project.html). The questions are drawn by the frame. Everything else is drawn into #app by a4.js, which keeps
// typed words, the signed-in person and a storage stop on its own, so the frame draws those pages once and never again.
import { html } from "./look/html.js";
import { start } from "./look/frame.js";
import { takeChat } from "./make/chatBrief.js";
import { briefActs, loadBrief, mountBrief, renderBrief } from "./make/brief.js";
import { planActs, wire } from "./make/plan.js";
import { openForm, releaseActs } from "./make/release.js";

const page = document.body.dataset.page;
const params = new URLSearchParams(location.search);
const list = page === "a4";

const source = list && params.has("new") && takeChat();
const inside = () => html`<p id="status" hidden></p><p id="a4Notice" class="m-told" role="status"></p><div class="m-find"></div>
  ${list && html`<h1 class="m-title">${params.has("try") ? "Try one task." : "The agents you are making."}</h1>`}
  <div id="app"${list && html` data-lamp`}></div>`;

void start({
  page,
  title: list ? "Build an agent" : "Agent plan",
  place: "agents",
  load: async ({ me }) => (list && await loadBrief(me, params, source)) || { view: "app" },
  render: (state) => (state.view === "app" ? inside() : renderBrief(state)),
  acts: { ...briefActs, ...planActs, ...releaseActs },
  mount: (main, api) => {
    if (api.state.view !== "app") return mountBrief(main, api);
    const app = document.getElementById("app");
    app.addEventListener("a4-drawn", () => { wire(); openForm(); });
    addEventListener("resize", wire);
    void import("./a4.js");
    return () => removeEventListener("resize", wire);
  }
});
