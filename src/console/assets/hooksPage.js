import { folderActs } from "./folders/card.js";
import { start } from "./look/frame.js";
import { hookActs, loadHooks, watch } from "./hooks/actions.js";
import { loadNew, newHookActs, newHookView } from "./hooks/form.js";
import { loadTake, takeActs, takeView } from "./hooks/take.js";
import { hooksView } from "./hooks/view.js";

const asked = new URLSearchParams(location.search);
const page = asked.get("take") === "1" ? { title: "Take over hooks", load: loadTake, render: takeView, acts: takeActs } : asked.get("new") === "1" ? { title: "New hook", load: loadNew, render: newHookView, acts: newHookActs }
  : { title: "Hooks", load: loadHooks, render: hooksView, acts: { ...hookActs, ...folderActs({ after: async api => api.draw(await loadHooks(api)) }) }, mount: watch };

void start({ page: "hooks", place: "connections", ...page });
