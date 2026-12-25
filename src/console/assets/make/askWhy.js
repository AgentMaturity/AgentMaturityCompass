// "Ask why": takes what a test run shows into a new chat, as a text file beside the message. The person reads it, chooses the
// AI and sends it. Until then nothing leaves this window.
import { windowKey } from "../chat/bar.js";

const KIND = "amc-chat-bring", chatPage = () => location.pathname.replace(/\/[^/]*$/, "/chat");
const wordsOf = (place) => place?.innerText.trim() ?? "";

/** @param {{ name: string, job: string, check: string }} plan @param {ParentNode} page the result as it stands on the page */
export function askWhy({ name, job, check }, page) {
  const at = (selector) => page.querySelector(`#trialResult ${selector}`), part = (title, text) => text && `${title}\n${text}`;
  const rules = [...page.querySelectorAll("#trialResult #replyChecks li")].map((one) => `- ${wordsOf(one).replace(/\s+/g, " ")}`).join("\n");
  const text = [`A test run of the agent "${name}"`, part("Its job:", job), part("A good answer:", check), part("The example that it got:", wordsOf(at(".try-example"))),
    part("What it answered:", wordsOf(at("[data-exact-reply]") ?? at(".try-text"))), part("What AMC checked in the words:", rules)].filter(Boolean).join("\n\n");
  sessionStorage.setItem(windowKey(KIND, "new", chatPage()), text);
  location.assign("./chat?chat=new");
}

/** What another page has left for this chat, once. */
export function brought() {
  const key = windowKey(KIND, "new");
  try {
    const text = key && sessionStorage.getItem(key);
    if (text) sessionStorage.removeItem(key);
    return text || "";
  } catch { return ""; }
}
