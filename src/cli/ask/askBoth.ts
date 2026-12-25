import { aiInWords } from "./askAi.js";
import { splitAi } from "../../llm/aiCompanies.js";
import { runAsk, type AskHost, type AskOptions } from "./askRun.js";

/** `amc ask --also <company/model>`: the same question to a second AI. Two whole runs, one after the other, each with its own record. */
export async function askBoth(words: readonly string[], { also, ...opts }: AskOptions & { readonly also: string }, host: AskHost): Promise<void> {
  const wrong = !/^[^/\s]+\/\S+$/.test(also.trim()) ? "Name the second AI in full: --also <company>/<model>, for example --also ollama/llama3.2."
    : opts.continue || opts.from !== undefined ? "Two answers begin two new records. Leave out --continue and --from."
    : opts.tools === "ask" ? "Two AIs would change the same files. Leave out --tools ask."
    : opts.events ? "Two answers cannot share one row of events. Leave out --events or --also." : null;
  if (wrong !== null) { host.error(wrong); host.exit(1); return; }
  const folder = process.cwd(), said = new Set<string>(), codes: number[] = [];
  // The text of a pipe can be read once, and both AIs get it.
  let read: ReturnType<AskHost["readStdin"]> | null = null;
  const shared: AskHost = { ...host, exit: code => { codes.push(code); }, readStdin: (...how) => read ??= host.readStdin(...how),
    ...(opts.json ? {} : { chosen: ai => { host.write(`${codes.length === 0 ? "" : "\n"}${aiInWords(ai)}:\n`); } }) };
  await runAsk(words, { ...opts, tell: undefined }, { ...shared, error: line => { said.add(line); host.error(line); } });
  process.chdir(folder);
  // The address and the key of the first AI are not for the second one.
  const { provider, model } = splitAi(also);
  await runAsk(words, { ...opts, ai: `${provider}/${model}`, provider: undefined, model: undefined, baseUrl: undefined, credential: undefined },
    { ...shared, error: line => { if (!said.has(line)) host.error(line); } });
  host.exit(codes.find(code => code !== 0) ?? 0);
}
