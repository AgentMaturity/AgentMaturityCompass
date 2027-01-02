/**
 * AMC MCP Server
 *
 * Exposes AMC trust scoring, guide, compliance, and transparency capabilities
 * to any MCP-compatible AI coding assistant via the Model Context Protocol.
 *
 * Supported clients: Claude Code, Cursor, GitHub Copilot, Windsurf, Kiro,
 * VS Code (MCP extension), Codex, IntelliJ with Junie.
 *
 * Transport: stdio (default) — runs as a subprocess of the IDE
 *
 * Usage:
 *   amc mcp serve
 *
 * Quick config for Claude Code (.mcp.json in the project root):
 *   { "mcpServers": { "amc": { "command": "amc", "args": ["mcp", "serve"] } } }
 */

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { listAgents } from "../fleet/registry.js";
import {
  generateTransparencyReport,
  renderTransparencyReportMarkdown,
  renderTransparencyReportJson,
  trustScoreText,
  type AgentTransparencyReport,
} from "../transparency/transparencyReport.js";
import { claimFields, claimKindFromTrustTier, claimKindLabel, type ClaimKind } from "../claims/eligibility/index.js";
import { effectiveTrustTier } from "../claims/evidenceProvenance.js";
import { industryPackClaim } from "../claims/claimEligibilityService.js";
import { getPackById, INDUSTRY_PACKS } from "../domains/industryPacks.js";
import { QUESTIONNAIRE_NOTICE } from "../domains/questionnaireLabel.js";
import { runRowsOfAgent } from "../diagnostic/runReportResolution.js";
import { resolveAgentId } from "../fleet/paths.js";
import { openLedger } from "../ledger/ledger.js";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { createIncidentStore } from "../incidents/incidentStore.js";
import { clockListing, loadIncidentClocks, parseIsoTimestamp, parseStation } from "../incidents/incidentClockEvents.js";
import { parseWindowToMs } from "../utils/time.js";
import { agentRunClaim, unboundClaim, withClaim } from "./mcpClaimOutput.js";
import { a4ToolMetadata, registerA4Tools } from "./a4Tools.js";
import { INDUSTRY_PACK_TOOL_METADATA, registerIndustryPackTools } from "./industryPackTools.js";
import { generateComplianceReport } from "../compliance/complianceEngine.js";
import { LOOK_ABOUT, LOOK_TOOL, LOOK_WORDS, lookAbout, lookText } from "../surfaces/lookTool.js";
import { normalizeFrameworkName } from "../compliance/frameworks.js";

// ---------------------------------------------------------------------------
// Simple in-process rate limiter
// ---------------------------------------------------------------------------
class RateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private timestamps: number[] = [];

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  check(): boolean {
    const now = Date.now();
    this.timestamps = this.timestamps.filter((t) => now - t < this.windowMs);
    if (this.timestamps.length >= this.maxRequests) return false;
    this.timestamps.push(now);
    return true;
  }

  reset(): void {
    this.timestamps = [];
  }
}

const rateLimiter = new RateLimiter(60_000, 60); // 60 requests per minute

/** Reset rate limiter state (for test isolation). */
export function resetRateLimiter(): void {
  rateLimiter.reset();
}

function enforceRateLimit(): void {
  if (!rateLimiter.check()) {
    throw new Error("Rate limit exceeded — max 60 requests per minute. Please slow down.");
  }
}

function getPackageVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "../../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };
    return pkg.version;
  } catch {
    return "0.0.0";
  }
}
const PKG_VERSION = getPackageVersion();

const COMPLIANCE_WINDOW = "30d", COMPLIANCE_FRAMEWORKS = ["EU_AI_ACT", "ISO_42001", "NIST_AI_RMF", "SOC2", "ISO_27001"];

const currentLevel = (report: AgentTransparencyReport): string => report.identity.trustScore === null ? "Not measured" : `${report.identity.maturityLabel} (${trustScoreText(report)})`;

