// Signing in to the service behind a tool program. The person does that on the page of the service. AMC opens no window, says
// before the link which rights the service names, and waits. The page asks every two seconds how far it is.
import { change, get, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { address, btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { lede } from "./parts.js";

const EVERY = 2000;
const rights = (list) => list.length === 0 ? html`<p>The service does not say here which rights it gives. Read them on its page before you say yes.</p>`
  : html`<p>It asks for these rights:</p><ul class="l-rights">${list.map((one) => html`<li><code>${one}</code></li>`)}</ul>`;

const parts = {
  start: () => html`<p>You sign in on the page of the service, in your browser. AMC does not see your password there.</p>
    <div class="actions">${btn("Sign in", { act: "signIn", go: true })}</div>`,
  name: (sign, add) => html`<form class="l-add" data-act="signTell"><p>${add.id} wants to know which program asks. AMC sends its name and this computer’s return address to <b>${sign.host}</b>, and nothing about you.</p>
    <label class="l-tick"><input type="checkbox" id="sign-tell" required> <span>Allow it</span></label><button type="submit" class="btn go">Go on</button></form>`,
  open: (sign) => html`${sign.more && html`<p><b>You are signed in, and the service wants more rights now.</b> Sign in once more to give them, or stop here.</p>`}
    ${rights(sign.rights)}
    <div class="actions"><a class="btn go" href="${address(sign.address)}" target="_blank" rel="noopener noreferrer"><span>Open the sign-in page of ${sign.host}</span></a>${btn("Stop waiting", { act: "signStop" })}</div>
    <p role="status">AMC waits for up to five minutes. When you are done there, come back to this window.</p>`,
  failed: (sign) => html`<p class="l-result" data-result>${sign.why}</p><div class="actions">${btn("Sign in", { act: "signIn", go: true })}</div>`
};

const SUB = { start: "This service wants to know who you are.", name: "One question before you go there.", open: "Read the rights first. Then sign in on the page of the service.", failed: "That did not work." };
export function signInScreen(add) {
  const home = `./integrations?view=servers${add.saved ? `&name=${encodeURIComponent(add.full)}` : ""}`;
  return html`<a class="l-back" href="${home}">${ico("back")} ${add.saved ? add.id : "Tool programs"}</a>
    ${lede(`Sign in to ${add.id}.`, "", SUB[add.sign.state])}
    ${parts[add.sign.state](add.sign, add)}`;
}

const waits = (add) => add?.step === "sign" && add.sign.state === "open";
/** @param {(api: unknown, more: object) => void} turn the next screen of the same work
 *  @param {(api: unknown, run: () => Promise<void>) => Promise<void>} fresh a look that ended begins again */
export function signInActs(turn, fresh) {
  const draw = (api, more) => api.draw({ add: { ...api.state.add, ...more } });
  /** What Studio says about it, on the page. */
  async function show(api, { state, word, ...more }) {
    const { add } = api.state;
    if (state === "tools") return turn(api, { step: "tools", word, seen: more, marks: {} });
    if (state === "signed-in") {
      const mcp = await get("mcp/servers");
      return api.draw({ view: "servers", open: add.full, mcp, add: undefined, tried: {}, gone: "",
        result: `You are signed in to ${add.id}. ${more.changed ? "Its tools changed since your yes, so look at them again." : "Its tools are the ones that you allowed."}` });
    }
    return draw(api, { step: "sign", word, sign: { state, ...more } });
  }
  const begin = async (api, more) => show(api, await change(api, "mcp/servers/sign-in", { word: api.state.add.word, ...more }));
  const ended = (api, error) => draw(api, { step: "sign", sign: { state: "failed", why: error.message } });
  let asking = false;
  async function ask(api) {
    const { add } = api.state;
    if (asking || !waits(add) || !api.me) return;
    asking = true;
    try {
      const news = await change(api, "mcp/servers/waiting", { word: add.word });
      const same = news.state === "open" && news.address === add.sign.address;
      if (!same && api.state.add?.word === add.word && api.me) await show(api, news);
    } catch (error) {
      // Without an answer it asks again. A sign-in that ended says so.
      if (error.code === "MCP_SIGN_IN_ENDED" && api.me) ended(api, error);
    } finally { asking = false; }
  }
  return {
    begin,
    waitHere(api) {
      const timer = waits(api.state.add) && setInterval(() => void ask(api), EVERY);
      return () => clearInterval(timer);
    },
    acts: writes({
      signIn: (_, __, api) => fresh(api, () => begin(api)),
      signTell: (_, __, api) => fresh(api, () => begin(api, { tell: true })),
      signStop: (_, __, api) => fresh(api, async () => show(api, await change(api, "mcp/servers/waiting", { word: api.state.add.word, stop: true })))
    })
  };
}
