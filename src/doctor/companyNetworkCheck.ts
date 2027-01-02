import { readCompanyNetwork, shownProxy } from "../net/companyNetwork.js";
import { proxyFromSettings, readSavedNetwork } from "../net/networkFile.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Which way AMC's requests take out of this computer. It reads the shell and the settings, and asks nobody. */
export function companyNetworkCheck(workspace: string, env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const { proxy, from, problem } = readCompanyNetwork(env), saved = readSavedNetwork(workspace);
  const line = (status: DoctorCheck["status"], message: string, fixHint?: string): DoctorCheck => ({ id: "company-network", status, message: `Company network: ${message}`, ...(fixHint ? { fixHint } : {}) });
  if (problem !== null) return line("FAIL", `${problem} AMC sends nothing out until this is right.`, "Set HTTPS_PROXY to the address of your company's proxy, for example http://proxy.example.org:8080");
  if (saved.problem !== null) return line("WARN", saved.problem, "Open Settings, This computer, Company network, and save it again.");
  if (proxy !== null) return line("INFO", `through ${shownProxy(proxy)}, ${proxyFromSettings(env) ? "from Settings" : `named by ${from}`}.`);
  return line("INFO", saved.settings.proxy === null ? "no proxy is named, so AMC asks directly."
    : `your shell names no proxy, so commands ask directly. The pages go through ${shownProxy(saved.settings.proxy)}, from Settings.`);
}
