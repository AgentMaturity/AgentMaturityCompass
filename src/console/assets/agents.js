import { demo } from "./home/facts.js";
import { start } from "./look/frame.js";
import { html } from "./look/html.js";
import { load, watch } from "./home/read.js";
import { acts } from "./agents/actions.js";
import { view } from "./agents/view.js";
import { presetActs, presets, readPresets } from "./presetForm.js";

void start({
  page: "fleet", title: "Agents", place: "agents", acts: { ...acts, ...presetActs }, render: s => html`${view(s)}${presets(s)}`,
  load: async api => Object.assign({}, ...await Promise.all([load(api, "fleet", ["kill", "projects", "options"]), readPresets(api.me)])),
  mount: (_, api) => watch(api, demo(api.me) ? ["inventory"] :
    ["inventory", "tasks", "setup", "waiting", "inbox", "usage", "runtime"], ["kill", "waiting"])
});
