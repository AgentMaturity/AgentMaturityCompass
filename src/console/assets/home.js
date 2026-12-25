import { mountFinder } from "./a4Finder.js";
import { builder, demo, owner } from "./home/facts.js";
import { folderActs, folderNote } from "./folders/card.js";
import { keyActs } from "./folders/key.js";
import { start } from "./look/frame.js";
import { mountHomePacks } from "./homeView.js";
import { installWelcomeGuide } from "./welcomeGuide.js";
import { load, refresh, watch } from "./home/read.js";
import { acts } from "./home/actions.js";
import { view } from "./home/view.js";
import { agents } from "./agents/facts.js";

let finder;
const more = ["company", "options", "projects", "inventory", "tasks", "setup", "inbox", "assessment", "today", "reports", "usage", "runtime", "house"];
void start({
  page: "home", title: "Home",
  load: api => load(api, "home", api.me.thisComputer ? ["tasks"] : demo(api.me) ? ["kill"] : ["kill", "waiting"]),
  render: s => view({ ...s, agents: agents(s) }),
  acts: { ...acts, ...folderActs(), ...keyActs({ after: api => refresh(api, ["assessment"]) }) },
  mount(main, api) {
    void folderNote(api);
    const home = main.querySelector("#homeStart");
    if (!home) return;
    installWelcomeGuide(document, window);
    const sample = demo(api.me);
    if (home.querySelector("#homeIndustry")) {
      const bar = home.querySelector(".topbar-actions");
      if (finder) bar.replaceWith(finder);
      else {
        finder = bar;
        mountFinder({ root: main, demo: sample, owner: owner(api.me), builder: builder(api.state), loadProjects: async () => api.state.projects?.projects ?? [] });
      }
      void mountHomePacks(home, sample, api.state.pack);
      home.onchange = event => { if (event.target.id === "homePack") api.set({ pack: event.target.value }); };
    }
    const findPack = event => {
      if (sample && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" &&
          !event.isComposing && !event.repeat && !document.querySelector("dialog[open]") && finder?.isConnected) {
        event.preventDefault();
        event.stopPropagation();
        const restore = document.activeElement;
        finder.querySelector("button")?.click();
        document.getElementById("a4Finder")?.addEventListener("close", () => {
          if (restore?.isConnected && !document.hidden) restore.focus({ preventScroll: true });
        }, { once: true });
      }
    };
    window.addEventListener("keydown", findPack, true);
    const leave = watch(api, sample ? [] : more, sample ? ["kill"] : ["kill", "waiting"]);
    return () => { leave?.(); window.removeEventListener("keydown", findPack, true); };
  }
});
