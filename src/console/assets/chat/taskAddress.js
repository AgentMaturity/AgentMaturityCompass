import { html } from "../look/html.js";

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
/** What people call the agent of this chat: "" for AMC's own, the id until AMC has read its list of agents. */
export const agentName = (id, agents) => id === "default" ? "" : agents?.find(a => a.agentId === id)?.agentName || id;
/** The agent's name before the name of a chat, unless that begins with it. */
export function agentLabel(id, agents, chat = "") {
  const name = agentName(id, agents);
  return name && !chat.startsWith(name) ? name + " · " : "";
}

export function chatLocation(id, folder = false) {
  const q = new URLSearchParams(globalThis.location?.search);
  for (const key of ["ai", "task", "sample", "folder"]) q.delete(key);
  q.set("chat", id);
  if (id === "new" && folder) q.set("folder", "1");
  return "?" + q;
}

// This example has no server identity. It cannot dispatch a tool or supply a real vote.
export function sample(id, agreed, owner = false) {
  return html`<section class="c-talk c-example"><header class="c-head"><h1>${agentLabel(id)}See an agent at work</h1></header>
    <div class="c-scroll"><div class="c-turns"><p>Made-up data. No AI ran. This example needs no key.</p>
      <div class="c-you"><p>Read report.md and save a short summary.</p></div>
      <div class="c-work"><p>Read report.md</p>
        <p>Wants to create summary.md with these words</p><blockquote>All three orders arrived on time.</blockquote>
        ${agreed ? html`<article class="paper" data-result role="status"><h2>Example record</h2>
          <p>You said yes once. The example shows one file created, summary.md.</p>
          <p>Nothing changed on this computer. This record lasts only until you leave this page.</p></article>`
        : html`<p>One yes finishes this example. No file will be written.</p>
          <button class="btn go" data-act="practice">Yes, once</button>`}
        ${agreed && owner && html`<a class="btn quiet" href="./example">See a stop and a sealed file</a>`}
        <a class="btn quiet" href="./chat?agent=${encodeURIComponent(id)}&amp;chat=new">New chat</a>
      </div></div></div></section>`;
}
