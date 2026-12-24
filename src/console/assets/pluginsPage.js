import { start } from "./look/frame.js";
import { addView, loadAdd } from "./plugins/add.js";
import { addonActs, addActs, loadAddons, watch } from "./plugins/actions.js";
import { addonsView } from "./plugins/view.js";

const adding = new URLSearchParams(location.search).get("add") === "1";

void start({ page: "plugins", place: "connections", ...(adding ? { title: "Add a plugin", load: loadAdd, render: addView, acts: addActs }
  : { title: "Add-ons", load: loadAddons, render: addonsView, acts: addonActs, mount: watch }) });
