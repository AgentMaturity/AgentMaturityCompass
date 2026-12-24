// "What a screen reader says of an answer" (look.read-out in the settings): the whole answer when it is complete, each
// part as it comes, or only that it is there. The end of an answer stands in data-say (talk.js), and frame.js says it.
// Parts that come before go to the voice from here. Each part is said once, also when the line broke and words come again.
import { chosen } from "../choices.js";
import { say } from "../look/boxes.js";
import { fill } from "../look/html.js";
import { words } from "../look/words.js";

const PAUSE = 700; // milliseconds: parts that arrive close together are said in one go
const choice = () => { const now = chosen("look.read-out"); return ["parts", "there"].includes(now) ? now : "whole"; };

const lines = (text) => { const count = text.replace(/\n$/, "").split("\n").length; return `Code, ${count} ${count === 1 ? "line" : "lines"}.`; };
const ended = (text) => (/[.!?:;,…]$/.test(text) ? text : `${text}.`);

/** Code is named and not spelled, and a table is read row by row. */
function speech(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return node.textContent.trim();
  if (node.matches(".w-code")) return lines(node.querySelector("code").textContent);
  if (node.matches("tr")) return ended([...node.cells].map((cell) => cell.textContent.trim()).join(", "));
  if (!node.querySelector("p, li, tr, .w-code")) return node.matches("li, .w-h") ? ended(node.textContent.trim()) : node.textContent.trim();
  return [...node.childNodes].map(speech).filter(Boolean).join(" ");
}

/** The parts of an answer as they are said. `plain`: words of a helper, which the page shows as they are. */
function partsOf(text, { plain = false, live = false } = {}) {
  if (plain) return text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const box = document.createElement("div");
  fill(box, words(text, { live }));
  return [...box.children].map(speech).filter(Boolean);
}

let heard = { turn: "", text: "", said: 0, plain: false }, timer = 0;
/** Another text in the same turn: AMC took the first words back. Then nothing of the new ones was said yet. */
const goesOn = (text) => text.startsWith(heard.text) || heard.text.startsWith(text);

function speak() {
  timer = 0;
  const ready = partsOf(heard.text, { plain: heard.plain, live: true }).slice(0, -1); // the last part still grows
  if (ready.length <= heard.said) return;
  say(ready.slice(heard.said).join(" "));
  heard = { ...heard, said: ready.length };
}

/** The words of an answer so far. */
export function listen(turn, text, plain) {
  if (choice() !== "parts" || !text) return;
  if (heard.turn !== turn || !goesOn(text)) heard = { turn, text, said: 0, plain };
  else if (text.length > heard.text.length) heard = { ...heard, text };
  timer ||= setTimeout(speak, PAUSE);
}

export function hush() {
  clearTimeout(timer);
  timer = 0;
}

/** What is said when an answer is complete, or null for the whole answer as it stands on the page. */
export function lastWords(turn, text, { name, plain, end = "", failed = false }) {
  const how = choice();
  if (how === "whole" || !text) return null;
  if (failed && how === "there") return ""; // the card below says what went wrong
  const parts = partsOf(text, { plain });
  if (how === "there") return `${name} has answered. ${parts.length} ${parts.length === 1 ? "paragraph" : "paragraphs"}. ${end}`.trim();
  const rest = parts.slice(heard.turn === turn && goesOn(text) ? heard.said : 0).join(" ");
  return end ? `${rest && ended(rest)} ${end}`.trim() : rest;
}
