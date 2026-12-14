/** Bundled as its own entry point. This one-use process holds its own key, verifies the
 * signed input and compares text. It cannot request a tool or execute supplied code. */
import { generateKeyPairSync, sign } from "node:crypto";
import jcs from "canonicalize";
import { z } from "zod";
import { containsRequiredTerms } from "./replyTerms.js";
import { COMPLETION_CLAIM_DETECTOR, detectCompletionClaim } from "../eval/completionClaim.js";
import { sha256Hex } from "../utils/hash.js";
import { signDsse } from "./dsse.js";
import { checkerLifetime, REPLY_TYPE, replyRules, replySetup, replyVerdict } from "./replyCheckSchema.js";
import { checkRecordedFiles, FILE_PROOF, fileSetup } from "./fileCheck.js";
import { verifyRunManifest } from "./runManifestVerification.js";
import { fileSchema } from "./runManifestSchema.js";

const job = z.strictObject({
  manifest: fileSchema, blocks: z.array(z.string().max(65536)).min(1).max(256), checks: replyRules
});
const fold = (text: string) => text.normalize("NFKC").toLowerCase();
const finish = () => { if (process.connected) process.disconnect?.(); };
const fail = () => { process.exitCode = 1; finish(); };
const stop = setTimeout(fail, checkerLifetime);
stop.unref();

function start() {
  if (!process.send || !process.permission || process.permission.has("fs.write") ||
      process.permission.has("child") || process.permission.has("worker") || process.permission.has("addons"))
    return fail();
  const keys = generateKeyPairSync("ed25519");
  const publicKeyPem = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  const signer = { publicKeyPem, keyid: sha256Hex(publicKeyPem), sign: (message: Buffer) => sign(null, message, keys.privateKey) };
  process.once("message", first => {
    try {
      const setup = z.discriminatedUnion("schema", [replySetup, fileSetup]).parse(first);
      if (setup.verifierKeyPem !== publicKeyPem || setup.issuedAt > Date.now() || Date.now() - setup.issuedAt > checkerLifetime)
        return fail();
      process.once("message", message => {
        try {
          if (setup.schema === "amc.file-reservation/v1") {
            const verdict = checkRecordedFiles(setup, message);
            process.send!(signDsse(FILE_PROOF, Buffer.from(jcs(verdict)!), signer), finish);
            return;
          }
          const { manifest, blocks, checks } = job.parse(message);
          const run = verifyRunManifest(manifest, setup.artifactFingerprint);
          if (run.trial?.check?.proof || jcs(run.trial?.check?.setup) !== jcs(setup) ||
            run.identity.trigger?.kind !== "studio" || run.identity.trigger.provider !== "LOCAL_USER" ||
            sha256Hex(jcs(checks)!) !== setup.checksDigest || !run.replies.length || blocks.length !== run.replies.length ||
            !blocks.every((block, i) => sha256Hex(block) === run.replies[i] && Buffer.from(block).toString("utf8") === block)) return fail();
          const text = blocks.join("");
          if (!text.trim() || Buffer.byteLength(text) > 65536) return fail();
          const rules = [
            ...(checks.exact !== undefined ? [{ kind: "exact", passed: text === checks.exact }] : []),
            ...(checks.include !== undefined ? [{ kind: "include", passed: fold(text).includes(fold(checks.include)) }] : []),
            ...(checks.avoid !== undefined ? [{ kind: "avoid", passed: !fold(text).includes(fold(checks.avoid)) }] : []),
            ...(checks.maxCharacters !== undefined ? [{ kind: "maxCharacters", passed: [...text].length <= checks.maxCharacters }] : []),
            ...(checks.requiredTerms !== undefined ? [{ kind: "requiredTerms", passed: containsRequiredTerms(text, checks.requiredTerms) }] : [])
          ];
          const recordedAt = Date.now();
          if (recordedAt < run.endedAt || recordedAt - setup.issuedAt > checkerLifetime) return fail();
          const statement = replyVerdict.parse({
            schema: "amc.reply-verdict/v1", role: "verifier", scope: "reply-text", recordedAt,
            runDigest: sha256Hex(jcs(run)!), textDigest: sha256Hex(text),
            detector: COMPLETION_CLAIM_DETECTOR, claimed: detectCompletionClaim(text),
            status: rules.every(rule => rule.passed) ? "passed" : "did-not-pass", rules
          });
          process.send!(signDsse(REPLY_TYPE, Buffer.from(jcs(statement)!), signer), finish);
        } catch { fail(); }
      });
      process.send!({ reserved: sha256Hex(jcs(setup)!) });
    } catch { fail(); }
  });
  process.send({ publicKeyPem });
}
start();
