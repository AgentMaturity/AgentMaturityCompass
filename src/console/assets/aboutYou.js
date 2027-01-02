import { start } from "./look/frame.js";
import { acts, load, mount } from "./mine/actions.js";
import { view } from "./mine/view.js";

void start({ page: "about-you", title: "About you", place: "", render: view, acts, load, mount });
