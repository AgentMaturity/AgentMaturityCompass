import { start } from "./look/frame.js";
import { pageRows } from "./workspaceControls.js";
import { onReturn } from "./self/reads.js";
import { acts, refresh } from "./people/acts.js";
import { view } from "./people/view.js";

void start({ page: "users", title: "People and roles", place: "", render: view, acts,
  load: ({ me }) => ({ me, shared: location.pathname.startsWith("/w/"), loading: true }),
  mount(main, api) {
    if (api.state.loading) { void refresh(api); return; }
    const rows = main.querySelector("#userRows");
    if (rows) pageRows(rows);
    return onReturn(api, (me, safe) => refresh(api, me, safe), ["USERS_CHANGED", "HOUSE_RULES_CHANGED"]);
  }
});
