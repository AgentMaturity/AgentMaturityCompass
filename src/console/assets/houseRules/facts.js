export const rules = {
  asks: { title: "Questions to an AI in one day", question: "How often may one agent ask an AI in one day?", choices: [100,250,500,1000] },
  small: { title: "Small changes in one day", question: "How many small changes may one agent make in one day?", choices: [20,50,100] },
  big: { title: "Bigger changes in one day", question: "How many bigger changes may one agent make in one day?", choices: [2,5,10] }
};

export const permitted = me => me.roles.some(role => ["OWNER","OPERATOR","VIEWER","AUDITOR"].includes(role));

export function limits(config) {
  const daily = config?.budgets?.perAgent?.default?.daily;
  if (!daily) return {};
  return { asks: daily.maxLlmRequests, small: daily.maxToolExecutes?.WRITE_LOW, big: daily.maxToolExecutes?.WRITE_HIGH };
}

export function change(config, key, value) {
  if (!Object.hasOwn(rules, key) || !Number.isSafeInteger(value) || value < (key === "asks" ? 1 : 0))
    throw new RangeError("This number does not work here.");
  const { budgets } = config;
  const updated = structuredClone(budgets.perAgent.default);
  const { daily } = updated;
  if (key === "asks") daily.maxLlmRequests = value;
  else daily.maxToolExecutes[key === "small" ? "WRITE_LOW" : "WRITE_HIGH"] = value;
  return { ...config, budgets: { ...budgets, perAgent: { ...budgets.perAgent, default: updated } } };
}

export function toolsText(tools) {
  if (tools?.integrity?.status === "untrusted") return "AMC cannot check the list of tools. Until it is signed again, no tool works.";
  if (tools?.integrity?.status !== "trusted" || !Number.isInteger(tools.total)) return "AMC cannot read the list of tools now.";
  return `An agent works only with tools on the signed list. It holds ${tools.total} tool${tools.total === 1 ? "" : "s"}.`;
}

export const history = entries => entries.filter(row => row.type === "POLICY_PACK_APPLIED" && row.artifact?.id)
  .sort((a,b) => b.ts - a.ts)[0];

export function validDiff(diff) {
  return Array.isArray(diff?.files) && diff.files.length > 0 &&
    diff.files.every(file => typeof file?.path === "string" && typeof file.changed === "boolean") &&
    (diff.targetDiff === undefined || (Array.isArray(diff.targetDiff) && diff.targetDiff.every(row => Number.isFinite(row?.delta))));
}

export function summarize(diff) {
  if (!validDiff(diff)) return "AMC cannot compare this set with the files now.";
  const files = diff.files.filter(file => file.changed).map(file => file.path.split(/[\\/]/).pop());
  if (diff.targetDiff?.some(row => row.delta !== 0)) files.push("target levels");
  return files.length ? `Different now — ${files.join(", ")}.` : "The files checked match this set.";
}

export function limitRows(config) {
  const settings = config?.budgets?.perAgent?.default;
  if (!settings?.daily) return [];
  const { daily, perMinute } = settings;
  const num = value => Number.isFinite(value) ? value.toLocaleString("en-GB", { maximumFractionDigits: 12 }) : "Not known";
  const names = { READ_ONLY: "Reading", WRITE_LOW: "Small changes", WRITE_HIGH: "Bigger changes", DEPLOY: "Going live",
    NETWORK_EXTERNAL: "Messages to the outside", DATA_EXPORT: "Files sent out", SECURITY: "Security", FINANCIAL: "Money", IDENTITY: "Identity" };
  return [["Questions to an AI", num(daily.maxLlmRequests), num(perMinute?.maxLlmRequests)],
    ["Tokens", num(daily.maxLlmTokens), num(perMinute?.maxLlmTokens)],
    ["Dollars", daily.maxCostUsd === null ? "Off. Needs a signed price list." : num(daily.maxCostUsd), "None"],
    ...Object.entries(daily.maxToolExecutes ?? {}).map(([key,n]) => [names[key] ?? key, num(n), "None"])];
}

export const integrity = status => ({ trusted: "Signed", invalid: "Cannot verify", untrusted: "Cannot verify",
  uninitialized: "Not set up" })[status] ?? "Not checked";
