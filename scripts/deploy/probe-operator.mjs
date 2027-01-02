// For isolated deployment checks only. Pipe this program into the Studio container.
// Capture both lines of stdout privately. Never print the second line to a job log.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = process.env.AMC_WORKSPACE_DIR || "/data/amc";
const [, , action, user] = process.argv;
const run = (...args) => {
  const result = spawnSync("amc", ["user", ...args], { cwd, stdio: "ignore", timeout: 60000 });
  if (result.status !== 0) throw new Error("The workspace could not " + args[0] + " the test operator.");
};

if (!/^amc-probe-[a-f0-9]{24}$/.test(user ?? "")) throw new Error("Invalid test operator name.");
if (action === "create") {
  const username = user;
  const password = randomBytes(24).toString("base64url");
  const dir = mkdtempSync(join(tmpdir(), "amc-check-"));
  const file = join(dir, "password");
  try {
    writeFileSync(file, password, { mode: 0o600, flag: "wx" });
    run("add", "--username", username, "--role", "OPERATOR", "--password-file", file);
  } finally {
    // Retire the temporary cleartext credential immediately after account creation.
    unlinkSync(file);
    rmdirSync(dir);
  }
  process.stdout.write(username + "\n" + password + "\n");
} else if (action === "revoke") {
  // An AMC before 2.0 asks nothing here and does not know --yes. A rollback check runs both.
  try { run("revoke", user, "--yes"); } catch { run("revoke", user); }
} else {
  throw new Error("Choose create or revoke with a test operator name.");
}
