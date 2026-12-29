import { controlPaths, type Control } from "./controlOpenapi.js";
import { flag, integer, object, text, type Paths } from "./protectedOpenapi.js";

const secret = { ...text, format: "password", writeOnly: true, minLength: 1 };
const challengeView = {
  oneOf: [
    { type: "object", maxProperties: 0 },
    object({ step: { ...text, enum: ["code", "link"] }, username: text }, ["step", "username"]),
    object({ step: { const: "enroll" }, username: text, manualKey: { ...text, readOnly: true },
      qr: { type: "array", items: { ...text, pattern: "^[01]+$" } },
      recoveryCodes: { type: "array", minItems: 8, maxItems: 8, items: text }
    }, ["step", "username", "manualKey", "qr", "recoveryCodes"])
  ]
};
const compact = "These legacy SAML-named URLs use AMC's compact exchange. The response carries base64-encoded signed JSON. Standard SAML XML assertions are unsupported.";
const credentials = object({ username: text, password: secret, oneTimeCode: secret }, ["username", "password"]);
const proof = { ...object({ ownerSetup: secret, oneTimeCode: secret, recoveryCode: secret }),
  oneOf: [{ required: ["ownerSetup"] }, { required: ["oneTimeCode"] }, { required: ["recoveryCode"] }] };
const refused = { "400": { description: "A required field is missing or the sign-in request is invalid." },
  "401": { description: "Sign-in failed or the pending check expired." },
  "403": { description: "Use the sign-in page for this workspace or ask the administrator about access." },
  "503": { description: "The identity settings could not be verified." } };
const loginResponses = { ...refused,
  "202": { description: "Sign-in is incomplete. Keep the temporary browser cookie and follow the next owner check.",
    content: { "application/json": { schema: object({ check: { ...flag, enum: [true] } }, ["check"]) } } },
  "409": { description: "The sign-in changed before it could finish. Sign in again." },
  "429": { description: "Too many attempts. Wait before trying again." } };

function passwordFlow(host: boolean): Control[] {
  const prefix = host ? "/host/api" : "";
  const challenge = host ? "/host/api/owner-check" : "/auth/owner-check";
  const where = host ? "the host" : "Studio";
  const login = (path: string): Control => ({ method: "POST", path, summary: "Sign in to " + where,
    access: "public", description: "A 200 response establishes the browser session. A 202 response requires another step on the same device.",
    body: credentials, data: object({ ok: flag, user: object({}) }), responses: loginResponses });
  const logout = (path: string): Control => ({ method: "POST", path, summary: "Sign out of " + where,
    access: host ? "host" : "session", data: object({ ok: flag, ended: integer, chatGPTRevoked: flag }, ["ok"]),
    ...(!host && { bodyOptional: true, body: { oneOf: [{ type: "object", maxProperties: 0 },
      object({ id: text }, ["id"]), object({ everywhere: { const: true } }, ["everywhere"])] },
      responses: { "404": { description: "No such sign-in." } } }) });
  return [
    ...(!host ? [{ method: "GET", path: "/auth/sessions", access: "session", summary: "List your live sign-ins",
      description: "here: true marks the one of this request. browser, system and place are words for reading. A sign-in without a known browser has none of them.",
      data: { type: "array", items: object({ id: text, since: integer, until: integer, here: flag, browser: text, system: text, place: text }, ["id", "since", "until", "here"]) } } satisfies Control] : []),
    ...(!host ? [
      { method: "POST", path: "/auth/lock", access: "session", summary: "Lock this browser", data: object({ ok: flag }),
        description: "Until the password is typed again, every request of this sign-in gets 401 with the code LOCKED. Chats and handed-over work go on.",
        responses: { "409": { description: "NO_PASSWORD_HERE: the password of this sign-in is not kept here. Sign out instead." } } } satisfies Control,
      { method: "POST", path: "/auth/unlock", access: "session", summary: "Open a locked browser again", body: object({ password: secret }, ["password"]), data: object({ ok: flag }),
        responses: { "403": { description: "PASSWORD_WRONG. The browser stays locked." }, "429": { description: "TOO_MANY_TRIES. Wait before trying again." } } } satisfies Control,
      { method: "POST", path: "/auth/own-password", access: "session", summary: "Choose an own password at the first sign-in",
        description: "Somebody else made or reset the password of this account. Until the person chooses an own one, every other request of the sign-in gets 401 with the code OWN_PASSWORD_FIRST. Only signing out works too.",
        body: object({ password: secret, newPassword: secret }, ["password", "newPassword"]), data: object({ ok: flag, signedIn: flag }),
        responses: { "400": { description: "PASSWORD_SAME or PASSWORD_WEAK. Nothing changed." }, "403": { description: "PASSWORD_WRONG. Nothing changed." },
          "409": { description: "NOTHING_TO_CHOOSE: this sign-in waits for no new password." }, "429": { description: "TOO_MANY_TRIES. Wait before trying again." } } } satisfies Control,
      { method: "POST", path: "/auth/here", access: "session", summary: "Say that somebody types or moves the mouse", data: object({ ok: flag }),
        description: "A page sends it at most once a minute. AMC keeps only the last moment and compares it with the setting privacy.lock-after." } satisfies Control] : []),
    login(prefix + "/auth/login"), logout(prefix + "/auth/logout"),
    ...(host ? [login(prefix + "/login"), logout(prefix + "/logout")] : []),
    { method: "GET", path: challenge, access: "public", summary: "Read the pending sign-in step for " + where,
      description: "Returns an empty object without a pending check. Enrollment contains a private authenticator key, QR rows and eight recovery codes. Never log or share the response.",
      data: challengeView, responses: refused },
    { method: "POST", path: challenge, access: "pending", summary: "Continue an owner check for " + where,
      description: "Use the code for the current step in the same browser. Pairing or recovery can request a further confirmation.",
      body: proof, responses: loginResponses },
    { method: "GET", path: prefix + "/auth/me", access: host ? "host" : "signedIn",
      summary: "Check the current session for " + where,
      data: host ? object({ user: object({}), authMode: { ...text, enum: ["IDENTITY", "LEGACY"] } }) :
        object({ userId: text, username: text, fullName: text, createdTs: integer,
          endsTs: { ...integer, description: "The last moment of this account. Left out when it has no end." },
          lent: { ...object({ roles: { type: "array", items: text }, untilTs: integer, for: text }, ["roles", "untilTs"]), description: "Rights for a time, because the person named in for is away. Left out when there are none." },
          secondStep: { ...flag, description: "Signing in with this account needs a code from a phone too." },
          a4Preview: { ...flag, description: "Only in the example: whether AMC shows plans for agents here." }, roles: { type: "array", items: text }, issuedTs: integer,
          expiresTs: integer, nativeCsrfToken: { type: ["string", "null"] },
          thisComputer: { const: true }, account: { type: "boolean" },
          folder: { ...text, description: "The name of the folder where AMC works, without the way to it. Left out in the example." },
          settings: { type: ["object", "null"], description: "The settings of this person that pages need before they draw, without the ones that have their default. null: this person never changed a setting." },
          osUser: { ...text, description: "The computer account running AMC. Shown to owners signed in on this computer." },
          ownerNotices: { type: "array", description: "Left out when there is nothing to read. Somebody else set a password, or an owner was made or taken away in a terminal.",
            items: object({ kind: text, ts: integer, username: text, osUser: text, by: text, codesLeft: integer }, ["kind", "ts", "username"]) } },
        ["userId", "username", "roles", "issuedTs", "expiresTs", "nativeCsrfToken"]) }
  ];
}

