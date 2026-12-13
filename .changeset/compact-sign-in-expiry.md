---
"agent-maturity-compass": patch
---

A compact sign-in assertion must now carry both validity times, `notBefore` and `notOnOrAfter`, as finite numbers, with `notOnOrAfter` after `notBefore` and a declared lifetime of at most 10 minutes. The configured clock skew is honoured up to 5 minutes; a larger value is capped. Before, an assertion without these times, or with a time that was not a number, never expired inside the verifier. This is a breaking change for an issuer of the compact format that omitted the times: it must add them. The sign-in route still answers 401 with `invalid SAML response` when an assertion is refused.

In help text, API descriptions and docs the feature is now called AMC's compact signed-JSON sign-in, short form compact sign-in, because it is not SAML 2.0: it verifies no XML signature. OIDC is the supported single sign-on path. The `saml` provider type, option names, configuration keys, URLs, form fields and the sign-in and identity routes' own HTTP error text are unchanged, so an existing configuration keeps working. No new command, option or flag. One CLI error message that `POST /api/v1/identity/provider/add-saml` also returns in its 500 body changed: an empty IdP certificate file is now reported as `Compact sign-in IdP cert file is empty.`
