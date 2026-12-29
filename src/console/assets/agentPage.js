import { keyActs as recordKeyActs } from "./folders/key.js";
import { start } from "./look/frame.js";
import { load, refresh, watch } from "./home/read.js";
import { agentUrl, owner } from "./home/facts.js";
import { view } from "./agentPage/view.js";
import { stopActs } from "./agentPage/actions.js";
import { keyActs, readKeys } from "./agentPage/keys.js";
import { detailsActs } from "./agentPage/details.js";
import { loadNightTests, nightActs } from "./agentPage/nightTests.js";
import { limitsActs, loadScoreLimits } from "./agentPage/scoreLimits.js";
import { scoreView } from "./agentPage/score.js";
import { scoreActs } from "./agentPage/scoreActions.js";
import { mountLifecycle } from "./lifecycle.js";
import { bindPresetProposal } from "./presetProposal.js";

const tab = new URLSearchParams(location.search).get("tab") === "score";
const main = ["kill", "freeze", "inventory", "projects"];
const more = tab ? ["config", "sets", "options", "inbox"] : ["config", "waiting", "options", "inbox", "assessment", "readiness", "gates", "limits", "rules",
  "revisions", "aspire", "assemble", "trials", "counts", "usage", "today", "runtime"];

void start({
  page: "agent", title: tab ? "Agent score" : "My agent", place: "agents",
  load: api => load(api, tab ? "score" : "agent", tab ? [...main, "assessment"] : main),
  render: tab ? scoreView : view, acts: { ...stopActs, ...keyActs, ...scoreActs, ...detailsActs, ...nightActs, ...limitsActs, ...recordKeyActs({ after: api => refresh(api, ["assessment"]) }) },
  mount(root, api) {
    const picker = root.querySelector("#agentPicker");
    if (picker) picker.onchange = () => location.assign(agentUrl(picker.value) + (tab ? "&tab=score" : ""));
    if (!tab) void readKeys(api);
    const tools = root.querySelector("#agentTools");
    if (tools) tools.ontoggle = () => {
      if (!tools.open || tools.dataset.loaded) return;
      tools.dataset.loaded = "yes";
      const panel = tools.querySelector("#lifecyclePanel");
      mountLifecycle(panel, api.state.id, owner(api.me));
      bindPresetProposal(panel, api.me);
    };
    if (!tab) { void loadNightTests(api); void loadScoreLimits(api); }
    return watch(api, more, tab ? ["kill", "freeze"] : ["kill", "freeze", "waiting"]);
  }
});
