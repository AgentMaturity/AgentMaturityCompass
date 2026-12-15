import { controlPaths, type Control } from "./controlOpenapi.js";
import { flag, integer, object, text, type Paths } from "./protectedOpenapi.js";

const secret = { ...text, format: "password", writeOnly: true, minLength: 1 };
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
  "429": { description: "Too many attempts. Wait before trying again." } };

function passwordFlow(host: boolean): Control[] {
  const prefix = host ? "/host/api" : "";
  const challenge = host ? "/host/api/owner-check" : "/auth/owner-check";
  const where = host ? "the host" : "Studio";
  const login = (path: string): Control => ({ method: "POST", path, summary: "Sign in to " + where,
    access: "public", description: "A 200 response establishes the browser session. A 202 response requires another step on the same device.",
    body: credentials, data: object({ ok: flag, user: object({}) }), responses: loginResponses });
  const logout = (path: string): Control => ({ method: "POST", path, summary: "Sign out of " + where,
    access: host ? "host" : "session", data: object({ ok: flag }) });
  return [
    login(prefix + "/auth/login"), logout(prefix + "/auth/logout"),
    ...(host ? [login(prefix + "/login"), logout(prefix + "/logout")] : []),
    { method: "GET", path: challenge, access: "public", summary: "Read the pending sign-in step for " + where,
      description: "Returns an empty object without a pending check. Keep any setup details private.",
      data: object({ step: { ...text, enum: ["code", "enroll", "link"] }, username: text }), responses: refused },
    { method: "POST", path: challenge, access: "pending", summary: "Continue an owner check for " + where,
      description: "Use the code for the current step in the same browser. Pairing or recovery can request a further confirmation.",
      body: proof, responses: loginResponses },
    { method: "GET", path: prefix + "/auth/me", access: host ? "host" : "signedIn",
      summary: "Check the current session for " + where,
      data: host ? object({ user: object({}), authMode: { ...text, enum: ["IDENTITY", "LEGACY"] } }) :
        object({ userId: text, username: text, roles: { type: "array", items: text }, issuedTs: integer,
          expiresTs: integer, nativeCsrfToken: { type: ["string", "null"] } }) }
  ];
}

export function signInOperations(): Paths {
  const start = (protocol: string): Control => ({
    method: "GET", path: "/host/api/auth/" + protocol + "/{providerId}/login", access: "public",
    summary: "Redirect to the " + protocol.toUpperCase() + " sign-in page", status: 302, responses: refused
  });
  return controlPaths("Sign-in", [
    ...passwordFlow(false),
    ...passwordFlow(true),
    { method: "GET", path: "/host/api/auth/providers", access: "public", summary: "List enabled identity providers",
      data: object({ providers: { type: "array", items: object({ id: text, type: text, displayName: text }) },
        localAuth: object({ enabled: flag, passwordLoginEnabled: flag }), identitySignatureValid: flag }) },
    start("oidc"), start("saml"),
    { method: "GET", path: "/host/api/auth/oidc/{providerId}/callback", access: "public", status: 302,
      summary: "Complete OpenID Connect sign-in and return to the host console", responses: refused,
      query: { code: secret, state: secret }, requiredQuery: ["code", "state"] },
    { method: "GET", path: "/host/api/auth/saml/{providerId}/metadata", access: "public",
      summary: "Read SAML metadata for the host", download: { "application/samlmetadata+xml": { schema: text } } },
    { method: "POST", path: "/host/api/auth/saml/{providerId}/acs", access: "public", status: 302,
      summary: "Complete SAML sign-in and return to the host console", responses: refused,
      form: object({ SAMLResponse: secret, RelayState: secret }, ["SAMLResponse", "RelayState"]) }
  ]);
}
