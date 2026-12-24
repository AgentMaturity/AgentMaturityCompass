// What is new in each version, in the words of a person who uses AMC. The pages show it and `amc changelog` prints it, both
// without a connection. The newest version comes first. CHANGELOG.md has every change with its details.
import { show } from "./boxes.js";
import { html } from "./html.js";
import { address, btn } from "./kit.js";

/** One change: what a person can do now, and the page where they do it. */
export const NEWS = [
  {
    version: "2.0.0",
    changes: [
      { title: "Start with a question", text: "Open Home and write. Use a key, a ChatGPT plan, OpenRouter or an AI on this computer. The practice answers need none of them.", page: "./chat" },
      { title: "Find and sort your chats", text: "Search in old chats, give them names, put them into projects, put them away, or keep one private.", page: "./chat" },
      { title: "Write on while an AI works", text: "Your next message waits, or goes into the running work. Type / to see what a chat can do, and @ for a file of its folder.", page: "./chat" },
      { title: "The same chat in a terminal", text: "Type amc chat and talk to an AI there, with the files of the folder you are in. /help shows the commands." },
      { title: "One question from a script", text: "amc ask prints only the answer, also behind a pipe. amc review lets an AI look for mistakes in your changes." },
      { title: "See and undo changes", text: "Press What changed under an answer to read every line an AI changed, and put your files back. In a terminal, type /diff and /rewind.", page: "./chat" },
      { title: "Settings", text: "One page for how AMC looks and works for you, with a search and a way back for each change.", page: "./settings" },
      { title: "About you", text: "Tell AMC how to answer you, and choose which AIs may see it.", page: "./about-you" },
      { title: "Skills", text: "Keep a way of working and use it again. AMC can turn a finished answer into one.", page: "./skills" },
      { title: "Bring your things", text: "Look through notes and skills from Claude Code or Codex and take what you want. Keys stay behind.", page: "./bring" },
      { title: "You say yes", text: "An agent that wants to change or send something waits for a person. You read the whole request first.", page: "./approvals" },
      { title: "Rules for your AIs", text: "Say in plain words what an AI may do alone, what it asks first and what it may never do. Set limits for its work.", page: "./ai-rules" },
      { title: "Notices and shortcuts", text: "AMC can tell you when an answer is ready or a decision waits. The Help box shows the keys.", page: "./settings" },
      { title: "What leaves this computer", text: "See every way out and what went out. One switch lets AMC reach only the AIs.", page: "./leaves" },
      { title: "Take your things with you", text: "Save your chats, your settings and what AMC keeps about you as one file.", page: "./settings#privacy" },
      { title: "Look after AMC", text: "AMC says in plain words what is wrong, repairs what it can, and makes a report for somebody who helps.", page: "./settings#computer" }
    ],
    before: [
      "Make a copy of your workspace before you open it with 2.0.0. An earlier AMC cannot open it afterwards.",
      "Each owner who signs in with a password needs an authenticator app at the next sign-in."
    ]
  }
];

/** @param {string | undefined} version the AMC that runs here, when the page knows it */
export function openNews(version) {
  show(html`<h2 tabindex="-1">What is new</h2>${NEWS.map((one) => html`<section><h3>AMC ${one.version}${one.version === version && " (you have this one)"}</h3>
    <ul>${one.changes.map(({ title, text, page }) => html`<li><strong>${page ? html`<a href="${address(page)}">${title}</a>` : title}.</strong> ${text}</li>`)}</ul>
    ${one.before.length > 0 && html`<h4>When you come from an earlier version</h4><ul>${one.before.map((text) => html`<li>${text}</li>`)}</ul>`}</section>`)}
    <div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`, { label: "What is new", look: "news" });
}
