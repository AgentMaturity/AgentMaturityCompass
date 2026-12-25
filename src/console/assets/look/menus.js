import { accountName } from "../login/facts.js";
// The two menus of the frame: the one behind the picture of the person, and More on a phone.
import { canLock } from "../api.js";
import { plainCode } from "../plainError.js";
import { themeChoice } from "../shell.js";
import { show } from "./boxes.js";
import { html } from "./html.js";
import { ico } from "./icons.js";
import { face, line, seg, shownAs } from "./kit.js";
import { guideFor } from "./pageGuide.js";
import { PLACES, workspaceName } from "./places.js";

const LOOKS = [["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]];
const DETAILS = [["simple", "Simple"], ["pro", "Pro"]];
const choice = (name, act, now, options) => html`<div class="menu-row"><span>${name}</span>${seg(act, now, options, name)}</div>`;

const freeze = (me) => me?.roles?.includes("OWNER")
  && line("stopped", "Stop every agent", { to: "./stop-all", cls: "stop" });

/** The choice on which each of the two switches of the menu stands, as the page shows it now. */
export function choicesNow() {
  const root = document.documentElement.dataset;
  return { "amc-look": themeChoice(root), "amc-detail": root.depth ?? "simple" };
}

export function openPersonMenu(me) {
  const now = choicesNow(), own = shownAs(me);
  show(html`<div class="menu-who">${face(me?.thisComputer ? "" : me?.username, 40, own)}<span><strong dir="auto">${own.name ?? (me ? accountName(me) : "You are not signed in")}</strong>${
    me && html`<small>${own.name && `${me.username}, `}${me.roles.map(plainCode).join(", ")}, ${workspaceName()}</small>`}</span></div>
    ${choice("Look", "amc-look", now["amc-look"], LOOKS)}
    ${choice("Detail", "amc-detail", now["amc-detail"], DETAILS)}
    ${line("person", "Your profile", { to: "./profile" })}
    ${line("memory", "About you", { to: "./about-you" })}
    ${line("edit", "Skills", { to: "./skills" })}
    ${line("folder", "Bring your things", { to: "./bring" })}
    ${line("people", "People and roles", { to: "./users" })}
    ${line("list", "House rules", { to: "./house-rules" })}
    ${line("folder", "Folders", { to: "./folders" })}
    ${line("sliders", "Settings", { to: "./settings" })}
    ${line("toolbox", "All tools", { to: "./toolbox" })}
    <a href="${guideFor(document.body.dataset.page)}" target="_blank" rel="noreferrer">${ico("book")}<span><strong>Guide to this page</strong></span></a>
    ${me?.userId === "local-demo" && html`${line("agents", "Check my agent", { to: "./agent?agent=default" })}
      ${line("list", "How AMC works", { to: "./home?guide=1" })}`}
    ${freeze(me)}
    ${me?.userId === "local-demo" ? line("connections", "Use AMC for real", { act: "amc-real" })
      : me ? html`${(canLock(me) || me.thisComputer) && line("lock", "Lock AMC", { act: "amc-lock" })}${line("back", "Sign out", { act: "amc-out" })}` : line("lock", "Sign in", { to: "./login" })}`,
  { label: "You", look: "menu" });
}

export function openMoreMenu(me) {
  show(html`${PLACES.filter((place) => !place.phone).map((place) => line(place.id, place.name, { to: place.to, text: place.text }))}
    ${line("toolbox", "All tools", { act: "amc-tools" })}
    ${freeze(me)}`, { label: "More places", look: "menu" });
}
