# SSO OIDC (Auth Code + PKCE)

Use OpenID Connect (OIDC) for company sign-in to a host with multiple workspaces. A local browser check with `oidc-provider` 9.16.1 passed in Chromium and WebKit. It used a development account and a loopback network. Confirm your issuer, token claims and group rules before giving the host access to real workspaces. See [current boundaries](#current-boundaries).

## Add an OIDC Provider

The example is illustrative: `okta` and the URLs are placeholders, not a tested integration.

```bash
amc identity provider add oidc \
  --host-dir /path/to/amc-host \
  --id okta \
  --display-name "Okta" \
  --issuer https://your-issuer.example.com \
  --client-id your-client-id \
  --client-secret-file /secure/path/oidc-client-secret.txt \
  --redirect-uri https://amc.example.com/host/api/auth/oidc/okta/callback
```

Optional:

- `--scopes openid,email,profile,groups`
- `--use-well-known true|false`
- `--authorization-endpoint ...` (when discovery disabled)
- `--token-endpoint ...`
- `--jwks-uri ...`

### Require an authentication level

A provider can carry two optional settings that make sign-in require a stronger authentication, for example a second factor:

- `requiredAcr`: one `acr` value. Sign-in sends it to the provider as `acr_values`, and the callback refuses an ID token whose `acr` claim is not exactly this value.
- `requiredAmr`: a list of `amr` values. The callback refuses an ID token whose `amr` claim is not a list that holds every one of them.

The identity provider enforces the factor. AMC only checks the provider's statement of it in the signed ID token, after the token is verified and before any user, role or session is created. A missing or malformed claim is a refusal: the browser gets 401 "OIDC authentication level insufficient" and no session cookie. When neither setting is present, sign-in is unchanged. Which `acr` and `amr` values mean a second factor depends on the provider; read its documentation and test a sign-in before you rely on the setting.

This check applies only to this OIDC provider. Local passwords and compact sign-in follow separate rules. If everyone must meet this level through OIDC, set `identity.localAuth.passwordLoginEnabled: false` and disable other sign-in routes including compact sign-in. Test that alternate routes are actually closed and confirm the required claims on a real sign-in before relying on the configuration.

A sign-in refused for its level writes an `OIDC_LOGIN_REFUSED` row to the host audit with the provider id and the reason code `AUTHENTICATION_LEVEL_INSUFFICIENT` and no token content, and the `OIDC_LOGIN_COMPLETED` row of a completed sign-in records the `acr` and `amr` that the verified ID token carried.

On the host, add `--required-acr urn:example:loa:mfa --required-amr pwd,otp` to the example above. Use the values your provider issues. Both `amc identity provider add oidc` and `amc sso configure oidc` support these flags. Omitted requirements survive a client secret rotation. AMC rejects empty methods and malformed settings before changing the stored secret or signed configuration.

Host mode returns 404 for the workspace identity configuration API. In single-workspace Studio only, an OWNER can use `POST /api/v1/identity/provider/add-oidc` with `hostDir`, the other provider fields, `requiredAcr` as a string and `requiredAmr` as a string array. An explicit JSON `null` clears that requirement. Unknown keys in the provider's signed `oidc` block prevent loading the configuration.

## Login Flow

On `/host/console` people press **Sign in with** and the display name of the provider. A provider gets a button when its id has only letters, digits and dashes. With `identity.localAuth.passwordLoginEnabled: false` the page shows no fields for a name and a password. When the sign-in is refused or cannot be opened, a browser comes back to this page and reads whom to ask. A program that does not accept `text/html` gets the status and the error, as below.

1. `GET /host/api/auth/oidc/:providerId/login`
2. AMC generates `state`, `nonce`, PKCE challenge, and a per-login browser correlation token.
   The host database stores hashes of the `state` and browser correlation token, the pending nonce/verifier, and any existing identity session ID for ten minutes, and sets an `HttpOnly`, `SameSite=Lax` correlation cookie (`amc_oidc_state`) scoped to the provider callback path.
3. Browser is redirected to IdP authorization endpoint.
4. Callback arrives at `/host/api/auth/oidc/:providerId/callback`.
5. AMC validates:
   - atomic single-use `state` + browser correlation cookie consumption, provider binding and expiry
   - the S256 PKCE exchange and exact non-empty nonce
   - exact issuer, audience and authorized party (`azp`)
   - required finite `exp` and `iat`, a non-empty `sub`, and optional `nbf`
   - an allowed asymmetric signature and a compatible JWKS key
6. When the provider has `requiredAcr` or `requiredAmr`, AMC refuses an ID token that does not state that level.
7. AMC maps roles from signed `identity.roleMapping.rules`.
8. AMC creates a new host identity session, revokes any prior identity session recorded at login start or presented on callback, clears the correlation cookie and any legacy host session cookie, sets the new session cookie, and redirects to `/host/console`.

## Security Notes

- PKCE is required.
- Accepted algorithms are `RS256`, `PS256` and `ES256`. RSA keys must have at least 2048 bits; ES256 requires P-256. `EdDSA`, `none` and symmetric algorithms are refused by this implementation. This narrows the previous EdDSA acceptance.
- JWK algorithm, signing use and key type must match. A supplied `kid` matches exactly; a token without `kid` requires exactly one compatible key. Unsupported critical headers are refused.
- ID tokens require `exp` and `iat`. AMC refuses expired tokens and tokens issued more than ten minutes ago or in the future, allowing its bounded clock skew. `nbf` is optional and checked when present. `azp` must equal the client ID when supplied, and is required for multiple audiences.
- `email_verified` must be exactly `true`; mapped email and subject are required. There is no issuer-email trust bypass or shared-tenant issuer expansion.
- Discovery must return the configured issuer exactly. Discovery, authorization, JWKS and token URLs require HTTPS, with no userinfo or fragments. Server fetches refuse redirects and non-public addresses, pin their resolved address, time out after ten seconds and cap JSON bodies at 1 MiB.
- JWKS keys are cached for five minutes. An unknown key can trigger one refresh per URI per minute; concurrent refreshes share a request. Failed fetches retain the last good keys and never authorize an unknown key. Empty key sets are refused.
- Pending state survives a process restart within its ten-minute window and is bound to the initiating browser via an `HttpOnly`, `SameSite=Lax` correlation cookie (`amc_oidc_state`, stored hashed). Saving state purges expired entries and refuses new logins when its bounded store is full. Consumption happens before the token exchange; wrong-browser callbacks are rejected before token exchange without burning the initiating browser's state, and failed callbacks after consumption must start a fresh login.
- Completing OIDC login issues a fresh session ID, revokes any prior identity session recorded at login start or presented on callback, clears the correlation cookie, and clears any legacy host session cookie.
- Identity failures exposed by the existing router use fixed messages. Provider response bodies and raw network errors are not sent to the browser.
- Role grants are never accepted directly from unmapped claim values.
- OIDC client secret is read from host vault via `clientSecretRef`.

`AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK=1` permits literal `127.0.0.1` or `[::1]` endpoints for local identity development. It does not allow `localhost`, other private addresses or a DNS name that resolves inward. It is unset by default. Private-network identity providers require a separately reviewed address policy; previously accepted HTTP/private URLs now fail login rather than breaking configuration loading.

## When someone changes teams

At the next successful sign-in, AMC replaces the person's group grants with the roles from the current signed rules. This includes an empty group list. A direct grant or a separate directory grant can still give that person access. A disabled host account stays disabled. Account, role, session, prior-session revocation and completion audit changes commit together. If a write fails, the sign-in challenge stays consumed. Start a fresh sign-in.

AMC does not poll your provider for changes. For urgent removal, use `amc host user disable --dir /path/to/amc-host --username analyst@example.com` and check active sessions. Removing someone from a provider group alone leaves their old grants in effect until AMC receives another sign-in or a separate revocation. An explicit host role revocation removes that role now. Remove the upstream rule too if a later sign-in would grant it again.

When upgrading an older host, review manual grants that also came from a group. Earlier versions could store a direct assignment without its source. If the only recorded source is the group, AMC withdraws the role when that source disappears. Reconfirm intended direct assignments with `amc host membership grant` before switching groups.

## Repeat the local browser check

From a built source checkout with development dependencies and the Playwright browsers installed, use a dedicated fixture directory. The following commands install the development provider only in that directory. The test requires both IPv4 and IPv6 loopback.

```sh
fixture="$(mktemp -d)"
npm install --prefix "$fixture" --ignore-scripts --no-fund --no-audit --save-exact oidc-provider@9.16.1
node scripts/qualify-oidc-provider.mjs "$fixture" chromium
node scripts/qualify-oidc-provider.mjs "$fixture" webkit
```

The script creates an isolated host, uses the provider's development screens and exchanges the authorization code with PKCE and `client_secret_post`. It checks callback reuse, unverified email, and the change from Auditor to Viewer to no workspace. It checks the earlier session too. The server only permits loopback in the test process. These development keys, accounts and settings must stay out of production.

## Current boundaries

The pending-state store requires verifiable POSIX ownership and enforces owner-only host-directory and DB/WAL/SHM permissions. It fails closed where ownership cannot be verified, including the current Windows path. It does not encrypt database backups; preserve the host's access controls when copying them. The store caps pending logins at 1,000 per host.

The router binds pending OIDC state to the initiating browser with an `HttpOnly`, `SameSite=Lax` correlation cookie scoped to `/host/api/auth/oidc/<providerId>/callback` and revokes any prior identity session recorded at login start or presented on callback when issuing the replacement session. Browser correlation, process-restart survival, wrong-browser refusal, and prior-session revocation are verified through the host router against a local emulated OIDC provider.

The only provider settings beyond the connection details are `requiredAcr` and `requiredAmr` (see [Require an authentication level](#require-an-authentication-level)). Signed identity YAML that AMC wrote is valid. A file edited by hand with any other key in a provider's `oidc` block fails to load, so that a misspelled level setting cannot silently turn the check off. AMC's OIDC sign-in does not provide standard SAML, and no live interoperability with Okta or Entra has been recorded.

The claim policy follows [OpenID Connect Core's ID token and validation sections](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation). The ten-minute issuance window and algorithm restriction are AMC policy. AMC does not use the returned access token, so this login path does not add `at_hash` validation.

## Redirect URI Guidance

Use the externally reachable HTTPS URL:

- `https://<your-amc-host>/host/api/auth/oidc/<providerId>/callback`

This must exactly match the IdP application configuration.
