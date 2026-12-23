import { start } from "./look/frame.js";
import { load, watch } from "./home/read.js";
import { acts } from "./agents/actions.js";
import { view } from "./agents/view.js";

void start({
  page: "fleet", title: "Agents", place: "agents", acts, render: view,
  load: api => load(api, "fleet", ["kill", "projects", "options"]),
  mount: (_, api) => watch(api, ["inventory", "waiting", "inbox", "usage", "runtime"], ["kill", "waiting"])
});
