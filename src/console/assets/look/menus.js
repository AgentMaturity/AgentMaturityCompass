// The two menus of the frame: the one behind the picture of the person, and More on a phone.
import { plainCode } from "../plainError.js";
import { show } from "./boxes.js";
import { html } from "./html.js";
import { face, line, seg } from "./kit.js";
import { PLACES, workspaceName } from "./places.js";

const LOOKS = [["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]];
const DETAILS = [["simple", "Simple"], ["pro", "Pro"]];
const choice = (name, act, now, options) => html`<div class="menu-row"><span>${name}</span>${seg(act, now, options, name)}</div>`;

/**
 * AMC has no page that stops every agent at once. An owner can freeze one agent after the other on the page Agents, so
 * the line says that and only an owner sees it. When a page can stop them all, this is the line to change.
 */
const freeze = (me) => me?.roles?.includes("OWNER")
  && line("stopped", "Freeze an agent", { to: "./fleet", text: "On the page Agents, one at a time", cls: "stop" });

export function openPersonMenu(me) {
  const root = document.documentElement.dataset;
  const signedIn = Boolean(me) && me.userId !== "local-demo";
  show(html`<div class="menu-who">${face(me?.username)}<span><strong>${me ? me.username : "You are not signed in"}</strong>${
    me && html`<small>${me.roles.map(plainCode).join(", ")}, ${workspaceName()}</small>`}</span></div>
    ${choice("Look", "amc-look", root.theme ?? "auto", LOOKS)}
    ${choice("Detail", "amc-detail", root.depth ?? "simple", DETAILS)}
    ${line("people", "People and roles", { to: "./users" })}
    ${line("sliders", "Workspace settings", { to: "./settings" })}
    ${line("toolbox", "All tools", { act: "amc-tools" })}
    ${freeze(me)}
    ${signedIn ? line("lock", "Sign out", { act: "amc-out" }) : line("lock", "Sign in", { to: "./login" })}`,
  { label: "You", look: "menu" });
}

export function openMoreMenu(me) {
  show(html`${PLACES.filter((place) => !place.phone).map((place) => line(place.id, place.name, { to: place.to, text: place.text }))}
    ${line("toolbox", "All tools", { act: "amc-tools" })}
    ${freeze(me)}`, { label: "More places", look: "menu" });
}
