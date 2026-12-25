// Open AMC from another computer: the way over SSH, and the own network, which an owner lets in with a password. And the
// port of the page. It all counts from the next start.
import { apiNativeRequest, apiPost } from "../../api.js";
import { fill, html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { plainErrorText } from "../../plainError.js";
import { close } from "../../self/parts.js";
import { note } from "./note.js";

const PATH = "/api/v1/account/network/devices";
const owns = (me) => me.roles?.includes("OWNER");
const list = new Intl.ListFormat("en");
const SHELL = { AMC_BIND: "where AMC listens", AMC_STUDIO_PORT: "the port", AMC_ALLOWED_CIDRS: "who gets in" };

function status(data) {
  if (data === undefined) return "Looking…";
  if (data === null) return "AMC can show this only at the computer where it runs.";
  if (data.problem) return data.problem;
  const who = data.on ? `computers in ${list.format(data.chosen)} may open it too` : "only this computer opens it";
  if (data.waits) return `Saved. Close AMC and open it again, then ${who}, on port ${data.port}.`;
  return data.now.on ? `Computers in ${list.format(data.chosen)} may open AMC too. The way is not encrypted.` : `Only this computer opens AMC, on port ${data.now.port}.`;
}

const form = (data) => html`<form class="y-invite" data-act="devices-save"><h2>Open AMC from another computer</h2>
  ${data.app ? html`<p>The AMC app opens for this computer only. To let your network in, quit the app and type amc in a terminal.</p>` : html`
    <p class="s-note">This opens a door in your network. The way is not encrypted: somebody in the same network could read your password and your chats.
      Use it only in a network that you trust, or use the way over SSH.</p>
    ${(data.networks.length > 0 || data.chosen.length > 0) && html`<fieldset><legend>Who may open AMC beside this computer?</legend>${data.networks.map(({ cidr, address }) => html`<label class="y-pick"><input type="checkbox" name="network" value="${cidr}"${data.chosen.includes(cidr) && html` checked`}>
      <span>${cidr}, ${data.networks.length === 1 ? "the" : "a"} network of this computer<small>This computer is ${address} there.</small></span></label>`)}
    ${data.chosen.filter((cidr) => !data.networks.some((one) => one.cidr === cidr)).map((cidr) => html`<label class="y-pick"><input type="checkbox" name="network" value="${cidr}" checked>
      <span>${cidr}<small>This computer is not in this network now.</small></span></label>`)}</fieldset>`}
    <p>${data.networks.length === 0 ? "AMC sees no network of its own here now." : "Without a tick only this computer opens AMC."}</p>`}
  <label>Port of the page<input id="devPort" name="port" type="number" min="1024" max="65535" step="1" value="${data.port}" required></label>
  ${data.shell.map((name) => html`<small>Your shell sets ${SHELL[name]} (${name}). That one counts.</small>`)}
  <label>Your password<input id="devPassword" name="password" type="password" autocomplete="current-password" maxlength="1024" required></label>
  <p id="devResult" class="y-wrong" role="alert"></p>
  <div class="actions"><button type="submit" class="btn go">Save</button>${close("Not now")}</div></form>`;

/** The addresses for the other computer. They work only while the network is let in. */
const addresses = ({ networks, chosen, now }) => networks.filter(({ cidr }) => chosen.includes(cidr)).map(({ address }) => `http://${address}:${now.port}/console/login`);

export const devices = {
  id: "devices", group: "computer",
  load: async (me) => owns(me) ? apiNativeRequest(PATH) : {},
  lines: (data, { me }) => [{ title: "Open AMC from another computer", pro: true, text: owns(me) ? status(data) : "Only an owner changes this.",
    find: "remote ssh lan network port device pairing phone laptop server tunnel 3212", control: owns(me) && data && btn("Change it", { act: "devices-open" }) }],
  more: (data) => data?.now && html`<div class="pro block"><h3>From another computer</h3>
    <p>The way over SSH is encrypted and opens no door. Type this on the computer in front of you, with your name and the name of this computer.
      Then open this page there, with the same address as here.</p>
    ${cmd(`ssh -L ${data.now.port}:127.0.0.1:${data.now.port} you@server`, "This computer has to allow SSH.")}
    ${data.now.on && !data.waits && html`${addresses(data).map((address) => html`<p>In your network: <code>${address}</code> ${btn("Copy", { act: "amc-copy", val: address, icon: "copy" })}</p>`)}
      ${data.now.pairing && html`<p>Each new device needs a code once. ${btn("Make a code for a new device", { act: "devices-code" })}</p>`}
      <p>The page is made for a computer. A phone may show it, but it is not made for that yet.</p>`}</div>`,
  acts: {
    "devices-open": (_, __, api) => api.show(form(api.state.data.devices), { label: "Open AMC from another computer", look: "ask" }),
    async "devices-save"(_, element, api) {
      const say = (words) => { const place = element.querySelector("#devResult"); if (place) fill(place, html`${words}`); };
      const fields = new FormData(element);
      say("");
      try {
        const data = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
          body: { networks: fields.getAll("network"), port: Number(fields.get("port")), seen: api.state.data.devices.seen, password: fields.get("password") } });
        if (!api.me) return;
        api.shut();
        note(api, "devices", data);
        api.toast("Saved. Close AMC and open it again. Then it counts.", { stay: true });
      } catch (error) {
        say(plainErrorText(error));
        const field = element.querySelector(error.code === "PASSWORD_WRONG" ? "#devPassword" : "#devPort");
        if (error.code === "PASSWORD_WRONG") field.value = "";
        field.focus();
      }
    },
    async "devices-code"(_, __, api) {
      try {
        const { mode, code, expiresTs } = await apiPost("/pair/create", { ttlSeconds: 600 });
        if (mode !== "LAN_LOGIN" || !/^\d{8,10}$/.test(code)) throw new Error("AMC could not make a code. Try again.");
        api.ask("A code for a new device", html`Keep it private. On the other computer, open the address of this page, choose Advanced: pairing code and type
          <strong>${code}</strong>. It works once, until ${new Date(expiresTs).toLocaleTimeString("en", { timeStyle: "short" })}.`, close("Done"));
      } catch (error) { api.toast(plainErrorText(error), { stay: true }); }
    }
  }
};
