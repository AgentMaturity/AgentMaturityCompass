/** Headers and query keys that carry an agent's credential or lease; the gateway strips them before forwarding. */
export const AGENT_AUTH_HEADER_KEYS = [
  "x-amc-lease",
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "api-key",
  "x-openai-key",
  "x-anthropic-api-key"
] as const;
export const AGENT_AUTH_QUERY_KEYS = ["key", "api_key", "api-key", "access_token", "amc_lease"] as const;
// Never stored, whatever the configured denylist says: the credential carriers, proxy and cloud session credentials,
// session cookies, and any header whose name ends in a credential word (x-auth-token, helicone-auth, x-portkey-api-key).
const ALWAYS_REDACTED_HEADER_KEYS: readonly string[] = [...AGENT_AUTH_HEADER_KEYS, "proxy-authorization", "x-amz-security-token",
  "cookie", "set-cookie"];
const CREDENTIAL_HEADER_NAME = /(?:^|-)(?:token|secret|auth|session|password|api-?key)$/;

export function isCredentialHeader(name: string): boolean {
  const key = name.toLowerCase();
  return ALWAYS_REDACTED_HEADER_KEYS.includes(key) || CREDENTIAL_HEADER_NAME.test(key);
}
