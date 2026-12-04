// The smallest finite JSON number supported by Watch is 5e-324. Work on the
// exact decimal spelling stored by Watch, including sub-cent charges and credits.
const decimalPlaces = 324;
export const costScale = 10n ** BigInt(decimalPlaces);
export function costUnits(value: string | number): bigint {
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa!.split(".");
  return (
    BigInt(whole! + fraction) *
    10n ** BigInt(decimalPlaces + Number(exponent) - fraction.length)
  );
}
export function formatUsd(value: bigint): string {
  const digits = (value < 0n ? -value : value)
    .toString()
    .padStart(decimalPlaces + 1, "0");
  const fraction = digits.slice(-decimalPlaces).replace(/0+$/, "");
  return (
    (value < 0n ? "-" : "") +
    digits.slice(0, -decimalPlaces) +
    (fraction ? "." + fraction : "")
  );
}
