/** `.amc/ais.yaml`: where questions for the AI companies go (src/llm/workspaceAis.ts), which agent has a key of its own, whether AMC opens pages that people paste, and what a web search may reach. */
import { join } from "node:path";
import { withControlFileLock } from "../../lifecycle/controlFileLock.js";
import { AIS_FILE, AIS_SIGNATURE, AIS_START, AisRefused, AisUntrusted, aisPair, parseAis, readAis, type AisFile } from "../../llm/workspaceAis.js";
import { MOST_SEARCHES, SEARCH_LIMIT } from "../../llm/web/webLimits.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { appendOpsAuditEvent } from "../../ops/audit.js";
import { prepareFileSignatureWithAuditor } from "../../org/orgSigner.js";
import { unlistable } from "../../residency/destinationMatch.js";
import { replaceSignedList } from "../../auth/signedListFiles.js";
import { sha256Hex } from "../../utils/hash.js";
import { agentMarker } from "../../vault/operatorContext.js";
import { keeper } from "./keeper.js";

const CHANGE = "models address";
const changedMeanwhile = (): AisRefused => new AisRefused("Somebody changed this while you read it. Look at it again.");

/** Signs and writes both files, or leaves both as they were. `stillSame` throws when the files are not the ones the owner saw. */
async function write(workspace: string, bytes: Buffer, stillSame: () => void, checkOwner: () => void, note: () => void): Promise<void> {
  const allowed = (): void => { checkOwner(); assertOwnerMode(workspace, CHANGE); };
  allowed();
  parseAis(bytes);
  const signed = await prepareFileSignatureWithAuditor(workspace, join(workspace, AIS_FILE), bytes, "OPS_POLICY", allowed);
  withControlFileLock({ root: join(workspace, ".amc"), name: "ais-pair", operation: () => {
    allowed();
    stillSame();
    signed.assertCurrent();
    note();
    replaceSignedList({ list: join(workspace, AIS_FILE), signature: join(workspace, AIS_SIGNATURE) },
      { list: bytes, signature: Buffer.from(signed.signatureBytes), previousList: aisPair(workspace).body });
  } });
}

/** When an owner signed the file; 0 while there is none, because the usual addresses count from the beginning. Null: the signature does not say it. */
function signedTime(workspace: string): number | null {
  const { signature } = aisPair(workspace);
  if (signature === null) return 0;
  const { signedTs } = JSON.parse(signature.toString("utf8")) as { readonly signedTs?: unknown };
  return typeof signedTs === "number" ? signedTs : null;
}

/** Every company whose questions would go somewhere else than now: also back to the company itself. The owner says yes to that. */
const moved = (before: AisFile, after: AisFile): string[] => [...new Set([...Object.keys(before.ais.addresses), ...Object.keys(after.ais.addresses)])]
  .filter(company => before.ais.addresses[company] !== after.ais.addresses[company]);
/** Every agent whose questions somebody else would pay for than now. */
const paid = (before: AisFile, after: AisFile): string[] => [...new Set([...Object.keys(before.ais.agentKeys), ...Object.keys(after.ais.agentKeys)])]
  .filter(id => before.ais.agentKeys[id] !== after.ais.agentKeys[id]);
const weaker = (before: AisFile, after: AisFile): string[] => [...moved(before, after), ...paid(before, after), ...(after.ais.pages && !before.ais.pages ? ["pages"] : []),
  ...(after.ais.search.service !== "" && after.ais.search.service !== before.ais.search.service ? ["service"] : []), ...(after.ais.search.most > before.ais.search.most ? ["most"] : []), ...before.ais.search.never.filter(site => !after.ais.search.never.includes(site))];

/** Every address of an AI in the file, as it stands there. */
const addressesOf = ({ ais }: AisFile): string[] => [...Object.values(ais.addresses).map(line => line.trim().split(/\s+/)[0]!), ...Object.values(ais.agentKeys).map(line => line.trim().split(/\s+/)[1]!)];
/** A new address has to fit on the signed list of the AIs that may be asked. */
function fits(before: AisFile, after: AisFile): void {
  const known = new Set(addressesOf(before));
  for (const address of addressesOf(after)) {
    const problem = known.has(address) ? null : unlistable(new URL(address));
    if (problem !== null) throw new AisRefused(problem);
  }
}

