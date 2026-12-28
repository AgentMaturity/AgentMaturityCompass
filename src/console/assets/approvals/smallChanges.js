// "Small changes without a question": what it means, in the same words in Chat and in House rules, and the tick of an owner.
import { apiNativeRequest, getCurrentUser } from "../api.js";
import { when } from "./facts.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

const PATH = "/api/v1/approvals/standing";
const post = (path, body) => apiNativeRequest(PATH + path, { method: "POST", body, nativeCsrfToken: getCurrentUser()?.nativeCsrfToken });

export const STILL_ASKS = "Commands, sending, deleting and moving still ask. So do files that decide what programs start, such as package.json.";

/** An owner reads this once for each folder. `chat`: the words in the chat itself, where the yes comes with it. */
export const ownerWords = (id, chat, asks = STILL_ASKS) => html`<p>${chat ? "From now on the AI changes files without asking you, in this chat."
    : "A person can then let the AI change files in this folder without a question, for one chat at a time."} ${asks}</p>
  <p>If ${chat ? "you" : "that person"} also allowed a command for ${chat ? "this" : "the"} chat, the AI can change a test and run it without asking.
    It ends with the chat, after 8 hours, or when ${chat ? "you press" : "somebody presses"} “Ask me again”. A text from the web can end it sooner. Every change stays in the record.
    “Put my files back” in the menu of the chat brings back what the files held before.</p>
  <label class="y-warning">People may do this in this folder.
    <span><input required type="checkbox" id="${id}" name="weaker"> Yes, make it weaker</span></label>`;

/** null: AMC could not read it. `never`: why nobody can allow it in this folder. */
export const readSmallChanges = () => apiNativeRequest(PATH).then(({ smallChanges, noSmallChanges }) => ({ given: smallChanges ?? null, never: noSmallChanges })).catch(() => null);

/** The part in House rules. `edits`: an owner who may change rules here. */
export function smallChangesPart(small, edits) {
  const given = small?.given, end = given && edits && btn("End it", { act: "endSmall", val: given.id });
  return html`<section class="block" id="small-changes"><h2>Small changes without a question</h2>
    ${!small ? html`<p>AMC cannot read this now. Open this page again.</p>`
    : small.never ? html`<p>${small.never}</p>${end}`
    : given ? html`<p>People can say “Yes, and all small changes in this chat” here. Allowed by ${given.givenBy}, ${when(Date.parse(given.from), Date.now())}. ${STILL_ASKS}</p>
      ${end}`
    : edits ? html`<p>AMC asks before each change.</p><details id="allow-small"><summary>Let people allow small changes for a chat</summary>
        <form class="y-invite" data-act="allowSmall">${ownerWords("small-weaker", false)}<div class="actions"><button type="submit" class="btn">Allow it in this folder</button></div></form></details>`
      : html`<p>AMC asks before each change. An owner can allow this here.</p>`}</section>`;
}

/** Both give the sentence for the page. A refusal goes to the caller. */
export async function allowSmall(form) {
  if (!form.elements.weaker.checked) return "";
  await post("/small-changes", { weaker: true });
  return "People can now allow small changes for a chat in this folder.";
}
export async function endSmall(id) {
  const { signed } = await post(`/${encodeURIComponent(id)}/end`, {});
  return "AMC asks before each change again, in every chat." + (signed ? "" : " It could not sign the end, so the record holds it without a signature.");
}
