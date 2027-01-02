---
"agent-maturity-compass": major
---

Sign in with a named account to approve a request. Studio returns 403 with `ADMIN_TOKEN_REFUSED` for an approval that uses the shared admin token.

This is a breaking change for anyone who approved, signed an incident oversight decision or a transformation attestation, or released a kill switch with the admin token, in a script or in the console: sign in as a user with the needed role instead. Each refusal answers 403 with the code `ADMIN_TOKEN_REFUSED`. The needed role is the one the approval policy names for the action class (by default APPROVER or OWNER, and OWNER or AUDITOR for some classes); an OWNER adds the account with `amc user add --username <name> --role <role>`. A script approves with that user's session: `amc approvals login --json` (it prints the user id), then `amc approvals approve` with `--session-token-file`, `--expect-request-digest` (the `requestDigestSha256` that `amc approvals show` prints), and `--user-id`, `--username` and `--roles` that match the session. Over HTTP, a script signs in with `POST /auth/login` and sends the `amc_session` cookie; an approval route also needs a same-origin `Origin` header, `x-amc-native-intent: task-workspace-v1` and the `nativeCsrfToken` from `GET /auth/me` in `x-amc-native-csrf`, while a kill switch release needs only the cookie. On a workspace with no user yet, create the owner account with `amc user init --username <you>`.

AMC's source mapping keeps IA-2 planned. Time-based authenticator codes protect all accounts that use passwords. The SOC 2 mapping calls for evidence of enforcement on every access path and during recovery. For an OIDC-only setup, verify the provider's factor claims and disable both local passwords and alternate sign-in routes. A mapping by itself cannot establish compliance.

Set `--required-acr` and `--required-amr` on `amc identity provider add oidc` or `amc sso configure oidc`. AMC checks the exact context and every requested method in the signed ID token. A missing or malformed required claim stops sign-in before a session is issued. The provider enforces the factor. AMC records a reason on refusal and the stated context and methods on success.

In host mode use the CLI. The single-workspace OWNER route `POST /api/v1/identity/provider/add-oidc` returns 404 in host mode. Omitted settings survive secret rotation. Explicit JSON `null` removes one. Unknown or malformed options fail before the stored secret changes. Unknown keys in the signed `oidc` block prevent loading the configuration.
