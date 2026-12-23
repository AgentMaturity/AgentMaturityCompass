// The chat page. So far it holds its start: the question, the message bar and a few ideas. It asks the server nothing
// yet, and it says so.
import { start } from "./look/frame.js";
import { html } from "./look/html.js";
import { ico } from "./look/icons.js";
import { btn, cmd } from "./look/kit.js";

const IDEAS = ["Explain what an AI agent is", "Write a short mail", "Plan my week"];
const field = () => document.getElementById("c-in");

const bar = () => html`<form class="c-bar pane" data-act="send" data-lamp="1.15">
  <label class="sr" for="c-in">Your message</label>
  <textarea id="c-in" rows="2" placeholder="Ask anything"></textarea>
  <div class="c-tools"><button class="c-send" aria-label="Send">${ico("send", 24)}</button></div>
  <p class="c-goes">This page cannot send your words yet.</p></form>`;

const render = () => html`<section class="c-start"><h1>What do you need?</h1>${bar()}
  <div class="pills c-ideas" role="group" aria-label="Ideas to start with">${IDEAS.map((idea) =>
    html`<button type="button" class="pill" data-act="idea" data-val="${idea}">${idea}</button>`)}</div>
  ${cmd("amc agent-loop chat", "The same in the terminal")}</section>`;

/** Enter sends, Shift and Enter starts a new line. A key press while a word is being composed never sends. */
function sendOnEnter(event) {
  // 229: Safari marks the Enter that ends a composed word in this way only.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) field().form.requestSubmit();
}

void start({
  page: "chat",
  title: "Chat",
  render,
  acts: {
    idea(text) {
      field().value = text;
      field().focus();
    },
    send(_, form, { ask, toast }) {
      const text = field().value.trim();
      if (!text) {
        toast("Write something first.");
        return field().focus();
      }
      ask("This page cannot send yet",
        "Your words stay in the field. The page Run a task can ask an AI today. Copy your words and take them there.",
        html`${btn("Copy my words", { act: "amc-copy", val: text, icon: "copy" })}
          ${btn("Open Run a task", { to: "./native-tasks", go: true })}`);
    }
  },
  mount() {
    field().addEventListener("keydown", sendOnEnter);
    // With a mouse the person can write at once. On a phone the keyboard would jump over the page.
    if (matchMedia("(hover: hover)").matches) field().focus({ preventScroll: true });
  }
});
