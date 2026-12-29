import { demo } from "./home/facts.js";
import { folderActs, folderNote } from "./folders/card.js";
import { keyActs } from "./folders/key.js";
import { start } from "./look/frame.js";
import { helpActs } from "./look/help.js";
import { mountHomePacks } from "./homeView.js";
import { load, refresh, watch } from "./home/read.js";
import { acts } from "./home/actions.js";
import { sinceActs, tellSince } from "./home/since.js";
import { tipActs } from "./home/tips.js";
import { view } from "./home/view.js";
import { agents } from "./agents/facts.js";

const more = ["company", "options", "projects", "inventory", "tasks", "setup", "inbox", "assessment", "today", "reports", "usage", "runtime", "house"];
let guide = new URLSearchParams(location.search).get("guide") === "1"; // the link "How AMC works" of Home and of the older pages
void start({
  page: "home", title: "Home",
  load: api => load(api, "home", api.me.thisComputer ? ["tasks"] : demo(api.me) ? ["kill"] : ["kill", "waiting"]),
  render: s => view({ ...s, agents: agents(s) }),
  acts: { ...acts, ...sinceActs, ...tipActs, ...folderActs(), ...keyActs({ after: api => refresh(api, ["assessment"]) }) },
  mount(main, api) {
    void folderNote(api);
    if (guide) void helpActs["help-how"]();
    guide = false;
    const home = main.querySelector("#homeStart");
    if (!home) return;
    // The welcome page shows the monthly total only when someone opens it from Find.
    const cost = home.querySelector(":scope > #cost");
    const showCost = event => {
      cost.hidden = location.hash !== "#cost";
      if (event && !cost.hidden) cost.scrollIntoView({ block: "center" });
    };
    if (cost) {
      showCost();
      addEventListener("hashchange", showCost);
    }
    const sample = demo(api.me);
    if (home.querySelector("#homeIndustry")) {
      void mountHomePacks(home, sample, api.state.pack);
      home.onchange = event => { if (event.target.id === "homePack") api.set({ pack: event.target.value }); };
    }
    const leave = watch(api, sample ? [] : more, sample ? ["kill"] : ["kill", "waiting"]);
    const tell = () => void tellSince(api);
    tell();
    addEventListener("amc-back", tell);
    return () => { leave?.(); removeEventListener("amc-back", tell); removeEventListener("hashchange", showCost); };
  }
});