/** One line per framework, from the report that `amc compliance report` makes. Where AMC could evaluate nothing it says so, and gives no number of gaps. */
function complianceLine(workspace: string, agentId: string, name: string): string {
  const framework = normalizeFrameworkName(name);
  if (framework === null) return `- ${name}: AMC does not know this framework. \`amc compliance report\` lists the ones it knows.`;
  const { coverage } = generateComplianceReport({ workspace, agentId, framework, window: COMPLIANCE_WINDOW });
  const open = coverage.notEvaluated + coverage.unknown, total = coverage.evaluated + open;
  return coverage.evaluated === 0 ? `- ${framework}: not measured. AMC could evaluate none of its ${total} categories.`
    : `- ${framework}: ${coverage.missing} failed, ${coverage.satisfied + coverage.partial} passed, ${open} not evaluated, of ${total} categories.`;
}

function validateWorkspace(workspace: string): string {
  const ws = resolve(workspace);
  const amcDir = join(ws, ".amc");
  if (!existsSync(amcDir)) {
    throw new Error(`Not an AMC workspace: ${ws} (missing .amc directory)`);
  }
  return ws;
}

// ---------------------------------------------------------------------------
// Server bootstrap
// ---------------------------------------------------------------------------

export const MCP_TOOL_METADATA = [
  { name: "amc_list_agents", description: "List all AMC-registered agents with trust status (read-only)", input: "{ workspace?: string }" },
  { name: "amc_quickscore", description: "Get trust score and maturity level (L1-L5, 0-100) (read-only)", input: "{ agentId: string, workspace?: string }" },
  { name: "amc_get_guide", description: "Get prioritized improvement guide with CLI commands (read-only)", input: "{ agentId: string, workspace?: string }" },
  { name: "amc_check_compliance", description: "Check compliance gaps (EU_AI_ACT, ISO_42001, NIST_AI_RMF, SOC2, ISO_27001) (read-only)", input: "{ agentId: string, frameworks?: string[], workspace?: string }" },
  { name: "amc_transparency_report", description: "Full Agent Transparency Report (read-only)", input: "{ agentId: string, format?: 'md'|'json', workspace?: string }" },
  { name: "amc_score_sector_pack", description: "Score agent against an industry Sector Pack (read-only)", input: "{ packId: string, responses: Record<string, number> }" },
  { name: "amc_score_agent", description: "Score an agent's trust dimensions with detailed breakdown (read-only)", input: "{ agentId: string, window?: string, workspace?: string }" },
  { name: "amc_list_evidence", description: "List evidence events from the ledger for a time window (read-only)", input: "{ window?: string, limit?: number, workspace?: string }" },
  { name: "amc_query_diagnostic", description: "Query the latest diagnostic run report (read-only)", input: "{ agentId: string, workspace?: string }" },
  { name: "amc_get_recommendations", description: "Get actionable recommendations for improving agent maturity (read-only)", input: "{ agentId: string, workspace?: string }" },
  { name: "amc_incident_clocks", description: "List a stored incident's regulatory reporting clocks for a station (read-only)", input: "{ incidentId: string, station: string, now?: string, workspace?: string }" },
  { name: LOOK_TOOL, description: "What the eight products and A4 say about an agent right now, in numbers (read-only)", input: "{ about?: 'all'|'score'|'shield'|'enforce'|'vault'|'watch'|'comply'|'fleet'|'passport'|'a4', agentId?: string, workspace?: string }" },
  ...INDUSTRY_PACK_TOOL_METADATA,
  ...a4ToolMetadata(),
];

