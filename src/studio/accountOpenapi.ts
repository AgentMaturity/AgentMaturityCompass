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
  ais: list(full({ id: company, name: text, here: flag })), addresses: { ...list(full({ name: text, host: text, port: { type: "integer" } })), description: "What this workspace needs from the network. An address on this computer is not on it." },
  mac: { ...orNull({ type: "object" }, "The proxy of this Mac. Null on another computer."), properties: { proxy: orNull(text, "Its address."), direct: stringList, script: flag } }
});
const cidrs = { ...stringList, description: "For example 192.168.1.0/24. Only networks of this computer. None: this computer only." };
const port = { type: "integer", description: "The port of the page, 1024 to 65535." };
const devices = full({
  networks: { ...list(full({ cidr: text, address: text })), description: "The networks of this computer, with its own address in each." }, chosen: cidrs, on: flag, port, seen,
  problem: orNull(text, "Why AMC does not use what is saved."), now: full({ on: flag, pairing: { ...flag, description: "Another computer needs a pairing code." }, port }),
  waits: { ...flag, description: "What is saved counts from the next start." }, shell: { ...stringList, description: "Names in the shell that count instead." },
  app: { ...flag, description: "The AMC app. It opens for its own computer only." }
});
const organisationLine = { ...orNull({ type: "object" }, "The line of the organisation and whom to ask. Plain text, never a link."), properties: { text, contact: orNull(text, "Whom to ask.") } };
const draftFields = { policyId: text, sequence: { type: "integer", minimum: 1 }, expiresAt: { ...text, description: "Left out: no end." }, floor: { type: "object", additionalProperties: true, description: "The rules as docs/MANAGED_POLICY.md names them." } };
const draft = { ...only(draftFields), required: ["policyId", "sequence", "floor"] };
const named = list(full({ id: text, words: text })), floorState = { ...text, enum: ["none", "active", "refused"] };
const draftRefused = { "400": { description: "The error says which entry does not fit. Nothing was saved." }, "403": { description: "Not an owner who signed in at this computer, or AMC only reads here." } };
const signInRuleFields = { hours: { type: "integer", enum: [1, 8, 24, 168, 720], description: "Nobody stays signed in longer than so many hours. Without a rule: 8. A shorter time also ends older sign-ins at once." }, secondStep: { type: "boolean", description: "Everybody needs a second step, not only owners." } };
const signInRules = full(signInRuleFields);
const moment = { type: "integer", description: "Milliseconds since 1970." };
const accountTimes = full({ username: text, roles: { ...stringList, description: "The own roles, without the lent ones." }, endsTs: orNull(moment, "Null: no end."), lent: orNull({ type: "object" }, "The lent roles, until when, and for whom.") });
const timesRefused = { "400": { description: "The day is not within a year, or the role cannot be lent. Nothing was saved." }, "403": { description: "Not an owner who signed in with a password. Nothing changed." }, "404": { description: "No such account. Nothing was saved." }, "409": { description: "OWNER_REMAINS, RIGHT_THERE, ANSWERS_ALREADY or ACCOUNT_ENDED: the error says it. Nothing was saved." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." } };
const refused = { "400": { description: "VALUE_REFUSED: the error says which value does not fit. Nothing changed." }, "403": { description: "Not an owner who signed in at this computer, or an AI started AMC." } };

export function accountOperations(): Paths {
  return { ...protectedEndpoints("This computer", [
    { method: "GET", path: "/account/network", sessionOnly: true, summary: "Read the way out through the network of a company", data: network },
    { method: "POST", path: "/account/network", sessionOnly: true, nativeIntent: true, summary: "Save and sign the way out through the network of a company",
      description: "The certificates count at once. The proxy counts from the next start. A signed row says who changed it.",
      body: { ...only({ proxy, direct, certificate, seen }), required: ["proxy", "direct", "seen"] }, data: network,
      responses: { ...refused, "409": { description: "SETTINGS_CHANGED: read them again. Other codes come with their reason. Nothing changed." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." } } },
    { method: "POST", path: "/account/network/try", sessionOnly: true, nativeIntent: true, summary: "Ask one AI company whether this way out works",
      description: "One request without a key and without words. Send only ai to try what counts now. Nothing is saved.",
      body: { ...only({ ai: company, proxy, direct, certificate }), required: ["ai"] },
      data: full({ works: flag, words: text, opened: orNull(text, "Says when somebody opens the traffic on the way.") }), responses: refused },
    { method: "GET", path: "/account/network/devices", sessionOnly: true, summary: "Read who may open AMC from another computer, and on which port", data: devices },
    { method: "POST", path: "/account/network/devices", sessionOnly: true, nativeIntent: true, summary: "Let the own network in, or shut it out, and choose the port",
      description: "Counts from the next start. The way is not encrypted. A signed row says who decided, which networks, which port, and whether it is on.",
      body: { ...only({ networks: cidrs, port, seen, password: { ...text, description: "The password of the owner who decides." } }), required: ["networks", "port", "seen", "password"] }, data: devices,
      responses: { ...refused, "409": { description: "SETTINGS_CHANGED: read it again. PORT_IN_USE: another program has this port. Nothing changed." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." }, "429": { description: "TOO_MANY_TRIES. Nothing changed." } } },
    { method: "GET", path: "/account/organisation", sessionOnly: true, summary: "Read the rules of the organisation on this computer in plain sentences",
      data: full({ state: { ...text, enum: ["none", "active", "refused"] }, problem: orNull(text, "What to do when AMC cannot use the rules."), message: organisationLine,
        text: { ...flag, description: "The organisation has a text for every AI. GET /instructions gives its words." },
        rules: list(full({ setting: text, words: text, note: orNull(text, "What the rule rests on.") })),
        policy: { ...orNull({ type: "object" }, "Which rules, from when to when, and the keys that signed them."), properties: { label: text, issuedAt: text, expiresAt: orNull(text, "Null: no end."), signers: stringList } } }) },
    { method: "GET", path: "/account/organisation/draft", sessionOnly: true, summary: "Read what a draft of rules for an organisation can begin with",
      data: full({ draft, state: floorState, tools: list(full({ name: text, words: text })), kinds: named, signs: named, levels: named, ais: list(full({ name: text, entries: list(full({ provider: text, origins: stringList })) })),
        servers: list(full({ name: text, entry: { type: "object", additionalProperties: true } })), left: { ...stringList, description: "Saved tool servers that are not offered, because there may be a key in their address or command." }, settings: list(full({ id: text, title: text, group: text, control: { type: "object", additionalProperties: true } })) }) },
    { method: "POST", path: "/account/organisation/draft", sessionOnly: true, nativeIntent: true, summary: "Read what a draft of rules for an organisation says and would change here",
      description: "AMC checks the draft and answers. It saves and signs nothing, and it never writes into the folder of the organisation.",
      body: draft, data: full({ policy: { type: "object", additionalProperties: true, description: "The file for `amc managed sign`." }, state: floorState, warnings: stringList,
        rules: list(full({ setting: text, words: text, note: orNull(text, "What the rule rests on."), is: { ...text, enum: ["new", "changed", "same"] } })), gone: list(full({ setting: text, words: text })),
        changes: { ...stringList, description: "What would be different on this computer." } }), responses: draftRefused },
    { method: "POST", path: "/account/organisation/draft/open", sessionOnly: true, nativeIntent: true, summary: "Go on with a file of rules for an organisation",
      description: "Takes a draft or a signed file and gives its rules back. It does not check the signature, because a draft counts for nothing.",
      body: full({ text: { ...text, maxLength: 1_000_000 } }), data: full({ draft }), responses: draftRefused }
  ]), ...protectedEndpoints("Your account", [
    { method: "POST", path: "/account/second-step", sessionOnly: true, nativeIntent: true, summary: "Link a phone as a second step",
      description: "Checks the password again and puts the check of the sign-in page in front of this browser. GET and POST /auth/owner-check do the rest: the picture, the six numbers and the recovery codes.",
      body: { type: "object", additionalProperties: false, properties: { password: { type: "string", writeOnly: true } } }, data: full({ check: { type: "boolean" } }),
      responses: { "403": { description: "The password is wrong, or it would cross the network without encryption. Nothing changed." }, "409": { description: "There is a second step already. Nothing changed." }, "423": { description: "VAULT_LOCKED. Nothing changed." }, "429": { description: "TOO_MANY_TRIES. Wait before trying again." } } },
    { method: "POST", path: "/account/second-step/off", sessionOnly: true, nativeIntent: true, summary: "Take the second step off somebody else",
      description: "For a person who lost the phone and the recovery codes. An owner types the six numbers from the own phone. The person and the other owners read about it, and a signed row says who did it.",
      body: full({ username: { type: "string" }, oneTimeCode: { type: "string", writeOnly: true } }), data: full({ username: { type: "string" } }),
      responses: { "403": { description: "Not an owner, or CODE_WRONG. Nothing changed." }, "404": { description: "No such account. Nothing changed." }, "409": { description: "An owner always needs a second step. Nothing changed." }, "429": { description: "TOO_MANY_TRIES. Wait before trying again." } } },
    { method: "GET", path: "/account/sign-in-rules", sessionOnly: true, summary: "Read the rules for signing in", data: signInRules },
    { method: "POST", path: "/account/sign-in-rules", sessionOnly: true, nativeIntent: true, summary: "Change the rules for signing in",
      description: "They stand in the signed list of accounts and count from the next sign-in with a password. An AMC of an older version drops them when it saves the list. A signed row says who changed them.",
      body: { type: "object", additionalProperties: false, properties: signInRuleFields }, data: signInRules, responses: { "403": { description: "Not an owner who signed in with a password. Nothing changed." }, "409": { description: "The accounts changed meanwhile, or OWN_PHONE_FIRST: this owner has no linked phone. Nothing changed." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." } } },
    { method: "POST", path: "/account/ends", sessionOnly: true, nativeIntent: true, summary: "Choose the day an account ends",
      description: "From that moment the account counts as switched off and its open sign-ins stop. Null takes the end away. An AMC of an older version drops the end when it saves the list of accounts. A signed row says who chose it.",
      body: full({ username: text, endsTs: orNull(moment, "The last moment, within a year.") }), data: accountTimes, responses: timesRefused },
    { method: "POST", path: "/account/lent", sessionOnly: true, nativeIntent: true, summary: "Let somebody answer for a person who is away",
      description: "The person gets the roles until that moment, uses them under their own name and signs in again. Send username and end: true to take them back.",
      body: { ...only({ username: text, roles: { ...list({ ...text, enum: ["APPROVER", "AUDITOR", "OPERATOR"] }), description: "Never the role of an owner." }, untilTs: moment, for: { ...text, description: "Who is away." }, end: { type: "boolean", enum: [true] } }), required: ["username"] },
      data: accountTimes, responses: timesRefused },
    { method: "POST", path: "/account/name-for-signatures", sessionOnly: true, nativeIntent: true, summary: "Correct the name that somebody puts on signatures",
      description: "An owner types the six numbers from the own phone. Signatures that are there already keep the name they have. A signed row keeps the old name and the new one.",
      body: full({ username: text, fullName: { ...text, minLength: 1, maxLength: 256 }, oneTimeCode: { ...text, writeOnly: true } }), data: full({ username: text, fullName: text }),
      responses: { "400": { description: "The name has hidden marks or is the name of a role. Nothing was saved." }, "403": { description: "Not an owner who signed in with a password, or CODE_WRONG. Nothing was saved." }, "404": { description: "No such account. Nothing was saved." }, "409": { description: "NO_NAME_YET, SAME_NAME, or somebody else has this name. Nothing was saved." }, "423": { description: "VAULT_LOCKED: AMC cannot sign now. Unlock its key store, then try again." }, "429": { description: "TOO_MANY_TRIES. Wait before trying again." } } },
    { method: "POST", path: "/account/password", sessionOnly: true, nativeIntent: true, summary: "Change your own password",
      description: "Ends every sign-in of the account and gives this window a new one. An owner who linked a phone sends its six numbers too. A signed row says that the password changed, never the password.",
      body: { ...only({ password: { ...text, description: "The password you have now." }, newPassword: { ...text, minLength: 12 }, oneTimeCode: text }), required: ["password", "newPassword"] },
      data: full({ signedIn: { ...flag, description: "False: the password is saved. Sign in again with it." } }),
      responses: { "400": { description: "PASSWORD_SAME or PASSWORD_WEAK. Nothing changed." }, "403": { description: "PASSWORD_WRONG, CODE_WRONG, or PASSWORD_NOT_PRIVATE when the way to AMC is not encrypted. Nothing changed." },
        "409": { description: "HOST_ACCOUNT: on a shared host the login belongs to the host. Without a code: the accounts changed meanwhile. Nothing changed." }, "429": { description: "TOO_MANY_TRIES. Nothing changed." } } }
  ]) };
}
