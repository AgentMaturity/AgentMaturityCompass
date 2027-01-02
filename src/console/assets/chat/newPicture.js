// "Make a picture": a person describes it, sees the price, presses once, and OpenAI makes it with the person's own key. AMC
// writes into its record who asked, for how much, and the fingerprint of the picture. The picture itself is only on this
// page until the person saves it.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";
import { field } from "./bar.js";
import { connect } from "./connect.js";
import { hasPictureKey, takeFiles } from "./menus.js";
import { saveText } from "./save.js";
import { makePicture } from "./server.js";

const SHAPES = [["square", "Square"], ["wide", "Wide"], ["tall", "Tall"]];
/** The prices hold for every shape, see src/llm/companyPictures.ts. */
const QUALITIES = [["quick", "Quick", "2 to 3 cents"], ["fine", "Fine", "4 to 6 cents"]];
const about = (usd) => (usd < 0.01 ? "less than 1 cent" : `about ${Math.round(usd * 100)} ${Math.round(usd * 100) === 1 ? "cent" : "cents"}`);

/** What this page knows: the wish, the last picture, and whether AMC waits for one. */
let mine = { words: "", shape: "square", quality: "quick", made: null, waits: false, said: "" };
const forgetPicture = () => { mine = { words: "", shape: "square", quality: "quick", made: null, waits: false, said: "" }; };
const box = () => document.querySelector(".c-picture");

const choice = (name, rows) => rows.map(([id, words, more]) => html`<label><input type="radio" name="${name}" value="${id}"${
  mine[name] === id && html` checked`}><span><strong>${words}</strong>${more && html`<small>${more}</small>`}</span></label>`);

function show(api) {
  const { words, made, waits, said } = mine;
  api.show(html`<h2 tabindex="-1">Make a picture</h2>
    ${made && html`<canvas class="c-made-picture" width="${made.width}" height="${made.height}" role="img" aria-label="${`The picture: ${made.words}`}"></canvas>
      <p>It cost ${made.usd === null ? "what OpenAI shows in your account" : about(made.usd)}. ${made.record ? "Your record holds its fingerprint." : "AMC could not write the last row of its record about it."} AMC keeps no copy, so save it before you leave this page.</p>
      <div class="actions">${btn("Save the picture", { act: "picture-save", icon: "save", go: true })}${btn("Put it into my message", { act: "picture-take" })}</div>`}
    <form class="c-name c-study-ask c-picture" data-act="picture-make"><label for="c-picture-words">${made ? "Another one" : "What should it show?"}</label>
    <textarea id="c-picture-words" rows="3" required maxlength="4000" autofocus>${words}</textarea>
    <fieldset class="c-row"><legend>Shape</legend>${choice("shape", SHAPES)}</fieldset>
    <fieldset class="c-row"><legend>How good</legend>${choice("quality", QUALITIES)}</fieldset>
    <p class="tiny">OpenAI gets these words and makes the picture. Your account at OpenAI pays for it.</p>
    <p role="status">${waits ? "OpenAI makes your picture. This can take two minutes. You may close this box and go on." : said}</p>
    <div class="actions">${!waits && html`<button type="submit" class="btn${!made && " go"}"><span>Make the picture</span></button>`}${btn("Close", { act: "amc-shut", quiet: true })}</div></form>`,
  { label: "Make a picture", look: "ask" });
  const canvas = document.querySelector(".c-made-picture");
  if (canvas && made) canvas.getContext("2d").drawImage(made.image, 0, 0);
}

function open(_, __, api) {
  const typed = field()?.value.trim() ?? "";
  if (!hasPictureKey(api.state)) return api.ask("Make a picture", html`<p>OpenAI makes pictures for AMC, and that needs a key from OpenAI. A ChatGPT plan does not include it. One picture costs between 2 and 6 cents.</p>`,
    html`${btn("Use a key from OpenAI", { act: "picture-key", go: true })}${btn("Not now", { act: "amc-shut", quiet: true })}`);
  if (typed && typed !== "/" && !mine.words) mine = { ...mine, words: typed.slice(0, 4000) };
  return show(api);
}

/** The words and choices that stand in the box now. */
function read() {
  const form = box();
  const of = (name) => form?.querySelector(`[name="${name}"]:checked`)?.value ?? mine[name];
  mine = { ...mine, words: form?.querySelector("textarea").value.trim() ?? mine.words, shape: of("shape"), quality: of("quality"), said: "" };
}

async function make(_, __, api) {
  if (mine.waits) return;
  read();
  const { words, shape, quality } = mine;
  if (!words) return;
  mine = { ...mine, waits: true };
  addEventListener("amc-session-ended", forgetPicture, { once: true });
  show(api);
  const wish = mine;
  let made = null, said = "";
  try {
    const { data, ...facts } = await makePicture({ words, shape, quality });
    const blob = new Blob([Uint8Array.from(atob(data), (sign) => sign.charCodeAt(0))], { type: "image/jpeg" });
    const image = await createImageBitmap(blob).catch(() => null);
    if (image) made = { ...facts, width: image.width, height: image.height, words, blob, image };
    else said = "OpenAI sent a picture that this browser cannot show.";
  } catch (error) {
    said = plainErrorText(error);
  }
  if (api.state.signedOut) return forgetPicture();
  const open = box();
  if (open && mine === wish) read();
  mine = { ...mine, waits: false, said, ...(made && { made }) };
  if (open) return show(api);
  return api.toast(made ? "Your picture is ready. Press + and then Make a picture to see it." : said, { stay: true });
}

export const pictureActs = {
  picture: open,
  "picture-make": make,
  "picture-key": (_, __, api) => { api.shut(); return connect(api, { way: "key", then: async (page) => open(_, __, page) }); },
  "picture-save": () => { if (mine.made) saveText(mine.made.words, mine.made.blob, "jpg", "image/jpeg"); },
  "picture-take": (_, __, api) => {
    if (!mine.made) return undefined;
    api.shut();
    return takeFiles(api, [new File([mine.made.blob], "picture.jpg", { type: "image/jpeg" })]);
  }
};
