/**
 * Why a question did not get out of this computer, in words that help. Behind a company's proxy Node only says "fetch failed".
 * These failures are certain: the way was never opened, so not one word of the question left. They are not tried again by
 * themselves, because a second try meets the same answer.
 */
import { LlmError } from "../llm/llmFailure.js";
import { connectFailureCode } from "../utils/connectFailure.js";
import { certificateWords } from "./certificates.js";
import { goesDirect, readCompanyNetwork, shownProxy } from "./companyNetwork.js";

const ASK = "Ask whoever looks after your network.";

/** The first of these errors, or of what caused them, that has an answer. */
function through<T>(error: unknown, read: (one: { code?: unknown; message?: unknown; statusCode?: unknown }) => T | undefined): T | undefined {
  for (let one = error, depth = 0; one !== null && typeof one === "object" && depth < 6; one = (one as { cause?: unknown }).cause, depth++) {
    const found = read(one);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Asked before anything leaves: a proxy is named that AMC cannot use, or this program started without it. */
export function assertWayOut(address: string, env: NodeJS.ProcessEnv = process.env): void {
  const { hostname, port } = new URL(address), { proxy, direct, problem } = readCompanyNetwork(env);
  if ((proxy === null && problem === null) || goesDirect(hostname, port || "443", direct)) return;
  const why = problem ?? (env.NODE_USE_ENV_PROXY === "1" ? null
    : `This program runs without the proxy ${shownProxy(proxy!)} that this computer names. Start it with the command amc.`);
  if (why !== null) throw new LlmError(`${why} Nothing was sent.`, "PROXY_UNREADABLE");
}

/** The failure of a request in words, or the error as it was. */
export function wayOutFailure(address: string, env: NodeJS.ProcessEnv = process.env): (error: unknown) => never {
  return (error) => {
    const { hostname, port } = new URL(address), { proxy, direct } = readCompanyNetwork(env);
    const certificate = through(error, ({ code }) => certificateWords(code, hostname) ?? undefined);
    if (certificate !== undefined) throw new LlmError(certificate.words, certificate.kind);
    if (proxy === null || goesDirect(hostname, port || "443", direct)) throw error;
    const shown = shownProxy(proxy);
    const answer = Number(through(error, ({ code, message, statusCode }) => code === "ERR_PROXY_TUNNEL" ? statusCode : /^Proxy response \((\d{3})\)/.exec(String(message))?.[1]));
    if (answer === 407) throw new LlmError(new URL(proxy).password ? `The proxy ${shown} did not accept the name and the password in HTTPS_PROXY. Nothing was sent. Correct them in your own shell.`
      : `The proxy ${shown} wants a name and a password. Nothing was sent. Put them into HTTPS_PROXY in your own shell. AMC does not show or store them.`, "PROXY_SIGN_IN");
    if (answer >= 400 && answer < 500) throw new LlmError(`The proxy ${shown} does not let requests to ${hostname} through. Nothing was sent. ${ASK}`, "PROXY_REFUSES");
    // The proxy answers with 502, 503 or 504 when it does not reach the other side itself. That can pass.
    if (answer >= 500) throw new LlmError(`The proxy ${shown} did not reach ${hostname}. Nothing was sent.`, "TRANSPORT", { cause: Object.assign(new Error("no way"), { code: "EHOSTUNREACH" }) });
    if (connectFailureCode(error) !== undefined) throw new LlmError(`AMC does not reach the proxy ${shown}. Nothing was sent. ${ASK}`, "PROXY_AWAY", { cause: error });
    throw error;
  };
}

const KINDS = ["PROXY_UNREADABLE", "PROXY_AWAY", "PROXY_SIGN_IN", "PROXY_REFUSES", "CERTIFICATE_UNKNOWN", "CERTIFICATE_ENDED", "CERTIFICATE_OTHER"];

/** AMC's own words about the way out, for a page or a terminal. Null: the error is another one, and its text stays hidden. */
export const noWayOut = (error: unknown): string | null => error instanceof LlmError && KINDS.includes(error.code) ? error.message : null;
