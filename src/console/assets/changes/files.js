// "Files" on the page Changes: the files of the folder in which the chat works (src/studio/folderFiles.ts). It only reads.
import { apiNativeRequest } from "../api.js";
import { draft, keepDraft } from "../chat/bar.js";
import { frameOf } from "../chat/made.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, seg } from "../look/kit.js";
import { lede } from "../look/parts/facts.js";
import { madeKind, words } from "../look/words.js";
import { openButtons } from "./open.js";
import { wordsOf } from "./putBack.js";

const PATH = "/api/v1/changes/files", MOMENT = 30_000;
const STARTS = { folder: "", find: "", hidden: false, plain: false };
/** As the terminal reads it: `@src/app.ts`, and in quotes with a space. */
export const mention = (path) => /[\s"]/.test(path) ? `@"${path}"` : `@${path}`;
export const sizeOf = (bytes) => bytes === null ? "" : bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const many = (number, one) => `${number} ${number === 1 ? one : `${one}s`}`;

/** The way to the folder: every step of it is a button. */
function way(folder) {
  const parts = folder.split("/").filter(Boolean);
  return html`<nav class="h-way" aria-label="Where you are"><ol role="list">${["", ...parts].map((name, at) => html`<li>${at === parts.length ? html`<b aria-current="true">${name || "The folder"}</b>`
    : btn(name || "The folder", { act: "h-in", val: parts.slice(0, at).join("/"), quiet: true })}</li>`)}</ol></nav>`;
}

function row({ path, name, kind, size, changed }, find) {
  const words = html`${ico(kind === "folder" ? "folder" : "file", 20)}<span class="h-name"><bdi>${find ? path : name}</bdi></span>${changed && html`<span class="h-kind">Changed in this chat</span>`}${
    kind === "other" ? html`<span class="h-kind">A link, or no ordinary file. AMC does not open it.</span>` : size !== null && html`<span class="h-size">${sizeOf(size)}</span>`}`;
  return html`<li>${kind === "other" ? html`<div class="h-entry">${words}</div>` : html`<button type="button" class="h-entry" data-act="${kind === "folder" ? "h-in" : "h-read"}" data-val="${path}">${words}</button>`}</li>`;
}

/** The text comes from a file, so it may form words and never act. A page and a drawing stand in the frame of the chat, which runs and loads nothing. */
const asItLooks = (kind, path, text) => html`<div class="c-made-in h-seen">${kind === "document"
  ? html`<article class="paper words c-made-doc" tabindex="0" aria-label="${path}">${words(text)}</article>` : frameOf({ kind, text, file: true }, path)}</div>`;

function fileText({ path, size, text, why, closed }, opens, plain) {
  const kind = text?.trim() ? madeKind(/\.([^./]+)$/.exec(path)?.[1] ?? "", text) : "";
  return html`<section class="h-file h-one"><h2 id="h-here" tabindex="-1"><bdi>${path}</bdi></h2><p class="soft">${sizeOf(size)}</p>
    <div class="h-all">${!closed && btn("Ask about this file", { act: "h-ask", val: path, go: true })}${openButtons(path, 1, opens)}${btn("Back to the list", { act: "h-list" })}</div>
    ${kind && seg("h-look", plain ? "text" : "looks", [["looks", "As it looks"], ["text", "As text"]], "How this file shows")}
    ${why ? html`<p>${why}</p>` : text === "" ? html`<p>This file is empty.</p>` : kind && !plain ? asItLooks(kind, path, text) : html`<pre tabindex="0" role="region" aria-label="Text of ${path}">${text}</pre>`}</section>`;
}

export function filesView({ files: { folder, find, hidden, plain, list, file, failure }, opens }) {
  const entries = list?.entries ?? [];
  return html`${lede(list?.folderCopy ? `The files of ${list.folderCopy}.` : "The files of this folder.", file ? "One file." : !list ? "AMC cannot show them." : find ? entries.length ? `${many(entries.length, "file")} found.` : "Nothing found." : entries.length ? "Choose one to read it." : "Nothing here.")}
    ${failure && html`<p role="alert">${failure}</p><div class="actions">${btn("Try again", { act: "h-in", val: "" })}</div>`}
    ${file ? fileText(file, opens, plain) : list && html`
      <form class="h-find" data-act="h-find" role="search"><label class="sr" for="h-find-words">Look for a file by its name</label>
        <input id="h-find-words" name="words" type="search" maxlength="200" autocomplete="off" spellcheck="false" placeholder="Look for a file by its name" value="${find}"><button type="submit" class="btn">Find a file</button></form>
      <h2 class="sr" id="h-here" tabindex="-1">${find ? `Files with ${find}` : folder || "The folder"}</h2>
      ${find ? html`<div>${btn("Back to the folders", { act: "h-in", val: folder, quiet: true })}</div>` : way(folder)}
      ${entries.length > 0 && html`<ul class="h-list" role="list">${entries.map((one) => row(one, find))}</ul>`}
      ${entries.length === 0 && find && html`<p>${list.more ? "AMC did not look at every file and found none with these words so far. Open a folder and look there." : "No file here has these words in its name."}</p>`}
      ${list.more && (entries.length > 0 || !find) && html`<p class="soft">There are more files than AMC shows here. ${find ? "Write more of the name." : "Look for one by its name."}</p>`}
      <div class="pro">${btn(hidden ? "Hide hidden files again" : `Show hidden files${list.left > 0 ? ` (${list.left})` : ""}`, { act: "h-hidden", quiet: true })}
        <p class="soft">These are names that start with a dot, and files that .gitignore names.</p></div>`}`;
}

/** The presses of this part. `chat` and `agent` name the chat, `waits` says what a person would lose by leaving the page. */
export function filesPart({ chat, agent, waits }) {
  const which = { chat, ...(agent !== "default" && { agentId: agent }) };
  const get = (address, query) => apiNativeRequest(`${address}?${new URLSearchParams({ ...which, ...query })}`, { signal: AbortSignal.timeout(MOMENT) });
  /** `path`: this file stands open, when AMC can show it. */
  async function read(wanted, path = "") {
    const where = { ...STARTS, ...wanted }, { folder, find, hidden } = where;
    try {
      const list = await get(PATH, { ...(find ? { find } : folder && { in: folder }), ...(hidden && { hidden: "1" }) });
      if (!path) return { ...where, file: null, failure: "", list };
      try {
        return { ...where, file: await get(`${PATH}/text`, { path }), failure: "", list };
      } catch (error) {
        if (error.status === 401) throw error;
        return { ...where, file: null, failure: wordsOf(error), list };
      }
    } catch (error) {
      if (error.status === 401) throw error;
      return { ...where, file: null, list: null, failure: wordsOf(error) };
    }
  }
  const show = (api, files) => {
    // The address names the folder and the file, so that they stand there again after a reload.
    const at = new URLSearchParams(location.search);
    for (const [name, value] of [["in", files.folder], ["file", files.file?.path]]) if (value) at.set(name, value); else at.delete(name);
    history.replaceState(null, "", `?${at}`);
    api.draw({ files });
    document.getElementById("h-here")?.focus({ preventScroll: false });
  };
  let newest = 0; // a slow answer never takes the place of a newer one
  const go = async (api, wanted) => {
    const mine = ++newest, files = await read(wanted);
    if (mine === newest) show(api, files);
  };
  const now = (api, change) => ({ folder: api.state.files.folder, find: api.state.files.find, hidden: api.state.files.hidden, plain: api.state.files.plain, ...change });
  return {
    read,
    acts: {
      "h-in": (folder, _, api) => go(api, now(api, { folder, find: "" })),
      "h-find": (_, form, api) => go(api, now(api, { find: form.elements.words.value.trim() })),
      "h-hidden": (_, __, api) => go(api, now(api, { hidden: !api.state.files.hidden })),
      "h-list": (_, __, api) => show(api, { ...api.state.files, file: null }),
      "h-look": (look, _, api) => api.draw({ files: { ...api.state.files, plain: look === "text" } }), // it holds for the next file too
      "h-read": async (path, _, api) => {
        const mine = ++newest;
        try {
          const file = await get(`${PATH}/text`, { path });
          if (mine === newest) show(api, { ...api.state.files, file });
        } catch (error) {
          if (error.status === 401) throw error;
          api.toast(wordsOf(error), { stay: true });
        }
      },
      // The AI opens the file itself, under the rules of this chat. Nothing is sent before the person sends it.
      "h-ask": (path, _, api) => {
        const lost = waits();
        if (lost) return api.toast(lost, { stay: true });
        const page = location.pathname.replace(/\/changes(?:\.html)?$/, "/chat"), words = draft(chat, page);
        keepDraft(chat, `${words ? `${words.trimEnd()} ` : ""}${mention(path)} `, page);
        location.assign(`./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat })}`);
      }
    }
  };
}
