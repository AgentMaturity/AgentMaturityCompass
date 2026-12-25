/** "Try it": does this way out reach an AI company, and does somebody open the traffic on the way? Nothing is saved. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { aiCompany, type AiCompanyId } from "../llm/aiCompanies.js";
import { notAllowed } from "../llm/companyKeys.js";
import { assertMayAsk } from "../llm/companyRequest.js";
import { hostOf, placeOf, type AiPlace } from "../llm/workspaceAis.js";
import { goesDirect, networkNames, QUIET, readCompanyNetwork, shownProxy } from "./companyNetwork.js";

const answered = z.strictObject({ reached: z.boolean(), opened: z.string().max(80).nullish(), words: z.string().max(1_000).nullish() });
const LIMIT_MS = 40_000;

export interface Tried { readonly works: boolean; readonly words: string; readonly opened: string | null }
const failed = (words: string): Tried => ({ works: false, words, opened: null });

function run(origin: string, env: Record<string, string>, certificates: string): Promise<string> {
  return new Promise((resolve) => {
    // Its own words go nowhere else, and it gets nothing of the environment but the way out.
    const child = spawn(process.execPath, [...(env.NODE_USE_ENV_PROXY === "1" ? [QUIET] : []), fileURLToPath(new URL("./tryNetwork.js", import.meta.url)), origin],
      { env, stdio: ["pipe", "pipe", "ignore"], timeout: LIMIT_MS, killSignal: "SIGKILL" });
    let said = "";
    child.stdout.on("data", (part: Buffer) => { if (said.length < 4_096) said += part.toString("utf8"); });
    child.once("error", () => resolve(""));
    child.once("close", () => resolve(said));
    child.stdin.on("error", () => undefined).end(certificates);
  });
}

/** `env`: how Studio would start with this way out. `certificates`: the ones of a file that is not saved yet. */
export async function tryWayOut(workspace: string, ai: AiCompanyId, env: NodeJS.ProcessEnv, certificates: readonly string[]): Promise<Tried> {
  const { proxy, direct, problem } = readCompanyNetwork(env);
  if (problem !== null) return failed(`${problem} Nothing was sent.`);
  let { name } = aiCompany(ai), place: AiPlace;
  try {
    place = placeOf(workspace, ai)!; // every AI company has a usual address
    if (place.own) name = hostOf(place); // an owner named another address, and the questions go there
    assertMayAsk(workspace, ai, `${place.baseUrl}/`);
  } catch (error) {
    const refusal = notAllowed(error, name);
    if (refusal === null) throw error;
    return failed(refusal.words);
  }
  const { origin, hostname, port, protocol } = new URL(place.baseUrl);
  let answer: z.infer<typeof answered> | null = null;
  try { answer = answered.parse(JSON.parse(await run(origin, networkNames(env), certificates.join("\n")))); } catch { /* it said nothing that counts */ }
  if (!answer?.reached) return failed(answer?.words ?? `AMC did not reach ${name}. Check the connection of this computer, then try again.`);
  const way = proxy !== null && !goesDirect(hostname, port || (protocol === "http:" ? "80" : "443"), direct) ? ` through ${shownProxy(proxy)}` : ". No proxy was used";
  return { works: true, words: `It works. ${name} answered${way}.`, opened: answer.opened == null ? null
    : `The certificate of ${hostname} comes from ${answer.opened}, which is not one of the usual public ones. Whoever runs it may be able to read what goes out.` };
}
