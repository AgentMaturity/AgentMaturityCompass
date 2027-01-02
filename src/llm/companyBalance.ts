/**
 * What is left at an AI company, asked when a person wants to know. Two companies tell it for the key alone: OpenRouter for
 * this key (openrouter.ai/docs/api-reference/limits), DeepSeek for the account (api-docs.deepseek.com/api/get-user-balance);
 * both pages were read on 2026-12-24. The others show it only on their own page. AMC never works it out from its own
 * records, keeps no answer and logs none. An answer in another form than expected gives no number.
 */
import { z } from "zod";
import { aiCompany, type AiCompanyId } from "./aiCompanies.js";
import { assertRulesHere, notAllowed } from "./companyKeys.js";
import { askPath, BrokenKeyError, type CompanyKey } from "./companyRequest.js";
import { hostOf } from "./workspaceAis.js";
import { toErrorMessage } from "../utils/errors.js";

export interface CompanyLeft {
  readonly provider: AiCompanyId;
  readonly name: string;
  /** Whether the company gave a number, or said that there is no limit. */
  readonly known: boolean;
  /** Always a sentence for the person. */
  readonly words: string;
  /** The company's own page. */
  readonly page: string;
  readonly askedAt: string;
}

const money = z.number().min(-1e9).max(1e9);
/** When a limit starts again, as OpenRouter writes it. */
const AGAIN = { daily: " It starts again each day.", weekly: " It starts again each week.", monthly: " It starts again each month." };
const openRouterKey = z.object({ data: z.object({ limit: money.nullable(), limit_remaining: money.nullable(), usage_monthly: money,
  limit_reset: z.enum(Object.keys(AGAIN) as [keyof typeof AGAIN]).nullable().catch(null) }) });
const amount = z.string().regex(/^-?\d{1,9}(?:\.\d{1,12})?$/).transform(Number);
const deepSeekBalance = z.object({ is_available: z.boolean(),
  balance_infos: z.array(z.object({ currency: z.enum(["USD", "CNY"]), total_balance: amount })).min(1).max(4) });

const say = (value: number, currency = "USD"): string => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);

const READERS: Partial<Record<AiCompanyId, { readonly path: string; readonly read: (answer: unknown) => string | null }>> = {
  openrouter: { path: "/api/v1/key", read: answer => {
    const parsed = openRouterKey.safeParse(answer);
    if (!parsed.success) return null;
    const { limit, limit_remaining: left, limit_reset: again, usage_monthly: used } = parsed.data.data;
    const rest = `It used ${say(used)} this month. What your account still has stands on OpenRouter's page.`;
    if (limit === null) return `This key has no limit of its own. ${rest}`;
    return left === null ? null : `The limit of this key leaves ${say(Math.max(0, left))} of ${say(limit)}.${again === null ? "" : AGAIN[again]} ${rest}`;
  } },
  deepseek: { path: "/user/balance", read: answer => {
    const parsed = deepSeekBalance.safeParse(answer);
    if (!parsed.success) return null;
    const { is_available: enough, balance_infos: all } = parsed.data;
    return `Your DeepSeek account has ${all.map(({ currency, total_balance }) => say(total_balance, currency)).join(" and ")} left.${
      enough ? "" : " DeepSeek says that this is not enough for another question."}`;
  } }
};

/** Nothing is asked where the company does not tell it. */
export async function companyLeft(workspace: string, id: AiCompanyId, key: CompanyKey): Promise<CompanyLeft> {
  const { name, usagePage: page } = aiCompany(id), reader = READERS[id];
  const says = (words: string, known = false): CompanyLeft => ({ provider: id, name, known, words, page, askedAt: new Date().toISOString() });
  if (typeof key === "object" && key?.place.own) return says(`Your questions for ${name} go to ${hostOf(key.place)}. ${name} cannot tell what is left there.`);
  if (reader === undefined) return says(`${name} does not tell AMC what is left. Its own page shows it.`);
  try { assertRulesHere(workspace, name); } catch (error) { return says(toErrorMessage(error)); }
  try {
    const { status, answer } = await askPath(workspace, id, key, reader.path);
    if (status === 401 || status === 403) return says(`${name} did not accept this key, so AMC does not know what is left. Test the key.`);
    if (status !== 200) return says(`${name} could not say it just now (its answer was ${status}). Try again in a few minutes.`);
    const words = reader.read(answer);
    return words === null ? says(`${name} answered in a form that AMC does not know, so AMC shows no number. Its own page shows it.`) : says(words, true);
  } catch (error) {
    // The error's own text stays out: a network error can quote the request.
    return says(error instanceof BrokenKeyError ? error.message : notAllowed(error, name)?.words
      ?? `AMC could not reach ${name}. Check your internet connection, then try again.`);
  }
}
