import { start } from "./look/frame.js";
import { hookActs, loadHooks, watch } from "./hooks/actions.js";
import { loadNew, newHookActs, newHookView } from "./hooks/form.js";
import { hooksView } from "./hooks/view.js";

const page = new URLSearchParams(location.search).get("new") === "1" ? { title: "New hook", load: loadNew, render: newHookView, acts: newHookActs }
  : { title: "Hooks", load: loadHooks, render: hooksView, acts: hookActs, mount: watch };

void start({ page: "hooks", place: "connections", ...page });
