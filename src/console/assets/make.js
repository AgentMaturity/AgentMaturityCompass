// The pages where an agent is made: its five questions and the list (a4.html), its plan and the way to live work
// (a4Project.html). The questions are drawn by the frame. Everything else is drawn into #app by a4.js, which keeps
// typed words, the signed-in person and a storage stop on its own, so the frame draws those pages once and never again.
import { html } from "./look/html.js";
import { start } from "./look/frame.js";
import { takeChat } from "./make/chatBrief.js";
import { briefActs, loadBrief, mountBrief, renderBrief } from "./make/brief.js";
import { loadPart, mountPart, partActs } from "./make/part.js";
import { renderPart } from "./make/partView.js";
import { STAGES } from "./make/partQuestions.js";
import { planActs, wire } from "./make/plan.js";
import { openForm, releaseActs } from "./make/release.js";

const page = document.body.dataset.page;
const params = new URLSearchParams(location.search);
const list = page === "a4";

const part = list && params.has("new") && params.has("project") && Object.hasOwn(STAGES, params.get("part"));
const source = !part && list && params.has("new") && takeChat();
const inside = demo => html`<p id="status" hidden></p><p id="a4Notice" class="m-told" role="status"></p><div class="m-find"></div>
  ${list && html`<h1 class="m-title">${demo || params.has("try") ? "Try one task." : "All plans."}</h1>`}
  <div id="app"${list && html` data-lamp`}></div>`;

void start({
  page,
  title: list ? "Build an agent" : "Agent plan",
  place: "agents",
  load: async ({ me }) => part ? loadPart(me, params) : (list && await loadBrief(me, params, source)) || { view: "app", demo: me.userId === "local-demo" },
  render: (state) => part ? renderPart(state) : (state.view === "app" ? inside(state.demo) : renderBrief(state)),
  acts: part ? partActs : { ...briefActs, ...planActs, ...releaseActs },
  mount: part ? mountPart : (main, api) => {
    if (api.state.view !== "app") return mountBrief(main, api);
    const app = document.getElementById("app");
    app.addEventListener("a4-drawn", () => {
      wire();
      openForm();
      if (params.get("card") === "conversation" && !app.dataset.optional) {
        const field = app.querySelector('form[data-a4-answers] details[data-a4-open="optional"]');
        if (field) {
          field.open = true;
          field.querySelector("summary").focus();
          app.dataset.optional = "open";
        }
      }
    });
    addEventListener("resize", wire);
    void import("./a4.js");
    return () => removeEventListener("resize", wire);
  }
});
