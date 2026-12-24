/** The proxy that this Mac uses, as its own program `scutil` prints it. It changes nothing and shows no password. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface MacNetwork { readonly proxy: string | null; readonly direct: readonly string[]; readonly script: boolean }

export function readScutil(text: string): MacNetwork {
  const value = (name: string): string | null => new RegExp(`^  ${name} : (.+)$`, "m").exec(text)?.[1]?.trim() ?? null;
  const kind = ["HTTPS", "HTTP"].find((one) => value(`${one}Enable`) === "1" && value(`${one}Proxy`) !== null);
  const list = /^  ExceptionsList : <array> \{([\s\S]*?)^  \}/m.exec(text)?.[1] ?? "";
  return { proxy: kind === undefined ? null : `http://${value(`${kind}Proxy`)}:${value(`${kind}Port`) ?? "80"}`,
    // An entry such as 169.254/16 is a range. Node knows only names.
    direct: [...list.matchAll(/^\s+\d+ : (\S+)$/gm)].map(([, name]) => name!).filter((name) => !name.includes("/")),
    script: value("ProxyAutoConfigEnable") === "1" || value("ProxyAutoDiscoveryEnable") === "1" };
}

export async function macNetwork(): Promise<MacNetwork | null> {
  if (process.platform !== "darwin") return null;
  try { return readScutil((await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], { timeout: 3_000 })).stdout); } catch { return null; }
}
