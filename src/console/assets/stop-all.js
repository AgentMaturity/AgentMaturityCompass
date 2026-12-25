import { start } from "./look/frame.js";
import { workspaceName } from "./look/places.js";
import { view, mount, acts } from "./run/stop.js";

void start({ page: "stop-all", place: "agents", title: "Stop every agent",
  load: ({ me }) => ({ me, now: Date.now(), space: location.pathname.startsWith("/w/") ? workspaceName() : "" }),
  render: view, mount, acts });
