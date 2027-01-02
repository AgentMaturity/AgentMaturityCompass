// The pictures that a person adds: a large one is made smaller before it goes out, files can be dropped on the chat, and
// this window shows the own pictures. AMC gives a receipt for a picture and no bytes, so after a reload only the line stays.
import { isPdf, nativeTaskMediaCapabilities, readNativeMediaAttachment } from "../nativeTaskSubmission.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { inKB } from "./setup.js";

const SIDES = [2000, 1400, 1000, 700], QUALITIES = [0.8, 0.6]; // the longest side in pixels, and how exact the JPEG is
const FRAME = 2048, EACH = 128; // bytes that go along with a message, and with each picture in it
const SEEN = 440, KEPT = 60; // pixels of the small picture, and how many of them this window keeps
const bytesOf = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
/** A refusal in words for the person. The other errors of a file are for programs. */
const no = (plain) => Object.assign(new Error(plain), { plain });

/* ---- small enough ---- */

/** Draws the picture anew: upright, on white, and with less and less detail until it fits. `limit`: why it has to be that small. */
async function smaller(file, most, limit) {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => {
    throw no("This browser cannot open the picture. Save it as JPEG first.");
  });
  const canvas = document.createElement("canvas"), longest = Math.max(picture.width, picture.height);
  try {
    for (const side of SIDES.filter((one, at) => at === 0 || one < longest)) {
      const scale = Math.min(1, side / longest);
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const pen = canvas.getContext("2d");
      pen.fillStyle = "white"; // a JPEG has no see-through parts: they would become black
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.imageSmoothingQuality = "high";
      pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await new Promise((done) => { canvas.toBlob(done, "image/jpeg", quality); });
        if (blob && blob.size <= most) return { file: new File([blob], file.name, { type: blob.type }), made: scale < 1 ? `made smaller: ${canvas.width} by ${canvas.height}` : "saved as JPEG" };
      }
    }
  } finally {
    picture.close();
  }
  throw no(`AMC could not make this picture small enough.${limit} Send it with the next message, or cut out the part that matters.`);
}

/** The bytes that pictures can still have in this message. Some room stays for words that the person writes afterwards. */
function roomLeft({ maxSerializedPartsBytes, maxPromptFrameBytes, maxTextBytes, maxImagesBytes }, words, there) {
  const all = Math.min(maxSerializedPartsBytes, maxPromptFrameBytes - FRAME);
  const texts = bytesOf(words) + there.filter(({ type }) => !type).reduce((sum, { name, text }) => sum + bytesOf([name, text]), 0);
  const pictures = there.filter(({ type }) => type).reduce((sum, { data }) => sum + data.length + EACH, 0);
  const taken = there.filter(({ type }) => type === "image").reduce((sum, { bytes }) => sum + bytes, 0); // a PDF counts as a picture
  return Math.min((maxImagesBytes || Infinity) - taken,
    (all - Math.max(texts, Math.min(maxTextBytes, all / 10)) - pictures) * 3 / 4); // a picture travels as text
}

/**
 * Makes the chosen pictures and PDFs fit together into one message. A picture that fits already is not touched, and a PDF stays as it is.
 * @param {File[]} files
 * @param {unknown} input what the server offers for this AI
 * @param {{ words: string, there: object[] }} message what stands in the message already
 * @returns {Promise<Map<File, { file?: File, made?: string, error?: Error }>>}
 */
