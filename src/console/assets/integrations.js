import { start } from "./look/frame.js";
import { acts } from "./connections/actions.js";
import { load, mount } from "./connections/data.js";
import { view } from "./connections/view.js";

const page = "integrations";
void start({ page, title: "Connections", place: "connections", load: load(page), render: view, acts, mount });
