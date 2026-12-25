import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

/** Keep the test password inside the pod or local runner. Always attempt revocation, even after a lost reply. */
export async function withProbeAccount(run, use) {
  const source = readFileSync(new URL("./probe-operator.mjs", import.meta.url), "utf8");
  const username = "amc-probe-" + randomBytes(12).toString("hex");
  try {
    const create = run("create", username, source);
    const [returned, password] = create.stdout.trim().split("\n");
    if (create.status !== 0 || returned !== username)
      throw new Error("The rehearsal could not create its temporary operator.");
    if (!/^[A-Za-z0-9_-]{32}$/.test(password ?? "")) throw new Error("Invalid test credential.");
    return await use({ username, password });
  } finally {
    if (run("revoke", username, source).status !== 0)
      throw new Error(`Revoke test account ${username} before continuing. The rehearsal could not confirm revocation.`);
  }
}