export function signInOperations(): Paths {
  const start = (protocol: "oidc" | "saml"): Control => ({
    method: "GET", path: "/host/api/auth/" + protocol + "/{providerId}/login", access: "public",
    summary: protocol === "saml" ? "Start legacy compact sign-in" : "Start OpenID Connect sign-in",
    description: protocol === "saml" ? compact : "Sets the amc_oidc_state callback cookie. Complete sign-in in this browser.",
    status: 302, responses: refused
  });
  return controlPaths("Sign-in", [
    ...passwordFlow(false),
    ...passwordFlow(true),
    { method: "GET", path: "/host/api/auth/providers", access: "public", summary: "List enabled identity providers",
      data: object({ providers: { type: "array", items: object({ id: text, type: text, displayName: text }) },
        localAuth: object({ enabled: flag, passwordLoginEnabled: flag }), identitySignatureValid: flag }) },
    start("oidc"), start("saml"),
    { method: "GET", path: "/host/api/auth/oidc/{providerId}/callback", access: "oidcState", status: 302,
      description: "Requires the initiating browser’s matching amc_oidc_state cookie. Missing or mismatched state returns HTTP 400. A refused request that accepts text/html goes back to /host/console#refused={providerId} instead, and one that cannot start to #unopened={providerId}.",
      summary: "Complete OpenID Connect sign-in and return to the host console", responses: refused,
      query: { code: secret, state: secret }, requiredQuery: ["code", "state"] },
    { method: "GET", path: "/host/api/auth/saml/{providerId}/metadata", access: "public",
      summary: "Read XML metadata for the legacy compact connection", description: compact, download: { "application/samlmetadata+xml": { schema: text } } },
    { method: "POST", path: "/host/api/auth/saml/{providerId}/acs", access: "public", status: 302,
      summary: "Complete legacy compact sign-in and return to the host console", description: compact, responses: refused,
      form: object({ SAMLResponse: secret, RelayState: secret }, ["SAMLResponse", "RelayState"]) }
  ]);
}
