// Keys for signing: who signs the records here, each key with its public half, and the steps for a second signer.
import { apiGet } from "./api.js";
import { start } from "./look/frame.js";
import { fill, html } from "./look/html.js";
import { render } from "./signing/view.js";
import { renderTrustPage } from "./trust.js";

const escape = (text) => String(text).replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
const card = (title, body) => `<h3>${escape(title)}</h3>${body}`;
const reads = (me) => ["OWNER", "AUDITOR"].some((role) => me.roles?.includes(role));

void start({
  page: "trust", title: "Keys for signing",
  async load({ me }) {
    const sees = reads(me);
    const [status, keys] = await Promise.all([apiGet("/trust/status"), sees ? apiGet("/api/v1/signing-keys").then(({ data }) => data) : null]);
    return { sees, status, keys };
  },
  render,
  acts: {
    "key-save"(fingerprint, _, api) {
      const key = api.state.keys.keys.find((one) => one.fingerprint === fingerprint), name = `amc-key-${fingerprint.slice(0, 16)}.pub`;
      const url = URL.createObjectURL(new Blob([key.publicKey], { type: "application/x-pem-file" }));
      Object.assign(document.createElement("a"), { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      api.toast(`Saved ${name}.`);
    }
  },
  mount(main, api) {
    const more = main.querySelector("#key-details"); // it stands there with a second signer, or when the check failed
    if (!more) return undefined;
    const open = () => {
      const root = more.querySelector("[data-group]");
      if (more.open) renderTrustPage({ root, card, htmlEscape: escape, apiGet: async () => api.state.status }).catch(() => fill(root, html`<p>AMC cannot show this now.</p>`));
    };
    more.addEventListener("toggle", open);
    return () => more.removeEventListener("toggle", open);
  }
});
