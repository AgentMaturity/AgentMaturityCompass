/**
 * Commands that ask AI companies themselves. Node takes the proxy of a firm only when it starts, so such a command runs once
 * more with the names that make Node use it (src/studio/firmProxy.ts). Without a proxy in the shell nothing happens here.
 */
import { spawnSync } from "node:child_process";
import { networkEnvironment, quietly } from "../net/companyNetwork.js";
import { proxyHere } from "../studio/firmProxy.js";

/** The command reads from the person only in the process that has these names. */
export function proxyEnvironment(workspace: string): NodeJS.ProcessEnv {
  if (proxyHere(workspace, process.env).through === null) return process.env; // an unusable one is refused where the question goes out
  if (process.env.AMC_STARTED_BY_AI) return process.env; // a command that an AI typed does not choose the way out; the question is refused where it goes out
  return networkEnvironment(process.env);
}

/** True: the command has run through the proxy, and this process has nothing left to do. Call it before anything is read from the person. */
export function ranThroughProxy(workspace: string): boolean {
  const env = proxyEnvironment(workspace);
  if (env === process.env) return false; // `amc` started with these names already (src/amc.ts)
  process.exitCode = spawnSync(process.execPath, [...quietly(env), ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env }).status ?? 1;
  return true;
}
