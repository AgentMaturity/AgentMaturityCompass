import { success } from "../cliFormat.js";
import type { Command } from "commander";
import chalk from "chalk";
import { API_ROUTE_REGISTRY } from "./index.js";

function routePath(prefix: string): string {
  return prefix === "/api/v1/health" ? prefix : `${prefix}/*`;
}

/** Said before a key is shown, because no Studio HTTP route checks these keys. */
const KEYS_NOT_ACCEPTED =
  "Studio does not accept API keys: no HTTP route checks them. Use a console session or the admin token header (see docs/API_SURFACES.md).";

function formatTimestamp(ts: number | null): string {
  return ts === null ? "never" : new Date(ts).toISOString();
}

export function registerApiCommands(program: Command): void {
  const apiCmd = program.command("api").description("REST API management");

  apiCmd
    .command("status")
    .description("Show API integration status")
    .action(async () => {
      const protectedRoutes = API_ROUTE_REGISTRY.filter((route) => route.auth === "protected").length;
      const publicRoutes = API_ROUTE_REGISTRY.filter((route) => route.auth === "public").length;

      console.log(chalk.bold("AMC REST API v1"));
      console.log(`  Route families: ${API_ROUTE_REGISTRY.length} (${protectedRoutes} protected, ${publicRoutes} public)`);
      console.log("  Base path: /api/v1/");
      console.log("  Integrated into Studio server at :3212");

      const net = await import("node:net");
      const alive = await new Promise<boolean>((resolve) => {
        const sock = net.createConnection({ port: 3212, timeout: 1000 }, () => {
          sock.destroy();
          resolve(true);
        });
        sock.on("error", () => resolve(false));
        sock.on("timeout", () => {
          sock.destroy();
          resolve(false);
        });
      });
      if (alive) {
        console.log(chalk.green("OK Studio is running on port 3212."));
      } else {
        console.log(chalk.yellow("WARN Studio is not running on port 3212. Start with: amc up"));
      }
    });

  apiCmd
    .command("routes")
    .description("List all available REST API route families")
    .action(() => {
      console.log(chalk.bold("\nAMC REST API v1 - Route Families\n"));
      for (const route of API_ROUTE_REGISTRY) {
        for (const prefix of route.prefixes) {
          const methods = route.methods.join(",");
          const methodText = methods.padEnd(18);
          const pathText = routePath(prefix).padEnd(34);
          const authText = route.auth.padEnd(9);
          console.log(
            `  ${chalk.bold.cyan(methodText)} ${chalk.reset(pathText)} ${chalk.gray(authText)} ${chalk.gray(route.validationPolicy)} ${route.description}`
          );
        }
      }
      console.log("");
      console.log(chalk.gray("  Base URL: http://localhost:3212"));
      console.log(chalk.gray("  Auth:     a protected route accepts only a console session (the cookie of the sign-in) or the"));
      console.log(chalk.gray("            x-amc-admin-token header, whose value is in .amc/studio/admin.token;"));
      console.log(chalk.gray("            some routes accept only a console session. Agent and lease credentials cannot call /api/v1,"));
      console.log(chalk.gray("            and there is no scoped service credential."));
      console.log(chalk.gray("  Docs:     amc api docs | docs/API_REFERENCE.md"));
      console.log("");
    });

  apiCmd
    .command("start")
    .description("Start the AMC API server (alias for 'amc up')")
    .option("--port <port>", "port number", "3212")
    .action(async (opts: { port?: string }) => {
      console.log(chalk.bold("\nStarting AMC API Server...\n"));
      console.log(chalk.gray("  The API is served by AMC Studio. Starting it now.\n"));
      const { runStudioForeground } = await import("../studio/studioSupervisor.js");
      await runStudioForeground({ workspace: process.cwd(), apiPort: Number(opts.port) || 3212 });
    });

  apiCmd
    .command("docs")
    .description("Show API reference documentation summary and link")
    .action(() => {
      console.log(chalk.bold("\nAMC API Reference\n"));
      console.log("  Full docs: docs/API_REFERENCE.md (in your AMC install directory)");
      console.log("  Online:    https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/API_REFERENCE.md");
      console.log("");
      console.log(chalk.bold("  Quick start:"));
      console.log(`  1. Start Studio:      ${success("amc up")}`);
      console.log(`  2. Workspace status:  ${success("printf 'x-amc-admin-token: %s\\n' \"$(cat .amc/studio/admin.token)\" | curl -H @- http://localhost:3212/api/v1/config/status")}`);
      console.log(`  3. List all routes:   ${success("amc api routes")}`);
      console.log("");
      console.log(chalk.bold("  Authentication:"));
      console.log("  A protected /api/v1 route accepts only a console session (sign in to the console; the session is");
      console.log("  the cookie of the sign-in) or the x-amc-admin-token header, whose value is in .amc/studio/admin.token;");
      console.log("  some routes accept only a console session. The example reads the header from standard input so");
      console.log("  the token does not appear in curl's argument list.");
      console.log("  The admin token is the workspace's administrative credential. Keep its file private to the account");
      console.log("  that runs Studio (Studio creates it with mode 600), and keep it on that machine.");
      console.log("  Agent and lease credentials cannot call /api/v1, and there is no scoped service credential.");
      console.log("  Public legacy bridge endpoints redirect to /bridge/openai/v1/*.");
      console.log("");
      console.log(chalk.bold("  Response format:"));
      console.log("  All responses are JSON. Errors use { error: string, code?: string }.");
      console.log("");
    });

  // Keep explicit local store commands available to existing scripts. No HTTP route accepts these keys.
  const keyCmd = apiCmd.command("key", { hidden: true }).description("Manage a local API key store. Studio does not accept these keys.");

  keyCmd
    .command("create")
    .description("Create an API key and show the secret once. Studio does not accept API keys.")
    .option("--scope <scope>", "read-only|write|admin", "read-only")
    .option("--label <label>", "human-readable label")
    .option("--expires-in <duration>", "30m, 12h, 90d, 4w, or never", "never")
    .option("--json", "Output as JSON", false)
    .action(async (opts: { scope: string; label?: string; expiresIn?: string; json?: boolean }) => {
      const { createApiKeyForCli } = await import("../auth/apiKeyCli.js");
      const result = createApiKeyForCli({
        workspace: process.cwd(),
        scope: opts.scope,
        label: opts.label,
        expiresIn: opts.expiresIn
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(chalk.bold("\nAMC API key created\n"));
      console.log(`  Key ID:     ${result.keyId}`);
      console.log(`  Label:      ${result.record.label}`);
      console.log(`  Scope:      ${result.record.scope}`);
      console.log(`  Expires:    ${formatTimestamp(result.record.expiresTs)}`);
      console.log(`  Store:      ${result.storePath}`);
      console.log("");
      console.log(`  ${KEYS_NOT_ACCEPTED}`);
      console.log("");
      console.log(chalk.yellow("  API key (shown once):"));
      console.log(`  ${result.apiKey}`);
      console.log("");
      console.log(chalk.gray(`  ${result.note}`));
    });

  keyCmd
    .command("list")
    .description("List programmatic API keys without printing secrets")
    .option("--json", "Output as JSON", false)
    .action(async (opts: { json?: boolean }) => {
      const { listApiKeysForCli } = await import("../auth/apiKeyCli.js");
      const result = listApiKeysForCli({ workspace: process.cwd() });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(chalk.bold("\nAMC API keys\n"));
      console.log(`  ${KEYS_NOT_ACCEPTED}`);
      console.log("");
      if (result.keys.length === 0) {
        console.log(chalk.gray("  No API keys found."));
        console.log(chalk.gray(`  Store: ${result.storePath}`));
        console.log("");
        return;
      }
      for (const key of result.keys) {
        console.log(
          `  ${chalk.bold(key.keyId)} ${key.scope.padEnd(9)} ${key.status.padEnd(7)} ${key.prefix.padEnd(16)} ${key.label}`
        );
        console.log(chalk.gray(`    created=${formatTimestamp(key.createdTs)} expires=${formatTimestamp(key.expiresTs)} lastUsed=${formatTimestamp(key.lastUsedTs)}`));
      }
      console.log("");
      console.log(chalk.gray(`  Store: ${result.storePath}`));
      console.log("");
    });

  keyCmd
    .command("revoke")
    .description("Revoke a programmatic API key")
    .argument("<keyId>", "API key ID")
    .option("--json", "Output as JSON", false)
    .action(async (keyId: string, opts: { json?: boolean }) => {
      const { revokeApiKeyForCli } = await import("../auth/apiKeyCli.js");
      const result = revokeApiKeyForCli({ workspace: process.cwd(), keyId });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(chalk.green(`API key revoked: ${result.record.keyId}`));
      console.log(chalk.gray(`  Store: ${result.storePath}`));
    });
}
