/**
 * Why a question did not get out of this computer, in words that help. Behind a company's proxy Node only says "fetch failed".
 * These failures are certain: the way was never opened, so not one word of the question left. They are not tried again by
 * themselves, because a second try meets the same answer.
 */
import { isIP } from "node:net";
import { isNonPublicAddress } from "../enforce/egressAllowlist.js";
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

/**
 * Asked wherever a request may leave this computer, beside `trustFor`: with a proxy that AMC cannot use, nothing goes around
 * it. A number inside the network stays inside, so a service that somebody named by its number still works.
 */
export function assertProxyUsable(address: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!/^https?:/i.test(address) || !URL.canParse(address)) return;
  const { hostname, port, protocol } = new URL(address), { direct, problem } = readCompanyNetwork(env), number = hostname.replace(/^\[|\]$/g, "");
  if (problem === null || goesDirect(hostname, port || (protocol === "http:" ? "80" : "443"), direct) || (isIP(number) !== 0 && isNonPublicAddress(number))) return;
  throw new LlmError(`${problem} Nothing was sent.`, "PROXY_UNREADABLE");
}

/** The same before a question to an AI company. It also stops a program that started without the proxy. */
export function assertWayOut(address: string, env: NodeJS.ProcessEnv = process.env): void {
  assertProxyUsable(address, env);
  const { hostname, port } = new URL(address), { proxy, direct } = readCompanyNetwork(env);
  if (proxy === null || env.NODE_USE_ENV_PROXY === "1" || goesDirect(hostname, port || "443", direct)) return;
  throw new LlmError(`This program runs without the proxy ${shownProxy(proxy)} that this computer names. Start it with the command amc. Nothing was sent.`, "PROXY_UNREADABLE");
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
