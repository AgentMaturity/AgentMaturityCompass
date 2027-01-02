import { start } from "./look/frame.js";
import { bringActs, load, mount } from "./bring/actions.js";
import { bringView } from "./bring/view.js";
import { folderActs } from "./folders/card.js";

void start({ page: "bring", title: "Bring your things", place: "connections", load, mount, render: bringView,
  acts: { ...bringActs, ...folderActs({ after: (api) => bringActs["n-refresh"]("", null, api) }) } });
