// A newer AMC, for an owner who wants to hear of it (the setting news.version). The line stands only where a person begins,
// on Home and over a new chat. The question does not come on the first day. AMC looks for the number at most once in seven
// days (src/computer/newerVersion.ts), only after a yes, and it installs nothing.
import { apiNativeRequest, keepChoices } from "../api.js";
import { chosen } from "../choices.js";
import { owner } from "../self/facts.js";
import { store } from "../shell.js";
import { html } from "./html.js";
import { btn } from "./kit.js";

const KEY = "amc-newer", DAY = 86_400_000;
/** What this browser keeps: since when it could have asked, and the number whose line the person closed. */
function kept() {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; }
}
const keep = (more) => store(KEY, JSON.stringify({ ...kept(), ...more }));

/** What AMC knows of a newer one, or null. For somebody who chose the look, AMC asks for the number first when seven days have gone by. */
export const weeklyNews = (me) => apiNativeRequest("/api/v1/computer/newer", { method: "POST", nativeCsrfToken: me.nativeCsrfToken, body: { weekly: true } }).catch(() => null);

const away = () => document.getElementById("newer")?.remove();
function line(words, buttons) {
  away();
  document.querySelector(".page")?.insertAdjacentHTML("beforebegin",
    String(html`<aside id="newer" class="demo-strip" aria-label="A newer version"><span>${words}</span>${buttons}</aside>`));
}

/** frame.js calls it once for each page. No page waits for it. */
export async function startNewer(me) {
  const { page } = document.body.dataset, choice = chosen("news.version");
  if (!owner(me) || choice === "never" || !(page === "home" || page === "chat" && !location.search)) return;
  if (choice === "weekly") {
    const news = await weeklyNews(me);
    if (!news?.newer || news.newest === kept().closed) return;
    return line(`AMC ${news.newest} is out. You have ${news.here}.`,
      [btn("See how to get it", { to: "./settings#computer" }), btn("Close", { act: "amc-newer-close", val: news.newest, quiet: true })]);
  }
  const { since } = kept();
  if (!since) keep({ since: Date.now() });
  else if (Date.now() - since > DAY) line("Shall AMC look once a week for a newer version? It says nothing about this computer, and it installs nothing.",
    [btn("Yes", { act: "amc-newer", val: "weekly" }), btn("No", { act: "amc-newer", val: "never", quiet: true })]);
}

export const newerActs = {
  async "amc-newer"(value, _, api) {
    await keepChoices({ "news.version": value });
    away();
    api.toast(`${value === "weekly" ? "AMC looks once a week from now on." : "AMC does not look by itself."} You can change this in Settings, under This computer.`);
    if (value === "weekly") void startNewer(api.me);
  },
  "amc-newer-close"(value) {
    keep({ closed: value });
    away();
  }
};
