/**
 * Commands that ask AI companies themselves. Node takes the proxy of a firm only when it starts, so such a command runs once
 * more with the names that make Node use it (src/studio/firmProxy.ts). Without a proxy in the shell nothing happens here.
 */
import { spawnSync } from "node:child_process";
import { NO_PROXY_WARNING, proxyHere, withFirmProxy } from "../studio/firmProxy.js";

/** True: the command has run through the proxy, and this process has nothing left to do. Call it before anything is read from the person. */
export function ranThroughProxy(workspace: string): boolean {
  if (proxyHere(workspace, process.env).through === null) return false; // an unusable one is refused where the question goes out
  const env = withFirmProxy(workspace, process.env);
  if (["NODE_USE_ENV_PROXY", "NO_PROXY", "no_proxy"].every(name => env[name] === process.env[name])) return false;
  process.exitCode = spawnSync(process.execPath, [NO_PROXY_WARNING, ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env }).status ?? 1;
  return true;
}
