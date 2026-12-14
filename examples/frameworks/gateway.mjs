/** Use only the local adapter connection created by AMC for this program. */
export function settings() {
  const { AMC_AGENT_ID, AMC_EVALUATED_AGENT, AMC_LEASE, AMC_GATEWAY_URL, AMC_MODEL,
    OPENAI_API_KEY, OPENAI_BASE_URL } = process.env;
  if (AMC_EVALUATED_AGENT !== "1" || process.env.AMC_REQUESTED_MODE !== "EXECUTE" || !AMC_AGENT_ID || !AMC_LEASE || !AMC_MODEL ||
      AMC_LEASE !== OPENAI_API_KEY || !AMC_GATEWAY_URL || AMC_GATEWAY_URL !== OPENAI_BASE_URL ||
      !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}\/(?:openai|local)$/u.test(AMC_GATEWAY_URL) || !new URL(AMC_GATEWAY_URL).port) {
    throw new Error("Use amc adapters run with the /openai or /local route.");
  }
  const baseURL = AMC_GATEWAY_URL + "/v1";
  return {
    model: AMC_MODEL,
    client: {
      apiKey: AMC_LEASE, baseURL, defaultHeaders: { "x-amc-agent-id": AMC_AGENT_ID },
      maxRetries: 0, timeout: 30000,
      fetch: (request, options) => {
        const url = new URL(request instanceof Request ? request.url : request);
        if (url.href !== baseURL + "/chat/completions") throw new Error("Expected the local AMC chat route.");
        return fetch(request, { ...options, redirect: "error" });
      }
    }
  };
}

export function showReply(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("The model returned no text.");
  console.log(text);
  console.log("Open AMC Records to check which requests reached the gateway.");
}
