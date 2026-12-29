// "Your agents" in the menu "Which AI should answer?": the agents of this workspace that somebody can talk to, the ones that
// are still being made, and the way back to a chat without one. Each opens a chat of its own, with its own rules.
import { apiNativeRequest } from "../../api.js";
import { chatWith, worksHere } from "../../home/facts.js";
import { fill, html } from "../../look/html.js";
import { line } from "../../look/kit.js";
import { account } from "../../self/facts.js";
import { nameOf } from "../ais.js";
import { readAgents } from "../setup.js";
import { agentName } from "../taskAddress.js";

const FEW = 6, PLANS = 3, LONG = 90; // agents and plans in the menu, letters of a job
const short = (text) => (text.length > LONG ? `${text.slice(0, LONG).trimEnd()}…` : text);

/** The job in one line: what an agent of A4 is for, or the first task that somebody wrote down for it. */
const jobOf = ({ role, primaryTask }) => (role && role !== "assistant" ? role : primaryTask) || "";
const behind = ({ lastProvider, lastModel }) => (lastProvider && lastModel ? nameOf({ provider: lastProvider, model: lastModel }) : "");

/** `plans` is missing until AMC has read them. Before that, nothing is said about how far an agent is. */
function rows({ agent }, agents, plans) {
  const others = agents.filter(({ agentId }) => agentId !== "default");
  const inPlan = ({ making, agentId }) => making && plans && !plans.some((plan) => plan.agentId === agentId && worksHere(plan));
  const making = (plans ?? []).filter((one) => one.stage !== "retired" && !agents.some(({ agentId }) => agentId === one.agentId));
  return html`<h3 class="c-group">Your agents</h3>${
    agent !== "default" && line("chat", "A chat without an agent", { to: "./chat?chat=new", text: "Only you and an AI" })}${
    others.slice(0, FEW).map((one) => (one.freeze?.active ? line("stopped", agentName(one.agentId, agents), { off: true, text: "Stopped. An owner can let it work again" })
      : line("agents", agentName(one.agentId, agents), { to: chatWith(one.agentId), on: one.agentId === agent,
        text: [inPlan(one) && "Still being made", short(jobOf(one)), behind(one) && `Last with ${behind(one)}`].filter(Boolean).join(" · ") || "Its rules count in the chat" })))}${
    making.slice(0, PLANS).map(({ projectId, name }) => line("edit", name, { act: "agent-plan", val: projectId, text: "Still being made. See its plan" }))}${
    (others.length > FEW || making.length > PLANS) && line("list", "All your agents", { to: "./fleet" })}${
    line("plus", "Make an agent", { act: "agent-make", text: "Describe a job, and AMC plans it with you" })}`;
}

/** The place in the menu, under this line. It is filled when AMC has read the lists, so the menu itself never waits for them. */
export const yourAgents = html`<hr id="c-yours">`;
let drawn = []; // what stands under the line now
function put(content) {
  const place = document.getElementById("c-yours"), sheet = document.createElement("div");
  if (!place) return;
  for (const one of drawn) one.remove();
  fill(sheet, content);
  drawn = [...sheet.children];
  place.after(...drawn);
}
export async function fillYours(api) {
  const { can, agents: had = [], agent } = api.state;
  if (can.demo) return;
  put(rows({ agent }, had));
  const [agents, plans] = await Promise.all([readAgents(api.me), account(api.me) ? apiNativeRequest("/api/v1/a4/inbox").then((found) => found.items, () => []) : undefined]);
  put(rows({ agent }, agents ?? had, plans));
}
