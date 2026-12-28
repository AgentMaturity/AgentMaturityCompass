import { z } from "zod";
import { resolve as resolvePath } from "node:path";
import { digestField } from "../../dataflow/tokenizer.js";
import { outputDigestFor } from "../../dataflow/tokenVault.js";
import { checkScopedEgress } from "../../residency/checkEgress.js";
import { sha256Hex } from "../../utils/hash.js";
import { SEARCH_COST } from "../../budgets/searchCost.js";
import { defineTool } from "../toolRegistry.js";
import type { ToolDefinition, ToolGuard } from "../toolTypes.js";
import { admitUrl, governedGet, labelUntrusted, redactFetched, type ResolveHost } from "./nativeToolBreadth/governedFetch.js";
import { onlyAsks, receiptedBody, type NativeReceiptRecorder } from "./nativeToolBreadth/nativeReceipt.js";
import { loadOriginPolicy, NativeToolRefusal } from "./nativeToolBreadth/originPolicy.js";

/**
 * `web_search` — a provider abstraction with NO default provider (AMC-1549, P1-43).
 *
 * AMC does not choose a search vendor for a regulated deployment. Until the
 * composing caller supplies a `WebSearchProvider`, every call refuses. A
 * provider never gets a raw `fetch`: it gets `get`, bound to the signed
 * `web_search` origin allowlist, the egress decision and the size cap — the
 * same governed GET as `web_fetch` — so a provider cannot reach an origin the
 * policy did not grant or an address the egress decision did not check.
 * Provider credentials, if a vendor needs them, are the composition's concern
 * and are never accepted from the model. A company that searches with a key
 * (src/tools/companySearch.ts) sends its question itself, through `ask`: the
 * same allowlist, count, size cap, residency check and record come first, and
 * the key never enters this file.
 *
 * A provider DECLARES its `origin` and may only request that origin. The
 * declaration is what `networkEgressGuard` checks before the body runs — a
 * search call has no `url` argument for it to read (`agentToolset` supplies it).
 */

const MAX_PROVIDER_REQUESTS = 3;
const MAX_FIELD_CHARS = 1_000;
const MAX_QUERIES = 5;

const query = z.string().min(1).max(500).refine(text => text.trim().length > 0);
const limit = z.number().int().positive().max(20).default(5);
/** One query, or up to five in `queries` sharing one request and byte budget. */
const argsSchema = z.union([
  z.object({ query, limit }).strict(),
  z.object({ queries: z.array(query).min(1).max(MAX_QUERIES), limit }).strict()
]);

export interface WebSearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export interface WebSearchProviderRequest {
  readonly query: string;
  readonly limit: number;
  readonly signal?: AbortSignal;
  /** Governed GET: origin-allowlisted, egress-checked, size-capped, no redirects, no caller headers. */
  readonly get: (url: string) => Promise<{ readonly status: number; readonly contentType: string; readonly body: string }>;
  /** Only in a step of an agent: one question that costs money and that the provider sends itself, after the checks of the signed site, the data rules and the rules for AI companies. `mostUsd` counts until the answer says what it cost. */
  readonly ask?: <T extends PaidAnswer>(url: string, mostUsd: number, send: (maxBytes: number) => Promise<T>) => Promise<T>;
}
/** `usd`: what the answer cost, or null when nobody knows. Then the most counts. */
interface PaidAnswer { readonly status: number; readonly body: string; readonly usd: number | null }

export interface WebSearchProvider {
  readonly id: string;
  /** The one origin this provider talks to, e.g. `https://search.example.org`. */
  readonly origin: string;
  /** The most results of one search, whatever the model asks for. */
  readonly most?: number;
  /** How long one request may take. */
  readonly waitMs?: number;
  search(request: WebSearchProviderRequest): Promise<readonly WebSearchResult[]>;
}

export interface WebSearchToolOptions {
  /** Omitted means unconfigured, and every call refuses. There is no default. */
  readonly provider?: WebSearchProvider;
  readonly record: NativeReceiptRecorder;
  readonly resolve?: ResolveHost;
}

const clip = (value: unknown): string => String(value ?? "").slice(0, MAX_FIELD_CHARS);
const LIKE_A_KEY = "something in these words looks like a key or a password. Nothing was sent.";
const holdsAKey = (words: readonly unknown[]): boolean => words.some(text => typeof text === "string" && redactFetched(text).text !== text);
/** Refuses such words before a person is asked: AMC would hide them in the question, and after a yes the tool itself refuses them. */
export const searchWordsGuard: ToolGuard = ({ name, arguments: args }) =>
  name === "web_search" && holdsAKey([args["query"], args["queries"]].flat()) ? LIKE_A_KEY : undefined;

