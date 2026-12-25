import { start } from "./look/frame.js";
import { title, load, view, acts, mount } from "./run/incident.js";

void start({ page:"incident", place:"agents", title, load, render:view, acts, mount });
