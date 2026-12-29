/** An AI that is not there: its program on this computer does not run, or nobody has an AI of this name. A try more changes neither, and a person can. */
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { isLoopbackHttp } from "./loopbackHttp.js";

const STARTS: Readonly<Record<string, string>> = {
  ollama: "Open the Ollama app, or type in another window: ollama serve",
  lmstudio: "Open LM Studio and start its server, or type in another window: lms server start",
  llamacpp: "Start its server in another window: llama-server -m <the file of the AI>",
  vllm: "Start its server in another window: vllm serve <the name of the AI>"
};

/** After this long without a word a person hears what AMC waits for. */
export const LOADS_AFTER_MS = 8_000;
/** The program on this computer that loads its AI into memory with the first question, null for the AI of a company. */
export const programHere = (provider: string): string | null => Object.hasOwn(STARTS, provider) ? aiName(provider) : null;

/** Whether nothing listens at this address of this computer. `connectFailed`: how the connection failed, as the signed record names it. */
export function nobodyListens(address: string | undefined, connectFailed: unknown): boolean {
  if (connectFailed !== "ECONNREFUSED" || address === undefined || !URL.canParse(address)) return false;
  const url = new URL(address);
  return isLoopbackHttp(url) || url.hostname === "localhost";
}

/** One own field of a line that came as JSON. */
export const field = (row: unknown, name: string): unknown => row !== null && typeof row === "object" && Object.hasOwn(row, name) ? (row as Record<string, unknown>)[name] : undefined;

/** What a person does about it, null when this is not the fault. `row`: a fault as `projectNativeRunDiagnostics` tells it. */
export function programAwayWords(row: unknown): string | null {
  const provider = field(row, "programAway"), address = field(row, "origin");
  if (typeof provider !== "string" || typeof address !== "string" || !URL.canParse(address)) return null;
  return `${aiName(provider)} does not run at ${new URL(address).origin}${field(row, "begun") === true ? " now" : ", so nothing was sent"}. ${STARTS[provider] ?? "Start the program with this AI"}`;
}

/** That the AI of this name is not there, null when this is not the fault. Where the others stand depends on the place. */
export function unknownAiWords(row: unknown): string | null {
  const asked = field(row, "asked"), provider = field(asked, "provider"), model = field(asked, "model");
  if (typeof provider !== "string" || typeof model !== "string") return null;
  const who = aiName(provider), name = escapeTerminalControls(model), here = programHere(provider) !== null;
  if (field(field(row, "guidance"), "code") !== "HTTP_404") return `${who} does not know an AI with the name ${name}${here ? "" : ", or your account may not use it"}.`;
  // A program on this computer names a missing AI itself, so any other 404 is about its address.
  return here ? `No AI answers at the address of ${who}. Look at it with: amc models address.` : `${who} does not have ${name} for this question.`;
}
