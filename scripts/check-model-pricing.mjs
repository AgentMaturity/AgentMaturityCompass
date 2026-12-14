import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { verifyGateReceipt } from "./lib/releaseGateReceipt.mjs";

const day = 86400000;
const dateOf = value => {
  const parsed = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : NaN;
};
const validPrice = n => Number.isFinite(n) && n >= 0;
const validRates = rate => rate && validPrice(rate.inputPer1kTokens) && validPrice(rate.outputPer1kTokens)
  && [rate.cacheReadPer1kTokens, rate.cacheWritePer1kTokens].every(n => n == null || validPrice(n));
function validSchedule(row, date, now) {
  if (!validRates(row) || row.pricingFreshness !== "verified") return false;
  if (row.inputAccounting !== undefined && (row.inputAccounting !== "uncached-and-read" ||
      row.cacheWritePer1kTokens !== null || !validPrice(row.cacheReadPer1kTokens) || row.tiers != null)) return false;
  if (row.tiers != null) {
    if (row.peak != null || !Array.isArray(row.tiers) || !row.tiers.length) return false;
    let previous = 0;
    for (const [index, tier] of row.tiers.entries()) {
      if (!validRates(tier)) return false;
      const ceiling = tier.upToInputTokens;
      if (index === row.tiers.length - 1) {
        if (ceiling !== null) return false;
      } else if (!Number.isSafeInteger(ceiling) || ceiling <= previous) return false;
      previous = ceiling;
    }
  }
  if (row.peak != null && !validRates(row.peak)) return false;
  if (row.through == null) return row.successor == null;
  const end = dateOf(row.through);
  if (!(end >= date)) return false;
  if (row.successor == null) return now < end + day;
  return !row.tiers && !row.peak && validRates(row.successor) && dateOf(row.successor.effective) === end + day;
}

function checkDates(catalogue, now) {
  if (catalogue?.schema !== "amc-model-pricing/1" || !Object.keys(catalogue.models ?? {}).length || !Number.isFinite(now)) {
    throw Error("No dated catalogue to check");
  }
  for (const [id, row] of Object.entries(catalogue.models)) {
    const date = dateOf(row?.pricingAsOf);
    if (!id || row?.model !== id || typeof row.pricingSource !== "string" || !row.pricingSource.trim() ||
        !Number.isFinite(date) || !validSchedule(row, date, now)) {
      throw Error("Invalid or expired pricing metadata for " + id);
    }
    if (date > now) throw Error("Pricing is dated in the future for " + id);
    if (Math.floor((now - date) / day) > 90) throw Error("Pricing older than 90 days for " + id);
  }
}

export async function checkPrices(catalogue, authentication, publicKey, now = Date.now()) {
  checkDates(catalogue, now);
  if (!await verifyGateReceipt(catalogue, authentication, publicKey)) throw Error("Pricing signature does not match the supplied trust root");
  return Object.keys(catalogue.models).length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { parseJson } = await import("../packages/verifier/dist/packages/verifier/src/strictJson.js");
  const catalogue = parseJson(readFileSync("src/product/modelPricing.catalog.json"));
  checkDates(catalogue, Date.now());
  const built = readFileSync("dist/product/modelPricing.catalog.json");
  const { canonicalize } = await import("../dist/utils/json.js");
  if (canonicalize(parseJson(built)) !== canonicalize(catalogue)) throw Error("The built pricing catalogue differs from source");
  const { AMC_PRICING_SIGNATURE_FILE: sig, AMC_PRICING_PUBLIC_KEY_FILE: key } = process.env;
  if (!sig || !key) throw Error("Set AMC_PRICING_SIGNATURE_FILE and AMC_PRICING_PUBLIC_KEY_FILE");
  console.log("Checked model prices:", await checkPrices(catalogue, parseJson(readFileSync(sig)), readFileSync(key, "utf8")));
}
