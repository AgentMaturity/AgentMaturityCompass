// "Change how you are shown": the name AMC greets you with, your letters and a colour. They are settings of the account
// (src/settings/register/account.ts). Only the pages of the person read them.
import { getCurrentUser, keepChoices } from "../api.js";
import { fill, html } from "../look/html.js";
import { face, shownAs } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";
import { close } from "../self/parts.js";

const COLOURS = [["", "From your name"], ["green", "Green"], ["blue", "Blue"], ["violet", "Violet"], ["pink", "Pink"], ["orange", "Orange"], ["yellow", "Yellow"]];

function form(me) {
  const own = shownAs(me), saved = me.settings ?? {};
  return html`<form class="y-invite" data-act="shown-save"><h2>Change how you are shown</h2>
    <p>Only you see this. In People, in approvals and in all records your name for signing in stays: ${me.username}.</p>
    <label>AMC calls you<input id="shownName" name="name" maxlength="40" autocomplete="nickname" dir="auto" value="${own.name ?? ""}" placeholder="${me.username}" autofocus></label>
    <label>One or two letters for your round sign at the top<input id="shownLetters" name="letters" maxlength="2" autocomplete="off" dir="auto" value="${saved["account.letters"] ?? ""}"></label>
    <fieldset><legend>Colour of your sign</legend><div class="y-colours">${COLOURS.map(([id, name]) => html`
    <label class="y-pick"><input type="radio" name="colour" value="${id}" ${id === (own.colour ?? "") && html`checked`}>${face(me.username, 32, { letters: own.letters, colour: id })}<span>${name}</span></label>`)}</div></fieldset>
    <p id="shownResult" class="y-wrong" role="alert"></p>
    <div class="actions"><button type="submit" class="btn go">Save it</button>${close("Not now")}</div></form>`;
}

export const shownActs = {
  "shown-open": (_, __, api) => api.show(form(api.me), { label: "Change how you are shown", look: "ask" }),
  async "shown-save"(_, element, api) {
    const { name, letters, colour } = Object.fromEntries(new FormData(element)), result = element.querySelector("#shownResult");
    fill(result, html``);
    try {
      await keepChoices({ "account.shown-name": name.trim() || null, "account.letters": letters.trim() || null, "account.colour": colour || null });
    } catch (error) {
      if (!api.state.signedOut) fill(result, html`${plainErrorText(error)}`);
      return;
    }
    api.shut();
    api.draw({ me: getCurrentUser(), message: "Saved. AMC shows you like this from now on." });
  }
};
