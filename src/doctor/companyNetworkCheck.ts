import { readCompanyNetwork, shownProxy } from "../net/companyNetwork.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Which way AMC's requests take out of this computer. It reads the shell and asks nobody. */
export function companyNetworkCheck(env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const { proxy, from, problem } = readCompanyNetwork(env);
  if (problem !== null) return { id: "company-network", status: "FAIL", message: `Company network: ${problem} AMC sends nothing out until this is right.`,
    fixHint: "Set HTTPS_PROXY to the address of your company's proxy, for example http://proxy.example.org:8080" };
  return { id: "company-network", status: "INFO", message: proxy === null ? "Company network: no proxy is named, so AMC asks directly."
    : `Company network: through ${shownProxy(proxy)}, named by ${from}.` };
}
