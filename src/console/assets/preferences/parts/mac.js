// The choices of the Mac app: how it starts and stops, and its place on the screen. The app keeps them and AMC never sees them, so
// the page asks the app itself (scripts/desktop/StudioChoices.h). A browser has no such app, and the part stays empty there.
import { html } from "../../look/html.js";
import { seg } from "../../look/kit.js";
import { macApp } from "../../look/parts/account.js";
import { note } from "./note.js";

/** Without a body the app says what counts now. With a name and a value it changes that one first. A refusal is an error with its words. */
const ask = (body = {}) => globalThis.webkit.messageHandlers.amcMac.postMessage(body);

const LINES = [
  { name: "start.at-login", title: "Start AMC with this Mac", text: "AMC opens when you sign in to this Mac. macOS may ask you to allow it.", find: "login item open automatically autostart launch" },
  { name: "start.on-quit", title: "When you quit AMC", text: "AMC can stop, or go on without its window. It still asks before it stops an agent at work.", find: "close exit background server ask",
    values: [["ask", "Ask me"], ["stop", "Always stop"], ["keep", "Keep it running"]] },
  { name: "computer.keep-awake", title: "Keep this Mac awake", text: "While the app is open, this Mac does not go to sleep as long as an agent works. It still sleeps when you close the lid.", find: "sleep caffeinate power battery", pro: true },
  { name: "window.menu-bar", title: "Show AMC in the menu bar", text: "At the top of the screen AMC says who works and what waits for you.", find: "icon status tray", pro: true },
  { name: "window.on-top", title: "Keep the window on top", text: "The AMC window stays in front of other programs.", find: "float front always", pro: true }
];
const words = { off: "Off", on: "On" };

function control({ name, title, values }, now) {
  if (values) return seg("mac-choose", `${name}=${now[name]}`, values.map(([value, text]) => [`${name}=${value}`, text]), title);
  const on = now[name] === "on";
  return html`<button type="button" class="s-sw" role="switch" data-act="mac-choose" data-val="${name}" aria-checked="${String(on)}" aria-label="${title}"><i></i>${on ? "On" : "Off"}</button>`;
}
const drawn = (now, pro) => LINES.filter((line) => Boolean(line.pro) === pro).map((line) => ({ ...line, control: control(line, now) }));

export const mac = {
  id: "mac", group: "computer",
  load: async () => macApp() ? ask().then((now) => ({ now }), () => ({ now: null })) : {},
  // The search finds every line. Else the lines for Pro stand in `more`.
  lines(data, s) {
    if (!macApp() || data === undefined) return [];
    if (!data?.now) return [{ title: "The AMC app", text: "The app did not say how it is set. Look in the menu AMC, This Mac.", find: "mac app window menu bar start quit sleep" }];
    return [...drawn(data.now, false), ...s.typed ? drawn(data.now, true) : []];
  },
  more: (data) => macApp() && data?.now && html`<div class="pro"><ul class="y-lines">${drawn(data.now, true).map(({ title, text, control: does }) =>
      html`<li><h3>${title}</h3><p>${text}</p>${does}</li>`)}</ul></div>
    <p class="s-where">The Mac can also tell you when an answer is ready. Look under Sounds and messages.</p>`,
  acts: {
    async "mac-choose"(val, pressed, api) {
      // A switch keeps one name in both states, so the page finds it again after it is drawn anew and the keyboard stays there.
      const [name, value = pressed.getAttribute("aria-checked") === "true" ? "off" : "on"] = val.split("="), line = LINES.find((one) => one.name === name);
      try {
        note(api, "mac", { now: await ask({ name, value }) });
        api.say(`${line.title}: ${line.values?.find(([one]) => one === value)[1] ?? words[value]}.`);
      } catch (error) {
        const now = await ask().catch(() => null);
        if (now) note(api, "mac", { now });
        api.toast(error?.message || "The app did not change this.", { stay: true });
      }
    }
  }
};
