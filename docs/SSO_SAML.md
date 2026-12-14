# Compact signed-JSON sign-in (not SAML 2.0)

AMC currently accepts only its own compact JSON assertion. Standard SAML 2.0 responses with XML signatures are not supported yet, so identity providers such as Azure AD cannot sign in through these endpoints until real SAML lands.

This document calls the feature the compact sign-in. OIDC is the standards-based single sign-on path; no identity-provider interoperability has been recorded for it yet. See [OIDC login](SSO_OIDC.md).

The endpoints below run at host scope. Like [OIDC login](SSO_OIDC.md), this login is unqualified: no interoperability with any identity provider has been recorded.

## Add a compact sign-in provider

The command shows the configuration shape only. `azuread` and the URLs are placeholders; an Azure AD tenant cannot complete a login against this configuration (see above).

```bash
amc identity provider add saml \
  --host-dir /path/to/amc-host \
  --id azuread \
  --display-name "Azure AD SAML" \
  --entry-point https://idp.example.com/saml/login \
  --issuer https://idp.example.com/issuer \
  --idp-cert-file /secure/path/idp-cert.pem \
  --sp-entity-id https://amc.example.com/host/api/auth/saml/azuread/metadata \
  --acs-url https://amc.example.com/host/api/auth/saml/azuread/acs
```

## Metadata and Endpoints

- SP metadata:
  - `GET /host/api/auth/saml/:providerId/metadata`
- Login start:
  - `GET /host/api/auth/saml/:providerId/login`
- Assertion Consumer Service:
  - `POST /host/api/auth/saml/:providerId/acs`

## Validation Requirements

The Assertion Consumer Service base64-decodes the posted `SAMLResponse` as a JSON object and checks:

- a signature over AMC's compact JSON assertion, checked with the configured IdP certificate (not a SAML XML signature)
- issuer equals the configured IdP issuer, and audience equals the SP entity ID
- `inResponseTo` equals the pending login request, whose relay state is single-use and expires after 10 minutes
- `notBefore` and `notOnOrAfter`, both required as numbers in milliseconds since the Unix epoch, with `notOnOrAfter` after `notBefore` and a lifetime of at most 10 minutes, and the current time inside that window within the configured clock skew (`saml.security.acceptedClockSkewMs`, default 120000), which is honoured up to 5 minutes: a larger value still loads and is treated as 5 minutes
- a non-empty subject and email

After validation, AMC maps groups/claims through signed role mapping rules and issues the host session cookie.

## Security Notes

- Compact sign-in trust material (`idpCertPem`) is stored in host vault.
- Role assignment is mapping-driven, not assertion-string-driven.
- If `identity.yaml` signature is invalid, the compact sign-in endpoints fail closed with `503`.

## Names kept for compatibility

These names still say SAML so that existing configurations, identity-provider registrations and API clients keep working; they name the compact sign-in, not SAML 2.0:

- the `saml` provider type argument of `amc identity provider add` and `amc sso configure`
- `type: "SAML"` and the `saml:` block in the signed `identity.yaml`, and its settings
- the `/host/api/auth/saml/:providerId/...` endpoints, `POST /api/v1/identity/provider/add-saml` (served by a single-workspace Studio only; a workspace Studio behind the host router answers 404, so use `amc identity provider add` or `amc sso configure` on the host), and the form fields `SAMLRequest` and `SAMLResponse`
- the HTTP error text `invalid SAML response`, `unknown or expired SAML relay state`, `SAML request expired`, `SAML assertion missing required subject/email`, `SAML provider not enabled` and `SAML provider add failed`, which API clients and the router match
- the `SAML` account type, the audit events `SAML_LOGIN_STARTED` and `SAML_LOGIN_COMPLETED`, and the `urn:oasis:names:tc:SAML:2.0:*` names in the service-provider metadata
