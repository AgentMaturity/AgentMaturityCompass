import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

export function agentBrief(taskId, agent = "default") {
  return "./a4?new=1#" + new URLSearchParams({ chat: taskId, agent });
}

export function taskAddress(search) {
  const q = new URLSearchParams(search);
  const id = q.get("task");
  q.delete("task");
  if (id) q.set("chat", id);
  else if (!q.has("chat") && q.get("sample") !== "1") {
    q.set("chat", "new");
    q.set("folder", "1");
  }
  return "./chat?" + q;
}

export const agent = () => new URLSearchParams(globalThis.location?.search).get("agent") || "default";
/** What people call the agent of this chat, in one line: "" for AMC's own while nobody named it, the id until AMC has read its list of agents. */
export function agentName(id, agents) {
  const name = agents?.find(a => a.agentId === id)?.agentName?.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_C}]+/gu, " ").trim();
  return id === "default" && (!name || name === "Default Agent") ? "" : name || id;
}
/** The page of this agent with one of its chats, and the name of the agent as the list of all chats knows it. */
export const itsPage = (agentId, chat) => `./chat?${new URLSearchParams({ agent: agentId, chat })}`;
export const itsAgent = (id, { agents, whose }) => agentName(id, agents?.length > 0 ? agents : whose);
/** The agent's name before the name of a chat, unless that begins with it. */
export function agentLabel(id, agents, chat = "") {
  const name = agentName(id, agents);
  return name && !chat.startsWith(name) ? name + " · " : "";
}

export function chatLocation(id, folder = false) {
  const q = new URLSearchParams(globalThis.location?.search);
  for (const key of ["ai", "task", "sample", "folder", "setup"]) q.delete(key);
  q.set("chat", id);
  if (id === "new" && folder) q.set("folder", "1");
  return "?" + q;
}

// This example has no server identity. It cannot dispatch a tool or supply a real vote. Its parts are those of a real chat.
export function sample(id, answer, owner = false) {
  const yes = answer === "yes";
  return html`<section class="c-talk c-example"><header class="c-head"><h1>${agentLabel(id)}See an agent at work</h1></header>
    <div class="c-scroll"><div class="c-turns"><div class="c-turn">
      <div class="c-you"><p>Read report.md and save a short summary.</p></div>
      <div class="c-say"><p class="c-who"><strong>Example agent</strong><span class="c-made-up">Made-up data. No AI ran.</span></p>
        <ol class="c-work" aria-label="What it did"><li>Read report.md</li>${yes && html`<li>Created summary.md</li>`}</ol>
        ${answer ? html`<div class="words c-text"><p>${yes ? "The short summary is in summary.md." : "I did not save the summary."}</p></div>
        <article class="paper" data-result role="status"><h2>Example record</h2>
          <p>${yes ? "You said yes once. The example shows one file created, summary.md." : "You said no. The example shows that no file was created."}</p>
          <p>Nothing changed on this computer. This record lasts only until you leave this page.</p></article>
        <div class="actions">${btn("Start again", { act: "practice", val: "", icon: "retry" })}
          ${owner && btn("See a stop and a sealed file", { to: "./example" })}
          ${btn("New chat", { to: `./chat?agent=${encodeURIComponent(id)}&chat=new`, quiet: true })}</div>`
    : html`<article class="c-work c-request" aria-label="Request for permission"><strong>The agent wants to save a file</strong>
          <p>A small change. It needs one yes.</p>
          <article class="paper"><header class="d-to d-text"><span>New file</span><strong>summary.md</strong></header>
            <div class="d-text">All three orders arrived on time.</div></article>
          <p>Answer as you like. This example writes no file.</p>
          <div class="actions c-vote glass">${btn("Yes, once", { act: "practice", val: "yes" })}${btn("No", { act: "practice", val: "no" })}</div>
        </article>`}</div></div></div></div></section>`;
}