export async function fitPictures(files, input, { words, there }) {
  const can = nativeTaskMediaCapabilities(input), done = new Map();
  if (!can?.imageMimeTypes.length) return done;
  const free = Math.max(0, can.maxImages - there.filter(({ type }) => type === "image").length);
  const all = files.filter(({ type }) => type.startsWith("image/"));
  for (const file of all.slice(free)) done.set(file, { error: no(`${can.maxImages} pictures are the most for one message.`) });
  // The small ones first: what they leave is for the large ones.
  const now = all.slice(0, free).sort((one, two) => one.size - two.size);
  let room = roomLeft(can, words, there);
  const sum = can.maxImagesBytes ? ` Up to ${inKB(roomLeft(can, "", []))} fit into one message.` : "";
  const full = (limit) => no(`There is no room left for it in this message.${limit} Send it with the next one.`);
  // The PDFs come first, because AMC can make only a picture smaller. One that is too large for every message is refused when it is read.
  for (const file of files.filter((one) => isPdf(one) && can.imageMimeTypes.includes("application/pdf") && !(can.maxImagesBytes && one.size > can.maxImagesBytes))) {
    if (file.size > room) done.set(file, { error: full(sum) });
    else room -= file.size + EACH;
  }
  for (const [at, file] of now.entries()) {
    const most = Math.floor(Math.min(room / (now.length - at) - EACH, can.maxFileBytes || Infinity));
    const fits = file.size <= most, moves = file.type === "image/gif";
    // Which limit it meets here, with the number of the server: the one for each picture, or the one for all of a message.
    const limit = can.maxFileBytes && most === can.maxFileBytes ? ` One picture may have up to ${inKB(most)}.` : sum;
    try {
      if (most < 4096) throw full(limit);
      if (moves && !can.imageMimeTypes.includes(file.type)) throw no("This AI takes no GIF. Save it as PNG or JPEG first.");
      if (moves && !fits) throw no(`AMC does not make a moving picture smaller.${limit || ` Up to ${Math.floor(most / 1024)} KB fit here.`}`);
      const ready = fits && can.imageMimeTypes.includes(file.type) ? { file } : await smaller(file, most, limit);
      done.set(file, fits || !limit ? ready : { ...ready, made: `${ready.made}.${limit}` });
      room -= ready.file.size + EACH;
    } catch (error) {
      done.set(file, { error });
    }
  }
  return done;
}

/** Reads one picture or sound. A picture brings the size that AMC gave it, and its small form for this window. */
export async function readMedia(file, input, fitted = { file }) {
  if (fitted.error) throw fitted.error;
  const read = await readNativeMediaAttachment(fitted.file, input);
  return read.type === "image" ? { ...read, own: await keepSeen(fitted.file), ...(fitted.made && { made: fitted.made }) } : read;
}

/* ---- the own pictures, small ---- */

const seen = new Map(); // the fingerprint of the bytes that went out, as the record has it: a small drawing
let others = 0;
async function fingerprint(file) {
  // A page that came over http from another computer has no crypto.subtle. Then the picture is there until the answer is.
  if (!globalThis.crypto?.subtle) return `own-${others += 1}`;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((one) => one.toString(16).padStart(2, "0")).join("");
}
async function keepSeen(file) {
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) return undefined;
  const key = await fingerprint(file), scale = Math.min(1, SEEN / Math.max(picture.width, picture.height));
  const small = Object.assign(document.createElement("canvas"), {
    width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
  const pen = small.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(picture, 0, 0, small.width, small.height);
  picture.close();
  if (seen.size >= KEPT) seen.delete(seen.keys().next().value);
  seen.set(key, small);
  return key;
}
/** Another person can sign in here. */
export const forgetPictures = () => seen.clear();

/** The small picture where this window has it, else the sign for one. The words beside it say what it is. */
export function ownPicture(key) {
  const small = seen.get(key);
  return small ? html`<canvas class="c-own" data-picture="${key}" width="${small.width}" height="${small.height}" aria-hidden="true"></canvas>` : ico("picture", 18);
}
/** After every drawing of the page a canvas is empty. */
export function paintPictures(main) {
  for (const canvas of main.querySelectorAll("canvas[data-picture]")) {
    const small = seen.get(canvas.dataset.picture);
    if (small) canvas.getContext("2d").drawImage(small, 0, 0);
  }
}

/* ---- dropping ---- */

/** Files can be dropped anywhere on the page. Without this the browser would open them, and the chat would be gone. */
export function dropFiles(main, { ready, take, refuse }, signal) {
  const on = (name, run) => document.addEventListener(name, (event) => {
    if (![...event.dataTransfer?.types ?? []].includes("Files")) return; // marked words, or a link
    run(event);
  }, { signal });
  const show = (yes) => main.toggleAttribute("data-drop", yes);
  on("dragover", (event) => {
    event.preventDefault();
    const yes = ready();
    event.dataTransfer.dropEffect = yes ? "copy" : "none";
    show(yes);
  });
  on("dragleave", ({ relatedTarget }) => { if (!relatedTarget) show(false); });
  on("drop", (event) => {
    event.preventDefault();
    show(false);
    if (!ready()) return;
    const { items, files } = event.dataTransfer;
    if ([...items].some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
      refuse("Take files, not a folder. To let the AI work in a folder, choose it below the field.");
    } else if (files.length) take([...files]);
  });
}
