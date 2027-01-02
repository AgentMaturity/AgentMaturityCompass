import { start } from "./look/frame.js";
import { acts } from "./connections/actions.js";
import { load, mount } from "./connections/data.js";
import { view } from "./connections/view.js";

const page = "connect";
void start({ page, title: "Connect something", place: "connections", load: load(page), render: view, acts, mount });