export const aisKeeper = keeper<AisFile>({
  file: AIS_FILE, make: "amc models address",
  settings: {
    "ai.addresses": {
      at: "ais.addresses", group: "ai", title: "Other addresses for an AI", pro: true,
      help: "Questions for a company go to an address of your firm, with a key for that address. One line for each: anthropic=https://ai.example.org FIRM_AI_API_KEY",
      careful: "Your firm gets the words of every chat with this company. AMC says so wherever the name of the AI stands.",
      find: "base url gateway proxy endpoint azure server own address firm", takesEffect: "now",
      control: { kind: "map", most: 20, longest: 400, default: {} }
    },
    "ai.agent-keys": {
      at: "ais.agentKeys", group: "ai", title: "A key of its own for an agent", pro: true,
      help: "The AI company bills each key for itself, so you see there what an agent costs. One line for each agent and company: shop/anthropic=AGENT_SHOP_ANTHROPIC_API_KEY https://api.anthropic.com",
      careful: "The agent then never uses the usual key. When its own key is gone, its questions wait until an owner puts it right.",
      find: "api key per agent bill cost separate project spend", takesEffect: "now",
      control: { kind: "map", most: 200, longest: 400, default: {} }
    },
    "web.open-pages": {
      at: "ais.pages", group: "workspace", title: "AMC opens pages that people paste",
      help: "When a message in a chat holds an address, AMC offers to read the page. The person sees its words before the AI gets them.",
      careful: "The site gets a request from this computer. The page is the text of a stranger, and AMC marks it so for the AI. AMC never opens an address in your own network.",
      find: "web fetch url link site read browse internet paste", takesEffect: "now",
      control: { kind: "switch", default: false }
    },
    "web.most-searches": {
      at: "ais.search.most", group: "workspace", title: "The most web searches for one answer",
      help: "Nobody here can choose more for a chat with Claude or OpenAI. A person who chose more gets this number.",
      careful: "The company takes about one cent for each search.",
      find: "web search limit number max uses cost", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: MOST_SEARCHES, default: SEARCH_LIMIT }
    },
    "web.search": {
      at: "ais.search.service", group: "workspace", title: "A search service for agents",
      help: "anthropic or openai: this company searches, and your key pays. Or the address of a SearXNG server, like https://search.example.org. Every AI that uses tools can then search the web. Agents search only when What an AI may do names the same site.",
      careful: "Whoever runs this service sees the words that agents search for. Claude and OpenAI take about one cent for each search.",
      find: "web search searxng engine provider server internet own claude openai key brave tavily exa", pro: true, takesEffect: "now",
      control: { kind: "text", longest: 300, default: "" }
    },
    "web.results": {
      at: "ais.search.results", group: "workspace", title: "Results for one search of an agent",
      help: "An agent gets at most this many from the search service. More results are more text for the AI to read.",
      find: "web search searxng number count limit", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 20, default: 5 }
    },
    "web.wait": {
      at: "ais.search.wait", group: "workspace", title: "How long a search of an agent may take",
      help: "After this time AMC gives up, and the agent hears that the search service did not answer. Claude and OpenAI get up to one minute.",
      find: "web search searxng timeout seconds slow", pro: true, takesEffect: "now",
      control: { kind: "number", min: 5, max: 60, unit: "seconds", default: 20 }
    },
    "web.closed-sites": {
      at: "ais.search.never", group: "workspace", title: "Sites that no web search reaches",
      help: "One name for each line, like example.org. It closes every name below it too. It counts for the search of Claude and OpenAI in a chat, for what the search service finds for agents, and for pages that people paste.",
      careful: "The names go to the company of the AI with every question that may search. The tool rules decide which sites an agent opens in a folder.",
      find: "web search block domain blocked forbidden deny list sites", pro: true, takesEffect: "now",
      control: { kind: "list", entries: "site", most: 50, longest: 253, default: [] }
    }
  },
  read: workspace => ({ ...readAis(workspace), signedAt: signedTime(workspace) }),
  parse: parseAis,
  fits,
  weakenings: weaker,
  sign: (workspace, bytes, seen, { checkOwner, note }) => write(workspace, bytes, () => { if (readAis(workspace).digest !== seen) throw changedMeanwhile(); }, checkOwner, note),
  refusal: error => error instanceof AisRefused || error instanceof AisUntrusted ? error.message : null
});

/** Starts the file again with the usual addresses, for an owner whose file does not check out. Nothing of the old file stays in force. */
export async function resetAis(workspace: string): Promise<void> {
  if (agentMarker() !== null) throw new AisRefused("An AI started this AMC, so AMC does not change where questions go. Start AMC yourself and try again.");
  if (process.env.AMC_NO_SIGN === "1") throw new AisRefused("AMC runs without signing here, so it cannot write this file.");
  const bodyOf = (): string | null => { const { body } = aisPair(workspace); return body === null ? null : sha256Hex(body); }, before = bodyOf();
  await write(workspace, AIS_START, () => { if (bodyOf() !== before) throw changedMeanwhile(); }, () => undefined, () => {
    appendOpsAuditEvent({ workspace, auditType: "SETTINGS_CHANGED", severity: "HIGH",
      payload: { ownerUserId: null, through: "terminal", file: AIS_FILE, previousDigest: before ?? "", digest: sha256Hex(AIS_START), changes: [{ id: "ai.addresses", from: null, to: {}, weaker: true }] } });
  });
}
