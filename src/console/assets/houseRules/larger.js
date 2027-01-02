// AMC's first numbers were small, and a long task stops at them. While nobody changed one, an owner takes over the larger
// ones with one press. The server sends them only then, so this page keeps no list of its own.
import { apiPost } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { number } from "./facts.js";

export function offer({ house }) {
  const larger = house?.limits?.largerNumbers;
  if (!larger) return "";
  const { maxLlmRequests, maxLlmTokens, maxToolExecutes } = larger.daily;
  return html`<div class="y-said"><p>These are AMC’s first, small numbers. A long task stops at them. The larger ones are ${number(maxLlmRequests)} questions,
    ${number(maxLlmTokens)} tokens, ${number(maxToolExecutes.WRITE_LOW)} small changes and ${number(maxToolExecutes.WRITE_HIGH)} commands a day. What needs a yes still needs it.
    When you pay an AI by use, more questions can cost more.</p>${btn("Use the larger numbers", { act: "larger" })}</div>`;
}

export function withLarger(config, { daily, perMinute }) {
  const { budgets } = config;
  const perAgent = Object.fromEntries(Object.entries(budgets.perAgent).map(([id, entry]) => [id, { ...entry, daily, perMinute }]));
  return { ...config, budgets: { ...budgets, perAgent } };
}

/** False when somebody else changed the numbers meanwhile. */
export async function takeLarger({ config, digest: expectedDigest, house }) {
  const larger = house?.limits?.largerNumbers;
  if (!larger || !config || !expectedDigest || house.limits.digest !== expectedDigest) return false;
  try {
    await apiPost("/budgets/apply", { config: withLarger(config, larger), expectedDigest });
    return true;
  } catch (error) {
    if (error.status === 409) return false;
    throw error;
  }
}
