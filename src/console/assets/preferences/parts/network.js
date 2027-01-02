// The way out through the network of a company, for people who start AMC without a shell. Only an owner sees more than one line.
import { apiNativeRequest } from "../../api.js";
import { fill, html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { plainErrorText } from "../../plainError.js";
import { close } from "../../self/parts.js";
import { note } from "./note.js";

const PATH = "/api/v1/account/network";
const owns = (me) => me.roles?.includes("OWNER");
const send = (api, path, body) => apiNativeRequest(path, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });

function status(data) {
  if (data === undefined) return "Looking at the way out…";
  if (data === null) return "AMC can show this only at the computer where it runs.";
  if (data.problem) return data.problem;
  const trusts = data.certificate && !data.shellCertificate ? ` AMC trusts the certificate of ${data.certificate.join(", ")}.` : "";
  if (data.shell) return `Your shell names ${data.shell.proxy ? `the proxy ${data.shell.proxy}` : "a proxy that AMC cannot use"} (${data.shell.name}). That one counts.${trusts}`;
  if (data.waits) return `Saved. Close AMC and open it again, then ${data.proxy ? `requests go through ${new URL(data.proxy).host}` : "AMC asks directly"}.${trusts}`;
  return `${data.now ? `Requests go through ${data.now}.` : "AMC asks directly. Change this only when your company has a proxy."}${trusts}`;
}

const form = (data) => html`<form class="y-invite" data-act="network-save"><h2>Company network</h2>
  <p>Ask whoever looks after your network for these. Leave empty what you do not need.</p>
  ${data.shell && html`<p>Your shell names another proxy (${data.shell.name}). That one counts.</p>`}
  <label>Address of the proxy<input id="netProxy" name="proxy" value="${data.proxy ?? ""}" placeholder="http://proxy.example.org:8080" autocomplete="off" spellcheck="false" maxlength="512" autofocus></label>
  ${data.mac && btn("Take it from this Mac", { act: "network-mac" })}
  <label>Addresses without the proxy, one on each line<textarea id="netDirect" name="direct" rows="3" spellcheck="false" placeholder="intranet.example.org">${data.direct.join("\n")}</textarea></label>
  <label>Certificate file of your company<input id="netCertificate" name="certificate" type="file" accept=".pem,.crt,.cer,.der"></label>
  <small>Only when your company looks into encrypted traffic. Whoever runs this certificate may be able to read what AMC sends.</small>
  ${data.certificate && html`<fieldset><label class="y-pick"><input type="checkbox" id="netWithout" name="without"><span>Take out the certificate of ${data.certificate.join(", ")}</span></label></fieldset>`}
  <label>Which AI should AMC ask to try it?<select id="netAi" name="ai">${[...data.ais].sort((a, b) => Number(b.here) - Number(a.here)).map(({ id, name }) =>
    html`<option value="${id}">${name}</option>`)}</select></label>
  <small>The try sends no key and no words, and saves nothing.</small>
  <p id="netResult" role="status"></p>
  <div class="actions">${btn("Try it", { act: "network-try" })}<button type="submit" class="btn go">Save</button>${close("Not now")}</div></form>`;

/** The text of a certificate file. Some companies hand out the short form without letters around it. */
async function certificateText(file) {
  if (file.size > 700_000) throw new Error("This file holds no certificate.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x30) return new TextDecoder().decode(bytes);
  return `-----BEGIN CERTIFICATE-----\n${btoa(Array.from(bytes, (one) => String.fromCharCode(one)).join(""))}\n-----END CERTIFICATE-----`;
}

async function typed(from) {
  const fields = new FormData(from), file = fields.get("certificate");
  return { proxy: fields.get("proxy"), direct: fields.get("direct"),
    ...(file?.size > 0 ? { certificate: await certificateText(file) } : fields.has("without") ? { certificate: null } : {}) };
}

/** What went wrong stands in the form, so that nothing typed is lost. */
async function inForm(work) {
  const say = (content) => { const place = document.getElementById("netResult"); if (place) fill(place, html`${content}`); };
  try { await work(say); } catch (error) { say(plainErrorText(error)); }
}

export const network = {
  id: "network", group: "computer",
  load: async (me) => owns(me) ? apiNativeRequest(PATH) : {},
  lines: (data, { me }) => [{ title: "Company network", text: owns(me) ? status(data) : "Only an owner changes this.", find: "proxy certificate firewall vpn https_proxy pac network",
    control: owns(me) && data && btn("Set it up", { act: "network-open" }) }],
  more: (data) => data?.addresses && html`<div class="pro block"><h3>For the people who look after your network</h3>
    ${data.addresses.length > 0 ? html`<p>AMC needs these addresses for what is set up here.${data.addresses.every(({ port }) => port === 443) && " All of them use port 443."}</p>
      ${table(["What", "Address", "Port"], data.addresses.map(({ name, host, port }) => [name, host, port]))}
      ${btn("Copy the list", { act: "amc-copy", val: data.addresses.map(({ name, host, port }) => `${name}: ${host}, port ${port}`).join("\n"), icon: "copy" })}`
      : html`<p>Nothing here needs the internet yet.</p>`}
    ${cmd("export HTTPS_PROXY=http://proxy.example.org:8080", "For the commands in your terminal. A name in the shell counts first.")}</div>`,
  acts: {
    "network-open": (_, __, api) => api.show(form(api.state.data.network), { label: "Company network", look: "ask" }),
    "network-mac"(_, __, api) {
      const { mac } = api.state.data.network;
      return inForm((say) => {
        if (mac.proxy) {
          document.getElementById("netProxy").value = mac.proxy;
          document.getElementById("netDirect").value = mac.direct.join("\n");
          return say("This is what your Mac uses. Nothing is saved yet.");
        }
        return say(mac.script ? "This Mac gets its proxy from a script at an address. AMC does not load settings from an address. Ask for the name of the proxy and type it in."
          : "This Mac uses no proxy.");
      });
    },
    "network-try": (_, button, api) => inForm(async (say) => {
      say("Trying it…");
      const ai = document.getElementById("netAi").value, { words, opened } = await send(api, `${PATH}/try`, { ai, ...await typed(button.form ?? button.closest("form")) });
      say(opened ? `${words} ${opened}` : words);
    }),
    "network-save": (_, element, api) => inForm(async () => {
      const data = await send(api, PATH, { ...await typed(element), seen: api.state.data.network.seen });
      if (!api.me) return;
      api.shut();
      note(api, "network", data);
      api.toast(data.waits ? "Saved. Close AMC and open it again. Then the proxy counts." : "Saved.", { stay: data.waits });
    })
  }
};
