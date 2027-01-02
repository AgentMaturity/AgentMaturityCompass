#!/usr/bin/env node
/**
 * Start-up entry for the `amc` command (package.json "bin"). It changes no command: whatever it loads runs the same code
 * as `node dist/cli.js`, so output and exit codes are the same. process.argv[1] stays this file, so a program that AMC
 * starts from itself begins just as quickly.
 *
 * Loading is most of what a command costs (cli.js brings about 2,500 files). An installed AMC therefore starts
 * dist/amc-program.cjs, the same files packed into one (src/packedProgram.ts says when). Otherwise dist/cli.js loads, with
 * a resolver for AMC's own relative imports inside dist/: one directory listing per folder instead of a file lookup and
 * package scope search per import. Anything it does not recognise as an existing plain file under a real (not symlinked)
 * dist folder goes to Node's own resolver, so a missing module fails with Node's own error.
 *
 * `--version` on its own prints the version without loading the program. The only start-up check that path ran was
 * the database engine guard (storage/nativeGuard.js); it runs here too, first, as it does for cli.js. Nothing else
 * ran for --version before commander printed it: no agent-mode, trust, vault or config check (those run in the
 * preAction hook and in command actions, which --version never reached).
 *
 * Where a company lets requests out only through its proxy, the command starts once more with the names that Node needs
 * (net/companyNetwork.ts), because Node reads them only at its start. Without a proxy nothing starts twice.
 */
import * as nodeModule from "node:module";
import { readdirSync, realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { packedProgram } from "./packedProgram.js";

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--version" || args[0] === "-V")) {
  await import("./storage/nativeGuard.js");
  const { amcVersion } = await import("./version.js");
  // As commander does for its version option: write to stdout, then exit 0.
  process.stdout.write(`${amcVersion}\n`);
  process.exit(0);
}

// Node asks this name at every connection. Taken out here, no part of AMC and no program that it starts sees it.
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.stderr.write("AMC checks every certificate. It ignores NODE_TLS_REJECT_UNAUTHORIZED in your shell.\n");
}

const { networkEnvironment, startAgain } = await import("./net/companyNetwork.js");
// A command that an AI typed must not choose the way of AMC's requests.
const network = process.env.AMC_STARTED_BY_AI ? process.env : networkEnvironment(process.env);
if (network !== process.env) startAgain(network);

const packed = packedProgram();
// Node 20 does not have this function.
const { registerHooks } = nodeModule as Partial<typeof nodeModule>;
const distUrl = new URL("./", import.meta.url).href;
const plainFiles = new Map<string, Set<string> | null>();

/** True only for an existing regular file in a dist folder that is its own real path. */
function isPlainDistFile(url: URL): boolean {
  const path = fileURLToPath(url);
  const dir = dirname(path);
  let names = plainFiles.get(dir);
  if (names === undefined) {
    try {
      names = realpathSync(dir) === dir
        ? new Set(readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name))
        : null;
    } catch {
      names = null;
    }
    plainFiles.set(dir, names);
  }
  return names?.has(basename(path)) ?? false;
}

if (packed !== null) packed.cli();
else registerHooks?.({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js")
      && context.parentURL?.startsWith(distUrl) && context.conditions.includes("import")) {
      const url = new URL(specifier, context.parentURL);
      // package.json says "type": "module" and dist/ holds no other package.json, so every .js file there is ESM.
      if (url.href.startsWith(distUrl) && !url.search && !url.hash && isPlainDistFile(url)) {
        return { url: url.href, format: "module", shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  }
});

if (packed === null) await import("./cli.js");
