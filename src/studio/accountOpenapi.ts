/** /api/v1/account in Studio's API description. src/api/accountRouter.ts answers it and docs/COMPANY_NETWORK.md explains it. */
import { AI_COMPANY_IDS } from "../llm/aiCompanies.js";
import { flag, full, list, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (of: { readonly type: string }, description: string) => ({ ...of, type: [of.type, "null"], description });
const company = { ...text, enum: [...AI_COMPANY_IDS] };
const seen = { ...orNull(text, "The digest of the signed file. Send it back with a change. Null when nothing is saved."), pattern: "^[a-f0-9]{64}$" };
const proxy = { ...text, maxLength: 512, description: "Without a name and a password. Empty: no proxy." };
const direct = { ...text, maxLength: 20_000, description: "Addresses that AMC asks without the proxy, one on each line." };
const certificate = { ...orNull(text, "The text of a certificate file. Null takes the saved one out. Leave it out to keep what is there."), maxLength: 1_048_576 };
const network = full({
  proxy: orNull(text, "The saved proxy."), direct: stringList, certificate: { ...orNull({ type: "array" }, "Whose certificates are saved."), items: text }, seen,
  problem: orNull(text, "Why AMC does not use what is saved."),
  shell: { ...orNull({ type: "object" }, "The name in the shell that counts instead of the saved proxy."), properties: { name: text, proxy: orNull(text, "Host and port.") } },
  shellCertificate: { ...flag, description: "NODE_EXTRA_CA_CERTS in the shell names a certificate file. That one counts." },
  now: orNull(text, "Host and port of the proxy that AMC uses now."), waits: { ...flag, description: "What is saved counts from the next start." },
  ais: list(full({ id: company, name: text, here: flag })), addresses: { ...list(full({ name: text, host: text })), description: "What this workspace needs from the network. Always port 443." },
  mac: { ...orNull({ type: "object" }, "The proxy of this Mac. Null on another computer."), properties: { proxy: orNull(text, "Its address."), direct: stringList, script: flag } }
});
const refused = { "400": { description: "VALUE_REFUSED: the error says which value does not fit. Nothing changed." }, "403": { description: "Not an owner who signed in at this computer, or an AI started AMC." } };

export function accountOperations(): Paths {
  return protectedEndpoints("This computer", [
    { method: "GET", path: "/account/network", sessionOnly: true, summary: "Read the way out through the network of a company", data: network },
    { method: "POST", path: "/account/network", sessionOnly: true, nativeIntent: true, summary: "Save and sign the way out through the network of a company",
      description: "The certificates count at once. The proxy counts from the next start. A signed row says who changed it.",
      body: { ...only({ proxy, direct, certificate, seen }), required: ["proxy", "direct", "seen"] }, data: network,
      responses: { ...refused, "409": { description: "SETTINGS_CHANGED: read them again. Other codes come with their reason. Nothing changed." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." } } },
    { method: "POST", path: "/account/network/try", sessionOnly: true, nativeIntent: true, summary: "Ask one AI company whether this way out works",
      description: "One request without a key and without words. Send only ai to try what counts now. Nothing is saved.",
      body: { ...only({ ai: company, proxy, direct, certificate }), required: ["ai"] },
      data: full({ works: flag, words: text, opened: orNull(text, "Says when somebody opens the traffic on the way.") }), responses: refused }
  ]);
}
