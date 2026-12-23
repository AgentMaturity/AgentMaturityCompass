import { start } from "./look/frame.js";
import { bringActs, load, mount } from "./bring/actions.js";
import { bringView } from "./bring/view.js";

void start({ page: "bring", title: "Bring your things", place: "connections", load, mount, render: bringView, acts: bringActs });
