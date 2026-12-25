import { start } from "./look/frame.js";
import { view, acts, mount } from "./toolbox/view.js";

void start({ page: "toolbox", title: "All tools", place: "", render: view, acts, mount,
  load: ({ me }) => ({ me, q: "", part: globalThis.amcNarrow(900).matches ? -1 : 0 }) });
