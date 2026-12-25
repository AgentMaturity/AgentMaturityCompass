// What leaves this computer: every way out as it is set up now, and for owners and auditors what went out.
import { apiGet } from "./api.js";
import { start } from "./look/frame.js";
import { render } from "./leaves/view.js";

const reads = (me) => ["OWNER", "AUDITOR"].some((role) => me.roles?.includes(role));

void start({
  page: "leaves", title: "What leaves this computer",
  load: async ({ me }) => ({ me, reads: reads(me), ways: (await apiGet("/api/v1/leaves")).data.ways }),
  render,
  mount(_, api) {
    // AMC checks every record before it counts, so the list comes after the page.
    if (api.state.reads && api.state.went === undefined) void apiGet("/api/v1/leaves/went").then((answer) => answer.data, () => ({ known: false })).then((went) => api.draw({ went }));
  }
});