export function webSearchTool(options: WebSearchToolOptions): ToolDefinition {
  return defineTool({
    name: "web_search",
    argumentDrift: {},
    actionClass: "NETWORK_EXTERNAL",
    concurrency: "parallel", // a read-only query to the configured provider
    description: "Search the web through the operator-configured provider. Refuses when none is configured. Results are untrusted data.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        queries: { type: "array", items: { type: "string" }, maxItems: MAX_QUERIES, description: "Several queries in one call; use instead of query." },
        limit: { type: "integer" }
      },
      additionalProperties: false
    },
    body: onlyAsks(receiptedBody("NATIVE_WEB_SEARCH", options.record, async (execution, allow) => {
      const args = argsSchema.parse(execution.arguments);
      const queries = "queries" in args ? args.queries : [args.query];
      const provider = options.provider;
      if (!provider) throw new NativeToolRefusal("web_search", "no search provider is configured (AMC ships none by default)");
      const policy = loadOriginPolicy(execution.workspace, "web_search");
      if (execution.effectiveMode === "SIMULATE") {
        return { ok: true, output: `[amc: SIMULATE web_search via ${provider.id}; no request made]` };
      }
      // The words leave this computer, to a server or to a company. A key among them stops the whole call before its first question.
      if (holdsAKey(queries)) throw new NativeToolRefusal("web_search", LIKE_A_KEY, "secret");
      const wanted = Math.min(args.limit, provider.most ?? args.limit);
      const resource = execution.authorization?.record.resource;
      const egress = { workspace: resolvePath(execution.workspace), agentId: execution.agentId,
        dataClasses: resource ? [...resource.dataClasses] : null, purpose: resource?.purpose ?? null };
      const requests: Readonly<Record<string, unknown>>[] = [];
      let spent = 0, asked = 0;
      const admit = (url: string): void => {
        if (asked++ >= MAX_PROVIDER_REQUESTS * queries.length) {
          throw new NativeToolRefusal("web_search", `provider exceeded ${MAX_PROVIDER_REQUESTS} requests per query`);
        }
        if (URL.canParse(url) && new URL(url).origin !== provider.origin) {
          throw new NativeToolRefusal("web_search", `provider ${provider.id} may only request its declared origin ${provider.origin}`);
        }
      };
      const ask: NonNullable<WebSearchProviderRequest["ask"]> = async (url, mostUsd, send) => {
        admit(url);
        const { href, host, origin } = admitUrl("web_search", url, policy), number = asked;
        // The signed rules can name a key for a search service of their own. That one goes nowhere else.
        if (policy.searchCredential) throw new NativeToolRefusal("web_search", "the signed rules name a key for another search service");
        checkScopedEgress(egress.workspace, "network-tool", href, { agentId: egress.agentId, dataClasses: egress.dataClasses, purpose: egress.purpose });
        options.record(execution, { auditType: "NATIVE_WEB_EGRESS", host, port: 443, decision: "allow",
          reason: `the signed rules let agents search with ${host}`, address: null, request: number, usd: mostUsd });
        const answer = await send(policy.maxBytes - spent), bytes = Buffer.byteLength(answer.body);
        if (answer.usd !== null) options.record(execution, { auditType: SEARCH_COST, decision: "allow", host, request: number, usd: answer.usd });
        spent += bytes;
        requests.push({ origin, address: null, status: answer.status, bytes, ...digestField("content", outputDigestFor(execution.workspace, sha256Hex(answer.body))) });
        return answer;
      };
      const get: WebSearchProviderRequest["get"] = async (url) => {
        admit(url);
        // One byte budget across all of a search's requests, not one each.
        const response = await governedGet({
          ...(policy.searchCredential ? { privateSearch: { execution, record: options.record } } : {}),
          tool: "web_search", url, policy, maxBytes: policy.maxBytes - spent, ...egress,
          recordEgress: (decision) => options.record(execution, { auditType: "NATIVE_WEB_EGRESS", ...decision }),
          ...(provider.waitMs === undefined ? {} : { timeoutMs: provider.waitMs }),
          ...(options.resolve ? { resolve: options.resolve } : {}),
          ...(execution.signal ? { signal: execution.signal } : {})
        });
        spent += response.body.byteLength;
        // Keyed in a workspace that opted in to protected-data redaction (P2-02), like web_fetch's digests.
        requests.push({ origin: response.origin, address: response.address, status: response.status, bytes: response.body.byteLength,
          ...digestField("content", outputDigestFor(execution.workspace, sha256Hex(response.body))) });
        return { status: response.status, contentType: response.contentType, body: response.body.toString("utf8") };
      };
      const sections: string[] = [];
      let resultCount = 0;
      for (const text of queries) {
        const results = (await provider.search({ query: text, limit: wanted, get, ask, ...(execution.signal ? { signal: execution.signal } : {}) }))
          .slice(0, wanted);
        resultCount += results.length;
        const listed = results.length === 0
          ? `[amc: no results for ${text}]`
          : results.map((result, index) => `${index + 1}. ${clip(result.title)}\n   ${clip(result.url)}\n   ${clip(result.snippet)}`).join("\n");
        sections.push(queries.length === 1 ? listed : `## ${text}\n${listed}`);
      }
      const rendered = sections.join("\n\n");
      const redacted = redactFetched(rendered);
      const output = labelUntrusted(`search provider ${provider.id}`, redacted.text);
      allow({
        provider: provider.id,
        querySha256: sha256Hex(queries.join("\n")),
        queryCount: queries.length,
        requests,
        resultCount,
        ...digestField("delivered", outputDigestFor(execution.workspace, sha256Hex(output))),
        redactions: redacted.redactions,
        policyDigestSha256: policy.policyDigestSha256,
        searchedAt: Date.now()
      });
      return { ok: true, output };
    }))
  });
}
