import { start } from "./look/frame.js";
import { hookActs, loadHooks, watch } from "./hooks/actions.js";
import { hooksView } from "./hooks/view.js";

void start({ page: "hooks", place: "connections", title: "Hooks", load: loadHooks, render: hooksView, acts: hookActs, mount: watch });
