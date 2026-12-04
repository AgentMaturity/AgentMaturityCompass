import { readFileBounded } from "../../src/utils/boundedRead.js";
import { parseCanonicalJson } from "../../src/utils/json.js";
import { verifyDecisionPacket } from "../../src/experiments/verifyDecisionPacket.js";

try {
  const [packetPath, trustedKey, reportKey, ...extra] = process.argv.slice(2);
  if (!packetPath || !trustedKey || extra.length)
    throw new Error(
      "Usage: node verify.mjs PACKET TRUSTED_PUBLIC_KEY [TRUSTED_REPORT_KEY]"
    );
  const key = (path: string) =>
    readFileBounded(path, 16 * 1024).toString("utf8");
  const packet = parseCanonicalJson(
    readFileBounded(packetPath, 32 * 1024 * 1024)
  );
  console.log(
    JSON.stringify(
      verifyDecisionPacket(
        packet,
        key(trustedKey),
        reportKey ? key(reportKey) : undefined
      ),
      null,
      2
    )
  );
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Verification refused."
  );
  process.exitCode = 1;
}
