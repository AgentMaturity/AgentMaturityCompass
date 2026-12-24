/**
 * CLI handler for `amc mcp` commands
 */

import { Command } from "commander";
import chalk from "chalk";
import { INDUSTRY_PACKS } from "../domains/industryPacks.js";
import { startMcpServer, MCP_TOOL_METADATA } from "./amcMcpServer.js";
import { registerMcpScopeCommands } from "./mcpScopesCli.js";

const CLAUDE_CODE_CONFIG = {
  mcpServers: {
    amc: {
      command: "amc",
      args: ["mcp", "serve"],
      env: {},
    },
  },
};

const CURSOR_CONFIG = {
  mcpServers: {
    amc: {
      command: "amc",
      args: ["mcp", "serve"],
    },
  },
};

// The file `.vscode/mcp.json` keeps its servers under `servers` (github.com/microsoft/vscode-docs, mcp-configuration.md).
const VSCODE_CONFIG = { servers: CURSOR_CONFIG.mcpServers };

const GENERIC_CONFIG = {
  name: "amc",
  description: "Agent Maturity Compass — AI agent trust scoring and governance",
  command: "amc",
  args: ["mcp", "serve"],
  transport: "stdio",
};

// Claude Code reads a project's MCP servers from `.mcp.json` in the project root (https://code.claude.com/docs/en/mcp,
// read 2026-11-15); it does not read `.claude/mcp.json`. `claude mcp add --scope project` writes the same file.
const IDE_CONFIGS: Record<string, { file: string; config: unknown; command?: string; note?: string }> = {
  "Claude Code": { file: ".mcp.json", config: CLAUDE_CODE_CONFIG, command: "claude mcp add --transport stdio --scope project amc -- amc mcp serve" },
  "Cursor": { file: ".cursor/mcp.json", config: CURSOR_CONFIG },
  // docs.windsurf.com now opens docs.devin.ai, which names this file. The key inside it was not checked there.
  "Windsurf": { file: ".devin/mcp_config.json", config: CURSOR_CONFIG, note: "Windsurf's documents now call it Devin Local." },
  "VS Code Copilot": { file: ".vscode/mcp.json", config: VSCODE_CONFIG },
  "Kiro": { file: ".kiro/mcp.json", config: CURSOR_CONFIG },
  // Codex keeps its servers in a TOML file of the person, and its own command writes them there.
  "Codex": { file: "~/.codex/config.toml", config: "[mcp_servers.amc]\ncommand = \"amc\"\nargs = [\"mcp\", \"serve\"]", command: "codex mcp add amc -- amc mcp serve" },
  "Zed": { file: "~/.config/zed/settings.json", config: { context_servers: CURSOR_CONFIG.mcpServers }, note: "When the file has context_servers already, add only the entry amc." },
  "Generic (OpenAI Agents SDK, etc.)": { file: "mcp.json", config: GENERIC_CONFIG },
};

const MCP_TOOLS = MCP_TOOL_METADATA;
const VERIFIED_INSTALL_COMMAND = process.platform === "win32"
  ? "irm https://agentmaturity.co/install.ps1 | iex"
  : "curl -fsSL https://agentmaturity.co/install.sh | sh";

