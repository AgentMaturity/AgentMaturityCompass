import { start } from "./look/frame.js";
import { pageOptions } from "./approvals/page.js";

const params = new URLSearchParams(location.search);
const route = params.has("approval") ? { screen: "call", id: params.get("approval") }
  : params.has("gate") ? { screen: "gate", id: params.get("gate"), projectId: params.get("project") }
  : { agent: params.get("agent") || "" };
void start({ page: "approvals", title: "Approvals", ...pageOptions(route) });
