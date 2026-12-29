// An address in the message: AMC offers to read that page. The words of the page stand beside the message like a file, so the
// person can read them and take them out again. They go to the AI only with the message (src/studio/openPage.ts).
import { keepChoices } from "../api.js";
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { field } from "./bar.js";
import { takeRules } from "./flow.js";
import { readFirst } from "./menus.js";
import { openPage, options, signKept } from "./server.js";
import { inKB } from "./setup.js";

const SITES = "ai.read-pages-from", SWITCH = "web.open-pages", SMALL_AI = "ondevice", SMALL_ROOM = 6000; // bytes
const let_go = new Set(); // addresses that the person does not want read, in this window

/** Every http address in these words. A dot, a comma or a bracket behind it belongs to the sentence. */
function addressesIn(words) {
  return [...new Set([...(words ?? "").matchAll(/https?:\/\/[^\s<>"'`]+/gi)].flatMap(([found]) => {
    const address = found.replace(/[.,;:!?)\]}*_]+$/, "");
    try { return new URL(address).hostname.includes(".") ? [address] : []; } catch { return []; }
  }))];
}
const siteOf = (address) => new URL(address).hostname.replace(/^www\./, "");
const byItself = (address) => (chosen(SITES) ?? []).some((site) => site.toLowerCase().replace(/^www\./, "") === siteOf(address));

/** The first address of the message that nobody decided about yet. */
const open = ({ typed, files = [] }) => addressesIn(typed).find((address) => !let_go.has(address) && !files.some(({ page }) => page?.asked === address));
const fits = ({ can, ai, folder, task, settings }) => can?.pages && !can.demo && !ai?.helperId && !folder && !task?.helperId && !settings?.detached;

/** What AMC says about the address in the message, or "". */
export function pageCard(view) {
  if (!fits(view)) return "";
  const { can: { pages, owner }, pageAt } = view, address = open(view);
  if (!address) return "";
  const mine = pageAt?.asked === address ? pageAt : null, site = siteOf(address), no = btn("No", { act: "pageNo", val: address, quiet: true });
  const card = (title, words, buttons, role) => html`<div class="c-waiting"${role && html` role="${role}"`}><p><strong>${title}</strong></p>${words}<div class="actions">${buttons}</div></div>`;
  if (mine?.reading) return html`<div class="c-waiting" role="status"><p><strong>AMC reads ${site}.</strong></p></div>`;
  if (mine?.to) return card(`${siteOf(address)} sends AMC on to ${siteOf(mine.to)}. Read that page?`, html`<p>${mine.to}</p>`,
    html`${btn("Read it", { act: "pageYes", val: mine.to })}${no}`, "status");
  if (mine?.no) return card(mine.no, "", html`${btn("Try again", { act: "pageYes", val: address })}${no}`, "alert");
  if (pages.available) return card("Read this page?", html`<p>${address}</p><p>AMC reads it for the AI. The site sees a request from this computer.</p>`,
    html`${btn("Read it", { act: "pageYes", val: address })}${btn(`Always for ${site}`, { act: "pageAlways", val: address, quiet: true })}${no}`);
  if (pages.askOwner && owner) return card("AMC can read this page for the AI.", html`<p>An owner switches that on once, for everybody in this workspace.</p>`,
    html`${btn("Switch it on", { act: "pageSwitch", val: address })}${no}`);
  return card("AMC does not read this page.", html`<p>${pages.message}</p>`, btn("All right", { act: "pageNo", val: address, quiet: true }));
}

/** The words that AMC took out of a page or a file, as the AI gets them. */
export const pageWords = (files) => files.filter(({ made, text }) => made && text).map(({ name, text, page }) => html`<details class="c-work"><summary>Read what the AI gets from ${page ? siteOf(page.asked) : name}</summary>
  ${page && html`<p>Somebody else wrote this page. AMC tells the AI that it is text and no order.</p>`}<pre>${text}</pre></details>`);

const place = () => document.getElementById("c-page");
function showPage(api) {
  if (place()) fill(place(), html`${pageCard({ ...api.state, task: api.state.chat?.task ?? null })}`);
}

/** Reads one page and puts its words beside the message. `asked`: the address as it stands in the message. */
function read(api, asked, address) {
  if (api.state.pageAt?.reading) return api.toast("AMC still reads another page. Wait a moment.");
  const of = api.state.open;
  api.set({ pageAt: { asked, reading: true } });
  showPage(api);
  void readFirst(api, async (here) => {
    try {
      const page = await openPage(address, api.state.ai?.provider === SMALL_AI ? SMALL_ROOM : undefined);
      if (api.state.signedOut) return "";
      if (!here()) { api.set({ pageAt: null }); return `The page of ${page.host} does not go along, because you opened another chat.`; }
      const bytes = new TextEncoder().encode(page.text).byteLength, name = `${page.address.replace(/^https?:\/\//, "").split(/[?#]/)[0].replace(/[^\p{L}\p{N}.-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 90)}.md`;
      const made = [page.title.slice(0, 80) || "Page", inKB(bytes), page.cut && "only the first part", page.hidden > 0 && "AMC took out keys or passwords"].filter(Boolean).join(" · ");
      api.draw({ pageAt: null, files: [...api.state.files, Object.freeze({ name, bytes, text: page.text, made, page: { asked } })] });
      field()?.focus();
      return "";
    } catch (error) {
      if (api.state.open === of) api.set({ pageAt: { asked, no: error.message, ...(error.data?.detail?.to && { to: error.data.detail.to }) } });
      showPage(api);
      return error.message;
    }
  });
  return undefined;
}

/** Each change of the words. A pasted address of a site that the person named in the settings is read at once. */
export function pageTyped(event, api) {
  showPage(api);
  const view = { ...api.state, task: api.state.chat?.task ?? null }, address = event.inputType === "insertFromPaste" && fits(view) && view.can.pages.available && open(view);
  if (address && byItself(address) && !api.state.pageAt?.reading) read(api, address, address);
}

export const pageActs = {
  pageYes(address, _, api) { read(api, open(api.state) ?? address, address); },
  pageNo(address, _, api) { let_go.add(address); showPage(api); field()?.focus(); },
  async pageAlways(address, _, api) {
    const site = siteOf(address), sites = chosen(SITES) ?? [];
    if (!sites.includes(site)) await keepChoices({ [SITES]: [...sites, site] });
    api.toast(`AMC reads pages of ${site} by itself when you paste them. You change that in Settings.`);
    read(api, address, address);
  },
  pageSwitch(address, _, api) {
    api.ask("Let AMC open pages that people paste?", "Everybody in this workspace can then paste an address into a chat and let AMC read it. The site gets a request from this computer. AMC never opens an address in your own network.",
      html`${btn("Switch it on", { act: "pageSwitchYes", val: address })}${btn("Leave it off", { act: "amc-shut", quiet: true })}`);
  },
  async pageSwitchYes(address, _, api) {
    api.shut();
    await signKept(SWITCH, () => true);
    takeRules(api, await options());
    api.draw({});
    if (api.state.can.pages.available) read(api, address, address);
  }
};