/** Registers the 22 tools (17 under AMC_A4_PREVIEW=0) and the agent resource without a transport, so tests can connect in memory. */
export function createAmcMcpServer(defaultWorkspace = process.cwd()): McpServer {
  const lookWorkspace = resolve(defaultWorkspace), lookAgent = resolveAgentId(lookWorkspace);
  const server = new McpServer({
    name: "amc",
    version: PKG_VERSION,
  });

  // -------------------------------------------------------------------------
  // Tool: amc_list_agents
  // -------------------------------------------------------------------------
  server.tool(
    "amc_list_agents",
    "List all AMC-registered AI agents in the workspace with their current trust status. (read-only)",
    {
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const agents = listAgents(ws).map((a) => ({ agentId: a.id, ...claimFields(agentRunClaim(ws, a.id)) }));
        const listing = unboundClaim("mcp:amc_list_agents", "runtime_observation");
        if (agents.length === 0) {
          return withClaim("This fleet has no agents yet. Open a terminal in this folder and run `amc agent add`.", listing, { agents });
        }
        const rows = agents.map((a) => `- ${a.agentId} (latest run: ${claimKindLabel(a.claimKind)})`).join("\n");
        return withClaim(`Found ${agents.length} agent(s):\n${rows}\n\nRun amc_transparency_report for full trust details on any agent.`,
          listing, { agents });
      } catch (err) {
        return {
          content: [
            { type: "text", text: `Error listing agents: ${(err as Error).message}` },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_quickscore
  // -------------------------------------------------------------------------
  server.tool(
    "amc_quickscore",
    "Get the current AMC trust score and maturity level for an AI agent. Returns L1-L5 score per dimension and an overall trust score (0-100). (read-only)",
    {
      agentId: z.string().describe("Agent ID to score"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ agentId, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const report = generateTransparencyReport(agentId, ws);
        const dims = report.dimensions
          .map((d) => `  • ${d.name}: ${d.label} (${d.level}/5)`)
          .join("\n");

        const text = [
          `## AMC Trust Score: ${agentId}`,
          ``,
          `**Overall:** ${report.identity.maturityLabel} · Trust Score: ${trustScoreText(report)}`,
          `**Evidence standing:** ${report.identity.evidenceStanding}`,
          `**Risk Tier:** ${report.identity.riskTier}`,
          `**Last Assessed:** ${report.identity.lastAssessed}`,
          ``,
          `**Dimensions:**`,
          dims || "  (No dimension scores yet — run `amc quickscore` first)",
          ``,
          report.topPriorities.length > 0 && report.topPriorities[0]
            ? `**Top Priority:** ${report.topPriorities[0].action}\n  → \`${report.topPriorities[0].command}\``
            : "",
        ]
          .filter(Boolean)
          .join("\n");

        return withClaim(text, agentRunClaim(ws, agentId));
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `Could not score agent "${agentId}": ${(err as Error).message}\n\nMake sure the agent is registered with \`amc init\` and has at least one run.`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_get_guide
  // -------------------------------------------------------------------------
  server.tool(
    "amc_get_guide",
    "Get a prioritized improvement guide for an AI agent. Returns the top actions to improve trust score with specific CLI commands to run. (read-only)",
    {
      agentId: z.string().describe("Agent ID to guide"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ agentId, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const report = generateTransparencyReport(agentId, ws);
        const priorities = report.topPriorities;

        if (priorities.length === 0) {
          return withClaim(`Agent "${agentId}" has no immediate improvement priorities — either fully assessed or no run data yet.\n\nRun: amc guide --agent ${agentId}`,
            agentRunClaim(ws, agentId));
        }

        const items = priorities
          .map(
            (p, i) =>
              `${i + 1}. **${p.action}**\n   Impact: ${p.impact}\n   Command: \`${p.command}\``
          )
          .join("\n\n");

        return withClaim(`## AMC Improvement Guide: ${agentId}\n\nCurrent: ${currentLevel(report)}\n\n${items}\n\nFull guide: \`amc guide --agent ${agentId}\``,
          agentRunClaim(ws, agentId));
      } catch (err) {
        return {
          content: [
            { type: "text", text: `Error generating guide: ${(err as Error).message}` },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_check_compliance
  // -------------------------------------------------------------------------
  server.tool(
    "amc_check_compliance",
    "Check an AI agent for compliance gaps against regulatory frameworks. Supported frameworks: EU_AI_ACT, ISO_42001, NIST_AI_RMF, SOC2, ISO_27001. (read-only)",
    {
      agentId: z.string().describe("Agent ID to check"),
      frameworks: z
        .array(z.string())
        .optional()
        .describe(
          "Compliance frameworks to check (default: all). Options: EU_AI_ACT, ISO_42001, NIST_AI_RMF, SOC2, ISO_27001"
        ),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace"),
    },
    async ({ agentId, frameworks, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      const asked = frameworks?.length ? frameworks : COMPLIANCE_FRAMEWORKS;

      try {
        const report = generateTransparencyReport(agentId, ws);
        return withClaim(
          [
            `## AMC Compliance Check: ${agentId}`,
            ``,
            ...asked.map((name) => complianceLine(ws, agentId, name)),
            ``,
            `This counts the evidence of the last ${parseInt(COMPLIANCE_WINDOW, 10)} days. A failed category is a gap. AMC does not rank gaps as critical or high.`,
            ``,
            `To see each category and what it needs:`,
            `\`amc compliance report --framework ${normalizeFrameworkName(asked[0]!) ?? "EU_AI_ACT"} --agent ${agentId}\``,
            ``,
            `Current trust level: ${report.identity.maturityLabel}. It is a separate result and says nothing about a law or a standard.`,
          ].join("\n"),
          // Which controls apply to the agent is not known here, so the answer as a whole claims no result.
          unboundClaim(`compliance:${agentId}`, "runtime_observation", true));
      } catch (err) {
        return {
          content: [
            { type: "text", text: `Compliance check failed: ${(err as Error).message}` },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_transparency_report
  // -------------------------------------------------------------------------
  server.tool(
    "amc_transparency_report",
    "Generate an Agent Transparency Report — a complete picture of what an AI agent does, what it can access, what decisions it can make autonomously, and its trust evidence. Essential for AI governance, audits, and compliance reviews. (read-only)",
    {
      agentId: z.string().describe("Agent ID to report on"),
      format: z
        .enum(["md", "json", "markdown"])
        .optional()
        .describe("Output format: md/markdown (default) or json"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace"),
    },
    async ({ agentId, format, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const report = generateTransparencyReport(agentId, ws);
        const fmt = format === "json" ? "json" : "markdown";
        const text =
          fmt === "json"
            ? renderTransparencyReportJson(report)
            : renderTransparencyReportMarkdown(report);

        return withClaim(text, agentRunClaim(ws, agentId));
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `Failed to generate transparency report: ${(err as Error).message}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_score_sector_pack
  // -------------------------------------------------------------------------
  server.tool(
    "amc_score_sector_pack",
    "Score an AI agent against an AMC Sector Pack for a specific industry vertical. Sector Packs provide regulatory-grounded assessment for 41 industry sub-verticals across 7 stations (Environment, Health, Wealth, Education, Mobility, Technology, Governance). Example pack IDs: digital-health-record, clinical-trials, farm-to-fork, freight-3pl-warehouse, dance-of-democracy. (read-only)",
    {
      packId: z
        .string()
        .describe(
          "Sector Pack ID (e.g. digital-health-record, clinical-trials, farm-to-fork, dance-of-democracy)"
        ),
      responses: z
        .record(z.string(), z.number().min(1).max(5))
        .describe(
          "Map of question ID to maturity level (1-5). Get question IDs from the pack definition."
        ),
    },
    async ({ packId, responses }) => {
      enforceRateLimit();
      const pack = getPackById(packId);
      if (!pack) {
        const available = Object.keys(INDUSTRY_PACKS).join(", ");
        return {
          content: [
            {
              type: "text",
              text: `Unknown sector pack: "${packId}"\n\nAvailable packs (${Object.keys(INDUSTRY_PACKS).length}):\n${available}`,
            },
          ],
          isError: true,
        };
      }

      try {
        const { result, claim: envelope } = industryPackClaim(pack, responses);
        const gapList =
          result.complianceGaps.length > 0
            ? result.complianceGaps.slice(0, 5).map((g) => `  ⚠️ ${g}`).join("\n")
            : result.percentage === null ? "  None among the answered questions" : "  ✅ No compliance gaps";

        return withClaim(
          [
            `## AMC Sector Pack Score: ${result.packName}`,
            ``,
            `**Station:** ${result.stationId}`,
            `**Content:** ${result.contentStatus}. ${QUESTIONNAIRE_NOTICE}`,
            result.percentage === null // unanswered questions are not evaluated (packSelfAssessment.ts)
              ? `**Score:** not evaluated: ${result.notEvaluatedQuestionIds.length} of ${result.selfAssessment.total} questions unanswered`
              // The CLI's labels (cli-domain-product-commands.ts): the level is self-reported, the eligible level comes from the claim.
              : `**Score:** ${result.percentage}% (self-reported level L${result.level}) · **Eligible level:** ${result.eligibleLevel === null ? "none" : `L${result.eligibleLevel}`} (self-reported answers cap at L1)`,
            `Self-assessment: ${result.selfAssessment.complete ? "complete" : `incomplete (${result.selfAssessment.answered}/${result.selfAssessment.total} answered)`} (self-reported; not a certification)`,
            `**Risk Tier:** ${result.riskTier}`,
            ``,
            `**Compliance Gaps (questions below L3):**`,
            gapList,
            ``,
            result.complianceGaps.length > 5
              ? `  ...and ${result.complianceGaps.length - 5} more gaps`
              : "",
          ]
            .filter((l) => l !== "")
            .join("\n"),
          envelope);
      } catch (err) {
        return {
          content: [
            { type: "text", text: `Scoring failed: ${(err as Error).message}` },
          ],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_score_agent
  // -------------------------------------------------------------------------
  server.tool(
    "amc_score_agent",
    "Score an agent's trust dimensions with detailed breakdown including layer scores, evidence coverage, and integrity index. (read-only)",
    {
      agentId: z.string().describe("Agent ID to score"),
      window: z.string().optional().describe("Time window (e.g. '14d', '30d')"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ agentId, window, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const report = generateTransparencyReport(agentId, ws);
        const dims = report.dimensions
          .map((d) => `  ${d.name}: L${d.level} (${d.label})`)
          .join("\n");

        const text = [
          `## Agent Score: ${agentId}`,
          ``,
          `Trust Score: ${trustScoreText(report)}`,
          `Maturity: ${report.identity.maturityLabel}`,
          `Risk Tier: ${report.identity.riskTier}`,
          `Evidence standing: ${report.identity.evidenceStanding}`,
          ``,
          `### Dimensions`,
          dims || "  (No dimension data)",
          ``,
          `### Trust Evidence`,
          `Integrity Index: ${report.trustEvidence.integrityIndex ?? "not measured"}`,
          report.trustEvidence.assurancePacksPassed === null ? "Assurance Packs: not measured" : `Assurance Packs: ${report.trustEvidence.assurancePacksPassed}/${report.trustEvidence.assurancePacksCovered} passed`,
          `Window: ${window ?? "14d"}`,
        ].join("\n");

        return withClaim(text, agentRunClaim(ws, agentId));
      } catch (err) {
        return {
          content: [{ type: "text", text: `Score failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_list_evidence
  // -------------------------------------------------------------------------
  server.tool(
    "amc_list_evidence",
    "List evidence events from the AMC ledger for a time window. Returns event IDs, types, timestamps, and trust tiers. (read-only)",
    {
      window: z.string().optional().describe("Time window (e.g. '7d', '30d'). Default: '14d'"),
      limit: z.number().optional().describe("Maximum events to return (default: 50)"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ window, limit, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const windowStr = window ?? "14d";
        const maxEvents = Math.min(limit ?? 50, 200);
        const now = Date.now();
        const windowMs = parseWindowToMs(windowStr);
        const startTs = now - windowMs;

        const ledger = openLedger(ws);
        try {
          const events = ledger.getEventsBetween(startTs, now);
          const limited = events.slice(0, maxEvents).map((e) => {
            const tier = effectiveTrustTier(e, { trustList: null });
            const claimKind: ClaimKind = tier === null ? "synthetic_example" : claimKindFromTrustTier(tier).claimKind;
            return { event: e, claimKind };
          });
          const rows = limited.map(({ event: e, claimKind }) =>
            `- [${new Date(e.ts).toISOString()}] ${e.event_type} id=${e.id.slice(0, 8)}… session=${e.session_id.slice(0, 8)}… claim: ${claimKindLabel(claimKind)}`
          ).join("\n");

          return withClaim([
            `## Evidence Events (${windowStr})`,
            ``,
            `Total: ${events.length} events (showing ${limited.length})`,
            ``,
            rows || "(No events in window)",
          ].join("\n"),
            unboundClaim("mcp:amc_list_evidence", "runtime_observation"),
            { events: limited.map(({ event, claimKind }) => ({ id: event.id, eventType: event.event_type, claimKind })) });
        } finally {
          ledger.close();
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `List evidence failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_query_diagnostic
  // -------------------------------------------------------------------------
  server.tool(
    "amc_query_diagnostic",
    "Query the latest diagnostic run report for an agent. Returns layer scores, question scores, and upgrade actions. (read-only)",
    {
      agentId: z.string().describe("Agent ID to query"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ agentId, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const ledger = openLedger(ws);
        try {
          const agentRuns = runRowsOfAgent(ws, ledger.listRuns(), resolveAgentId(ws, agentId));

          if (agentRuns.length === 0) {
            return withClaim(`No diagnostic runs found for agent "${agentId}". Run \`amc quickscore\` first.`,
              unboundClaim(`diagnostic:${agentId}`, "runtime_observation"));
          }

          const latest = agentRuns[0]!;
          return withClaim([
            `## Latest Diagnostic Run`,
            ``,
            `Run ID: ${latest.run_id}`,
            `Date: ${new Date(latest.ts).toISOString()}`,
            `Status: ${latest.status}`,
            `Window: ${new Date(latest.window_start_ts).toISOString()} → ${new Date(latest.window_end_ts).toISOString()}`,
            `Report Hash: ${latest.report_json_sha256.slice(0, 16)}…`,
            ``,
            `Run \`amc quickscore\` for a full interactive diagnostic.`,
          ].join("\n"),
            agentRunClaim(ws, agentId, latest.run_id));
        } finally {
          ledger.close();
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `Query failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_get_recommendations
  // -------------------------------------------------------------------------
  server.tool(
    "amc_get_recommendations",
    "Get actionable recommendations for improving agent maturity. Returns prioritized actions with specific CLI commands and expected impact. (read-only)",
    {
      agentId: z.string().describe("Agent ID to get recommendations for"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ agentId, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const report = generateTransparencyReport(agentId, ws);
        const priorities = report.topPriorities;

        const dimGaps = report.dimensions
          .filter((d) => d.level < 3)
          .map((d) => `- **${d.name}** is at L${d.level} — target L3+: run \`amc guide --agent ${agentId}\``)
          .join("\n");

        const topActions = priorities
          .slice(0, 5)
          .map((p, i) => `${i + 1}. **${p.action}** (${p.impact})\n   \`${p.command}\``)
          .join("\n\n");

        const text = [
          `## Recommendations: ${agentId}`,
          ``,
          `Current: ${currentLevel(report)}`,
          ``,
          `### Priority Actions`,
          ``,
          topActions || "No immediate actions — agent is well-assessed.",
          ``,
          dimGaps ? `### Dimension Gaps\n\n${dimGaps}` : "",
          ``,
          `### Quick Wins`,
          `- Run \`amc compliance report --framework EU_AI_ACT\` to identify compliance gaps`,
          `- Run \`amc redteam run --agent ${agentId}\` for security assessment`,
          `- Run \`amc benchmark run --agent ${agentId}\` for performance baseline`,
        ].filter(Boolean).join("\n");

        return withClaim(text, agentRunClaim(ws, agentId));
      } catch (err) {
        return {
          content: [{ type: "text", text: `Recommendations failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_look, the same words that an AI in a chat of AMC gets
  // -------------------------------------------------------------------------
  server.tool(
    LOOK_TOOL,
    `${LOOK_WORDS} (read-only)`,
    {
      about: lookAbout.describe(LOOK_ABOUT.description),
      agentId: z.string().optional().describe("Only the agent of this server"),
      workspace: z.string().optional().describe("Only the folder of this server"),
    },
    async ({ about, agentId, workspace }) => {
      enforceRateLimit();
      if ((workspace !== undefined && resolve(workspace) !== lookWorkspace) || (agentId !== undefined && agentId !== lookAgent)) return { content: [{ type: "text", text: "This card belongs to the agent and folder of this server." }], isError: true };
      const ws = validateWorkspace(lookWorkspace), agent = lookAgent;
      if (agent !== "default" && !listAgents(ws).some(({ id }) => id === agent)) return { content: [{ type: "text", text: "This workspace has no agent with this name. amc_list_agents names them." }], isError: true };
      return withClaim(await lookText(ws, agent, about), unboundClaim(`mcp:${LOOK_TOOL}`, "runtime_observation"));
    }
  );

  // -------------------------------------------------------------------------
  // Tool: amc_incident_clocks (P1-17)
  // -------------------------------------------------------------------------
  server.tool(
    "amc_incident_clocks",
    "List a stored incident's regulatory reporting clocks for a station: due dates and status from the signed clock events recorded with `amc incident clocks`. Durations are experimental and not legal advice; AMC does not file notices. (read-only)",
    {
      incidentId: z.string().describe("Incident ID"),
      station: z.string().describe("Station: health, education, environment, mobility, governance, technology or wealth"),
      now: z.string().optional().describe("Evaluation time, ISO 8601 with a zone (default: now)"),
      workspace: z
        .string()
        .optional()
        .describe("Path to the AMC workspace (defaults to current directory)"),
    },
    async ({ incidentId, station, now, workspace }) => {
      enforceRateLimit();
      const ws = validateWorkspace(workspace ?? defaultWorkspace);
      try {
        const domain = parseStation(station);
        const nowTs = now === undefined ? Date.now() : parseIsoTimestamp(now, "now");
        const ledger = openLedger(ws);
        try {
          const store = createIncidentStore(ledger.db);
          store.initTables();
          if (!store.getIncident(incidentId)) {
            return { content: [{ type: "text", text: `Incident not found: ${incidentId}` }], isError: true };
          }
          const listing = clockListing(
            loadIncidentClocks(store, incidentId, domain, nowTs, getPublicKeyHistory(ws, "monitor")), domain, nowTs);
          const rows = listing.clocks.map((clock) =>
            `- ${clock.status} ${clock.clockId} (${clock.instrument} ${clock.article}) due ${clock.dueAt ?? "not started"}`);
          return withClaim([
            `## Regulatory clocks: ${incidentId} (${domain}, at ${listing.now})`,
            ``,
            ...rows,
            ``,
            ...listing.notes.map((note) => `- ${note}`),
          ].join("\n"),
            unboundClaim("mcp:amc_incident_clocks", "runtime_observation", true),
            listing);
        } finally {
          ledger.close();
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `Incident clocks failed: ${(err as Error).message}` }],
          isError: true,
        };
      }
    }
  );

  // -------------------------------------------------------------------------
  // Resource: amc://agent/{agentId}
  // -------------------------------------------------------------------------
  server.resource(
    "agent-transparency",
    new ResourceTemplate("amc://agent/{agentId}", { list: undefined }),
    async (uri, { agentId }) => {
      const ws = defaultWorkspace;
      const id = Array.isArray(agentId) ? agentId[0] : agentId;
      try {
        const report = generateTransparencyReport(String(id), ws);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/markdown",
              text: renderTransparencyReportMarkdown(report),
            },
          ],
        };
      } catch (err) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/plain",
              text: `Could not load agent "${String(id)}": ${(err as Error).message}`,
            },
          ],
        };
      }
    }
  );

  registerIndustryPackTools(server, { beforeCall: enforceRateLimit, workspace: defaultWorkspace,
    allowExecution: process.env.AMC_MCP_ENABLE_INDUSTRY_PACK_TESTS === "1" });
  registerA4Tools(server, { defaultWorkspace, enforceRateLimit, validateWorkspace });
  return server;
}

export async function startMcpServer(workspace?: string): Promise<void> {
  if (workspace) process.chdir(workspace);
  const server = createAmcMcpServer(process.cwd());
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const cleanup = async () => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}
