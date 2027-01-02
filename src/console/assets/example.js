import { start } from "./look/frame.js";
import { acts, load, view } from "./example/clinic.js";

void start({ page: "example", title: "North Clinic, an example", place: "toolbox", load, render: view, acts });
