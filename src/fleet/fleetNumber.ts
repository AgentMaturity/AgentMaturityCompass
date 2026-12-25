/** A number about all agents together. While no agent has a score there is none, and a zero would say that somebody measured it. */
export const fleetNumber = (health: { readonly scoredAgentCount: number }, value: number, digits: number, before = ""): string =>
  health.scoredAgentCount > 0 ? `${before}${value.toFixed(digits)}` : "not measured";
