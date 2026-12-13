import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { verifyGateReceipt } from "./lib/releaseGateReceipt.mjs";

const day = 86400000;
function checkDates(catalogue, now) {
  if (catalogue?.schema !== "amc-model-pricing/1" || !Object.keys(catalogue.models ?? {}).length || !Number.isFinite(now)) {
    throw Error("No dated catalogue to check");
  }
  for (const [id, row] of Object.entries(catalogue.models)) {
    const date = Date.parse(row.pricingAsOf + "T00:00:00Z");
    if (row.model !== id || !row.pricingSource?.trim() || !Number.isFinite(date) ||
        new Date(date).toISOString().slice(0, 10) !== row.pricingAsOf ||
        ![row.inputPer1kTokens, row.outputPer1kTokens].every(n => Number.isFinite(n) && n >= 0)) {
      throw Error("Invalid pricing metadata for " + id);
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