export function registerMcpCommands(program: Command): void {
  const mcp = program
    .command("mcp")
    .description("AMC Model Context Protocol (MCP) server for AI coding assistants, and scoped MCP server configs for the native loop");
  registerMcpScopeCommands(mcp);

  // amc mcp serve
  mcp
    .command("serve")
    .description("Start the AMC MCP server (stdio transport for IDE integration)")
    .option("--workspace <path>", "Default workspace path", process.cwd())
    .option("--research", "Expose only the bounded project trace research reader")
    .option("--research-agent <id>", "Research reader's configured agent")
    .option("--research-project <id>", "Research reader's configured project")
    .option("--session-token-file <path>", "Research reader's private tracked viewer login")
    .action(async (opts: { workspace: string; research?: boolean; researchAgent?: string; researchProject?: string; sessionTokenFile?: string }) => {
      if (opts.research || opts.researchAgent !== undefined || opts.researchProject !== undefined || opts.sessionTokenFile !== undefined) {
        if (!opts.research || !opts.researchAgent || !opts.researchProject || !opts.sessionTokenFile) {
          console.error("Project research requires --research, --research-agent, --research-project and --session-token-file together.");
          process.exitCode = 1;
          return;
        }
        try {
          const { startProjectResearchServer } = await import("./projectResearchServer.js");
          await startProjectResearchServer({ workspace: opts.workspace, agent: opts.researchAgent, project: opts.researchProject, sessionTokenFile: opts.sessionTokenFile });
        } catch {
          console.error("Project research reader could not start. Check its configured scope, viewer session and grant.");
          process.exitCode = 1;
        }
        return;
      }
      try {
        await startMcpServer(opts.workspace);
      } catch (err) {
        console.error(chalk.red(`MCP server failed to start: ${err instanceof Error ? err.message : String(err)}`));
        process.exit(1);
      }
    });

  // amc mcp config
  mcp
    .command("config")
    .description("Print MCP configuration snippets for supported AI coding assistants")
    .option("--ide <name>", "Specific IDE (claude-code, cursor, windsurf, vscode, kiro, codex, zed)")
    .option("--json", "Output as JSON")
    .action((opts: { ide?: string; json?: boolean }) => {
      if (opts.json) {
        console.log(JSON.stringify(IDE_CONFIGS, null, 2));
        return;
      }

      console.log(chalk.bold.cyan("\n🔌 AMC MCP Server Configuration\n"));
      console.log(
        chalk.gray(
          "Paste the appropriate config into your AI coding assistant's MCP config file.\n"
        )
      );

      const ideMap: Record<string, string> = {
        "claude-code": "Claude Code",
        "cursor": "Cursor",
        "windsurf": "Windsurf",
        "vscode": "VS Code Copilot",
        "kiro": "Kiro",
        "codex": "Codex",
        "zed": "Zed",
        "generic": "Generic (OpenAI Agents SDK, etc.)",
      };

      const entries = Object.entries(IDE_CONFIGS);
      const filtered = opts.ide
        ? entries.filter(([name]) => name === ideMap[opts.ide!.toLowerCase()])
        : entries;
      if (opts.ide && filtered.length === 0) {
        console.error(chalk.red(`Unknown IDE: "${opts.ide}". Options: ${Object.keys(ideMap).join(", ")}`));
        process.exit(1);
      }

      for (const [name, { file, config, command, note }] of filtered) {
        console.log(chalk.bold.green(`── ${name}`));
        console.log(chalk.gray(`   File: ${file}${file.includes("/") ? "" : " (in the project's top folder)"}`));
        console.log(chalk.white(typeof config === "string" ? config : JSON.stringify(config, null, 2)));
        if (note) console.log(chalk.gray(`   ${note}`));
        if (command) console.log(chalk.gray(`   Or let ${name} write that file for you: `) + chalk.cyan(command));
        console.log();
      }

      console.log(chalk.bold("\nQuick start:"));
      console.log(chalk.white("  1. Install AMC:  ") + chalk.cyan(VERIFIED_INSTALL_COMMAND));
      console.log(chalk.white("  2. Paste config above into your IDE's MCP config file"));
      console.log(chalk.white("  3. Restart your IDE — AMC tools will appear in the assistant"));
      console.log();
      console.log(
        chalk.gray(
          `Available tools: ${MCP_TOOLS.map((t) => t.name).join(", ")}`
        )
      );
      console.log();
    });

  // amc mcp list-tools
  mcp
    .command("list-tools")
    .description("List all tools exposed by the AMC MCP server")
    .option("--json", "Output as JSON")
    .action((opts: { json?: boolean }) => {
      if (opts.json) {
        console.log(JSON.stringify(MCP_TOOLS, null, 2));
        return;
      }

      console.log(chalk.bold.cyan("\n🛠️  AMC MCP Tools\n"));
      for (const tool of MCP_TOOLS) {
        console.log(chalk.bold.green(`  ${tool.name}`));
        console.log(`    ${chalk.gray(tool.description)}`);
        console.log(`    ${chalk.dim("Input:")} ${chalk.white(tool.input)}`);
        console.log();
      }

      console.log(chalk.bold.cyan("📦 Resources\n"));
      console.log(chalk.bold.green("  amc://agent/{agentId}"));
      console.log(
        `    ${chalk.gray("Full Agent Transparency Report as a markdown resource")}`
      );
      console.log();

      console.log(
        chalk.gray(
          `Sector Packs available via amc_score_sector_pack: ${Object.keys(INDUSTRY_PACKS).length} packs`
        )
      );
    });
}
