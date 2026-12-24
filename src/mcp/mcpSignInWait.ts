/**
 * A sign-in to a tool service that a person began on the page. The page cannot wait minutes for one answer, so AMC waits
 * here, in memory, and the page asks how far it is with a random word. One sign-in at a time for each program of a person.
 * What the page gets is an address of the service, its rights, or why it did not work. Never the token or the code.
 */
import { randomBytes } from "node:crypto";
import { StepRefusal } from "../studio/localOwner.js";
import { whyMcpFailed } from "./mcpCheck.js";
import type { McpLook } from "./mcpLook.js";
import { McpReviewStopped, signInForMcpTools, type McpToolsRead } from "./mcpReviewSteps.js";
import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";

const FORGET_MS = 15 * 60_000;
export type McpSignInNews =
  /** The service wants to know which program asks, and the person has not allowed that yet. */
  | { readonly state: "name"; readonly host: string }
  /** The person signs in at this address. `more`: they did once already, and the service wants more rights now. */
  | { readonly state: "open"; readonly address: string; readonly host: string; readonly rights: readonly string[]; readonly more: boolean }
  | { readonly state: "done"; readonly read: McpToolsRead; readonly config: NativeMcpConfiguration }
  | { readonly state: "failed"; readonly why: string; readonly locked: boolean };
export interface McpSignInJob { readonly look: McpLook; readonly name: string; readonly news: McpSignInNews }
interface Job { readonly look: McpLook; readonly name: string; readonly userId: string; readonly began: number; readonly stop: AbortController; news?: McpSignInNews }
const jobs = new Map<string, Job>();

const AGAIN = "Press Sign in to start again.";
/** Why it did not work, for the page. AMC's own sentences (src/mcp/oauth) name parts of the protocol and commands, so none of them goes on as it is. */
function why(error: unknown): string {
  const said = whyMcpFailed(error instanceof McpReviewStopped ? error.cause : error);
  if (/not completed in time/.test(said)) return `Nobody finished the sign-in, so nothing changed. ${AGAIN}`;
  if (/did not grant access/.test(said)) return `The service did not let AMC in, or you said no there. Nothing changed. ${AGAIN}`;
  if (/expected state|issuer \(iss\)|no authorization code/.test(said)) return `The answer did not belong to the sign-in that you started, so AMC threw it away. ${AGAIN}`;
  if (/belongs to an AI company/.test(said)) return "The sign-in of this service belongs to an AI company, and AMC does not make itself known there. Nothing changed. Ask the service for a key, and add it with that key.";
  if (/no dynamic client registration/.test(said)) return "This service signs in only programs that it knows, and it does not know AMC. Ask the service for a key, and add it with that key.";
  if (/failed or timed out|could not be read/.test(said)) return `AMC could not reach the sign-in of this service. Check your internet connection. ${AGAIN}`;
  if (/private or non-public/.test(said)) return "The sign-in of this service leads to an address inside a private network, so AMC did not go there. Nothing changed.";
  if (/request refused|token was refused|with its tools/.test(said)) return `The service did not show its tools after the sign-in. ${AGAIN}`;
  return "AMC and this service could not agree on a way to sign in. Nothing changed. Ask the service for a key, and add it with that key.";
}

/** Begins, and comes back as soon as there is something for the person: the address, the question about the name, or an end. */
export async function beginMcpSignIn(userId: string, name: string, look: McpLook, mayTellName: boolean): Promise<string> {
  const { target } = look, now = Date.now(), word = randomBytes(24).toString("base64url"), stop = new AbortController();
  for (const [old, job] of jobs) {
    if (now - job.began > FORGET_MS || (job.userId === userId && job.name === name && job.look.target.workspace === target.workspace)) { job.stop.abort(); jobs.delete(old); }
  }
  const job: Job = { look, name, userId, began: now, stop };
  jobs.set(word, job);
  let asked = "", opened = 0;
  await new Promise<void>(first => {
    const tell = (news: McpSignInNews) => { job.news = news; first(); };
    void signInForMcpTools(target, {
      open: url => {
        const address = new URL(url), rights = (address.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
        tell({ state: "open", address: address.href, host: address.host, rights, more: opened++ > 0 });
      },
      // The tick was for the host that stood beside it. Another one is a new question.
      mayRegister: host => { const yes = mayTellName && look.nameTo === host; asked = yes ? "" : host; return Promise.resolve(yes); }, signal: stop.signal
    }).then(({ config, ...read }) => tell({ state: "done", read, config }),
      (error: unknown) => tell(asked ? { state: "name", host: asked } : { state: "failed", why: why(error), locked: error instanceof McpReviewStopped && error.step === "record" }));
  });
  return word;
}

/** How far it is, for the person who began it. What comes after `open` is told once. */
export function mcpSignInNews(word: string, userId: string, workspace: string): McpSignInJob {
  const job = jobs.get(word);
  if (!job?.news || job.userId !== userId || job.look.target.workspace !== workspace) throw new StepRefusal(409, "MCP_SIGN_IN_ENDED", `This sign-in has ended. ${AGAIN}`);
  if (job.news.state !== "open") jobs.delete(word);
  return { look: job.look, name: job.name, news: job.news };
}
export function stopMcpSignIn(word: string, userId: string, workspace: string): McpLook {
  const { look } = mcpSignInNews(word, userId, workspace);
  jobs.get(word)?.stop.abort();
  jobs.delete(word);
  return look;
}
