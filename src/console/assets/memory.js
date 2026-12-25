import { start } from "./look/frame.js";
import { pageOptions } from "./approvals/page.js";
import { memoryActs, memoryList } from "./approvals/memory.js";

const params = new URLSearchParams(location.search);
const route = { screen: "memory", agent: params.get("agent") || "default", id: params.get("item") };
const options = pageOptions(route);
void start({ ...options, page: "memory", title: "Held memory", place: "approvals",
  acts: { ...options.acts, ...memoryActs },
  render: state => state.held && !state.signedOut ? memoryList(state) : options.render(state) });
