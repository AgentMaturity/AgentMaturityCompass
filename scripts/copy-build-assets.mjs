import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { build } from "esbuild";

// Use Node filesystem operations so a source build does not require POSIX utilities on Windows.
const root = fileURLToPath(new URL("../", import.meta.url));
await build({
  entryPoints: [join(root, "src/attest/replyCheckerWorker.ts")],
  outfile: join(root, "dist/reply-checker.cjs"),
  bundle: true, platform: "node", format: "cjs", target: "node20", legalComments: "inline"
});
await build({
  entryPoints: [join(root, "packages/verifier/src/index.ts")],
  outfile: join(root, "dist/diagnostic-verifier.mjs"),
  bundle: true, platform: "node", format: "esm", target: "node20"
});
const recordHint = join(root, "src/console/assets/a4RecordHint.ts");
for (const [source, destination] of [
  ["src/console/pages", "dist/console/pages"],
  ["src/console/assets", "dist/console/assets"],
  ["src/dashboard/archive/templates", "dist/dashboard/templates"],
  ["src/dashboard/components", "dist/dashboard/components"],
]) {
  const target = join(root, destination);
  rmSync(target, { recursive: true, force: true });
  cpSync(join(root, source), target, { recursive: true, filter: file => file !== recordHint });
}
// Use the same evidence ID detector as draft review and pairing. The web view has no access to server modules.
await build({
  entryPoints: [recordHint],
  outfile: join(root, "dist/console/assets/a4RecordHint.js"),
  bundle: true, platform: "browser", format: "esm", target: "es2021", legalComments: "inline"
});
// Export only the Python client's declared files. Never include local caches,
// virtual environments or build directories from a developer's checkout.
const { generatePythonSdkPackage } = await import("../dist/sdk/pythonSdkGenerator.js");
const pythonSdk = generatePythonSdkPackage(join(root, "sdk/python"));
const pythonTarget = join(root, "dist/sdk/python");
// Rebuild the generated tree from the allowlist so a renamed module never ships twice.
rmSync(pythonTarget, { recursive: true, force: true });
for (const file of pythonSdk.files) {
  const path = join(pythonTarget, file.path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, file.content);
}
// The paste screen loads this matcher before showing a place to enter a reply.
// It shares the rule schema with the signer and has no signer or transport.
await build({
  stdin: { resolveDir: root, contents: `export { replyRules } from "./src/attest/replyCheckSchema.ts";
    export { exactReplyBytes } from "./src/attest/replyTextFile.ts";
    export { replyRuleFile } from "./src/attest/replyRuleFile.ts";
    export { replyEvidenceBytes } from "./src/attest/replyEvidence.ts";
    export { matchReplyRules } from "./src/attest/replyTerms.ts";` },
  outfile: join(root, "dist/console/assets/a4LocalChecks.js"),
  bundle: true, platform: "browser", format: "esm", target: "es2021", minify: true, legalComments: "inline"
});

// The view-only demo never asks a workspace for project or provider access.
// Ship only the public fictional examples, with the same rules as a real trial.
const { industryStarters } = await import("../dist/a4/industryStarters.js");
const examples = industryStarters().map(({ id, name, stationId, task, example, check, never, examplePhrase, exampleChecks }) =>
  ({ id, name, stationId, task, example, check, never, rules: { include: examplePhrase, ...exampleChecks } }));
await build({
  stdin: { resolveDir: root, contents: `import { sampleReplies } from "./scripts/website-starter-replies.mts";
    export const examples = ${JSON.stringify(examples)}.map(row => ({ ...row, reply: sampleReplies[row.id] }));` },
  outfile: join(root, "dist/console/assets/a4Examples.js"),
  bundle: true, platform: "browser", format: "esm", target: "es2021", legalComments: "inline"
});

// A single downloadable file. Embed the CLI's strict run schema and pin the exact script in the offline page.
const checker = join(root, "dist/console/assets/check-evidence.html");
const schema = await build({
  stdin: { resolveDir: root, contents: `export * from "./src/attest/offlineChecker.ts";
    export { readReplyText, replyFileLimit } from "./src/attest/replyTextFile.ts";
    export { replayReplyRules } from "./src/attest/replyRuleFile.ts";
    export { replyRuleLabels } from "./src/console/assets/a4TrialChecks.js";` },
  bundle: true, write: false, platform: "browser",
  format: "iife", globalName: "AMCManifest", minify: true, target: "es2021", legalComments: "inline"
});
const template = readFileSync(checker, "utf8");
if (!template.includes("/* AMC_SCHEMA */") || !template.includes("'sha256-AMC_CHECKER'")) throw new Error("Missing offline checker source markers.");
const html = template.replace("/* AMC_SCHEMA */", () => schema.outputFiles[0].text);
const script = html.split("<script>")[1].split("</script>")[0];
const hash = createHash("sha256").update(script).digest("base64");
writeFileSync(checker, html.replace("'sha256-AMC_CHECKER'", `'sha256-${hash}'`));

// Render the same verifier inside the desktop window. Studio's policy allows external scripts
// from this origin only. The page makes no API calls and the integrity pin covers the same bytes.
const desktopChecker = template
  .replace("'sha256-AMC_CHECKER'", "'self'")
  .replace("<main>", '<main>\n<p><a href="../a4?try=1">Back to Build an agent</a></p>')
  .replace(/<script>[\s\S]*?<\/script>/, `<script src="./desktop-check.js" integrity="sha256-${hash}"></script>`);
writeFileSync(join(dirname(checker), "desktop-check.js"), script);
writeFileSync(join(dirname(checker), "desktop-check.html"), desktopChecker);
mkdirSync(join(root, "dist/trust"), { recursive: true });
cpSync(join(root, "website/tokens.css"), join(root, "dist/console/assets/tokens.css"));
cpSync(join(root, "src/trust/amc-distrust.json"), join(root, "dist/trust/amc-distrust.json"));
mkdirSync(join(root, "dist/acp"), { recursive: true });
cpSync(join(root, "vendor/acp-schema/schema.json"), join(root, "dist/acp/acp-schema.json"));
// P2-37: A4 projects its IntegrationClaims from the adapter claim manifests at runtime (src/a4/assemblePaths.ts), and
// docs/ and qualification/ are not in the package: ship each manifest with its qualification record and that folder's
// receipt.json, at their repository paths, so the loader checks the same hashes. A missing file is copied as missing
// (the loader reports it and the claim is not enforced).
const claims = join(root, "dist/adapter-claims");
rmSync(claims, { recursive: true, force: true });
const manifestDir = "docs/adapters/manifests";
for (const name of readdirSync(join(root, manifestDir)).filter((entry) => entry.endsWith(".json")).sort()) {
  const file = `${manifestDir}/${name}`;
  let receipt = null;
  try { receipt = JSON.parse(readFileSync(join(root, file), "utf8")).receipt; } catch { /* the loader reports a manifest that is not JSON */ }
  const paths = [file, ...(typeof receipt === "string" && /^qualification\/[\w.-]+\/[\w.-]+\.json$/.test(receipt) ? [receipt, `${dirname(receipt)}/receipt.json`] : [])];
  for (const path of paths.filter((candidate) => existsSync(join(root, candidate)))) {
    mkdirSync(join(claims, dirname(path)), { recursive: true });
    cpSync(join(root, path), join(claims, path));
  }
}
for (const entry of ["dist/cli.js", "dist/amc.js"]) if (existsSync(join(root, entry))) chmodSync(join(root, entry), 0o755);
