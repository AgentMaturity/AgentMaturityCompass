// Asks the AI about the change of a pull request, in a folder made for this run, and keeps the review and its signed records.
// The change is data: it goes to `amc review` as a file, and nothing of it is started here.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const env = process.env;

/** Its words are for the log. */
class Refused extends Error {}
/** One line that GitHub cannot take for a command of its own. */
const plain = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").slice(0, 1000);
/** Twelve questions of ten minutes, and some room. The job in workflow.yml has a little more. */
const LONGEST_MS = 130 * 60_000;
/** Nobody can type a command here, so a missing or wrong key gets the way that works on GitHub. */
const why = words => words.includes("amc credentials set")
  ? "The AI company got no key that it accepts. Put the key into your project on GitHub, under Settings, Secrets and variables, Actions, and name it in the workflow." : words;

function run() {
  if (!/^[a-z0-9-]+\/\S+$/.test(env.AMC_CI_AI ?? "")) throw new Refused("Name the AI in the workflow as company/model, for example ai: anthropic/claude-opus-4-5.");
  const place = realpathSync(env.RUNNER_TEMP), hidden = mkdtempSync(join(place, "amc-review-private-"));
  try {
    const folder = join(hidden, "folder"), home = join(hidden, "home"), kept = mkdtempSync(join(place, "amc-review-"));
    mkdirSync(folder, { mode: 0o700 }); mkdirSync(home, { mode: 0o700 });
    const passphrase = randomBytes(32).toString("base64url"), key = env.AMC_CI_PROVIDER_KEY ?? "";
    const amc = args => spawnSync(process.execPath, [realpathSync(env.AMC_CI_CLI), ...args], { cwd: folder, shell: false, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024, timeout: LONGEST_MS, killSignal: "SIGKILL",
      env: { HOME: home, AMC_HOME: join(home, "amc"), TMPDIR: hidden, PATH: env.PATH, CI: "true", NO_COLOR: "1", LANG: "C.UTF-8", AMC_VAULT_PASSPHRASE: passphrase, ...(key === "" ? {} : { AMC_CI_PROVIDER_KEY: key }) } });
    // What the program prints can hold words of the change, so only its own sentences come into the log.
    if (amc(["init", "--minimal", "--profile", "ci"]).status !== 0) throw new Refused("AMC could not set up a folder for this run.");
    const monitor = sha256(readFileSync(join(folder, ".amc", "keys", "monitor_ed25519.pub")));
    const asked = amc(["review", "--diff", env.AMC_CI_CHANGE, "--ai", env.AMC_CI_AI, "--json", ...(env.AMC_CI_BASE_URL ? ["--base-url", env.AMC_CI_BASE_URL] : []), ...(key === "" ? [] : ["--credential", "AMC_CI_PROVIDER_KEY"])]);
    let said;
    try { said = JSON.parse(asked.stdout); } catch { throw new Refused("AMC ended without a review."); }
    if (!Array.isArray(said.remarks)) throw new Refused(why(said.refusal ?? "AMC ended without a review."));
    if (said.reviewed.length === 0 && said.notReviewed.length > 0) throw new Refused(why(said.problem ?? "The AI gave no answer that AMC can read."));
    const records = [];
    for (const { record } of said.parts) {
      if (record === null) continue;
      const file = `part-${records.length + 1}.json`;
      if (amc(["session", "export", record, "--json", "--out", join(kept, file)]).status !== 0 || amc(["session", "verify-export", join(kept, file), "--expect-monitor", monitor]).status !== 0) throw new Refused("AMC could not keep the signed record of a question.");
      if (env.AMC_CI_INCLUDE_CONTENT === "true" && amc(["session", "export", record, "--json", "--include-content", "--decrypt-content", "--out", join(kept, file.replace(".json", ".html"))]).status !== 0) throw new Refused("AMC could not write the words of a question into a file.");
      records.push(file);
    }
    const { ai, remarks, reviewed, notReviewed, unsure, leftOut, noLines, droppedRemarks } = said;
    const review = Buffer.from(`${JSON.stringify({ version: 1, commit: env.AMC_CI_COMMIT, monitor, ai, remarks, reviewed, notReviewed, unsure, leftOut, noLines, droppedRemarks, problem: said.problem ?? null, records }, null, 2)}\n`);
    writeFileSync(join(kept, "review.json"), review, { flag: "wx", mode: 0o600 });
    for (const name of readdirSync(kept)) {
      const bytes = readFileSync(join(kept, name));
      if ([key, passphrase].some(secret => secret !== "" && bytes.includes(secret))) { rmSync(kept, { recursive: true, force: true }); throw new Refused("A file of this review holds the key. AMC keeps nothing and writes no comment."); }
    }
    appendFileSync(env.GITHUB_OUTPUT, `folder=${kept}\nsha256=${sha256(review)}\n`);
    const words = `AMC review: ${remarks.length} ${remarks.length === 1 ? "remark" : "remarks"}, ${reviewed.length} files reviewed, ${notReviewed.length} not reviewed. The signed records lie in the file amc-review of this run.`;
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${words}\n`);
    console.log(words);
    if (said.problem) console.log(`AMC says: ${plain(said.problem)}`);
  } finally { rmSync(hidden, { recursive: true, force: true }); }
}

try { run(); } catch (error) {
  console.error(`::error::AMC did not review this change. ${error instanceof Refused ? plain(error.message) : "A file of this run could not be read or written."}`);
  process.exitCode = 1;
}
