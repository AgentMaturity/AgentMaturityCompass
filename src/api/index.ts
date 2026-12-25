import { handleProgramTasksRoute } from "./programTasksRouter.js";
import { handleMcpServersRoute } from "./mcpServersRouter.js";
import { handleMcpServerAddRoute } from "./mcpServerAddRouter.js";
import { handleMcpServerStepsRoute } from "./mcpServerStepsRouter.js";
/**
 * api/index.ts — Central API route dispatcher.
 *
 * Called from studioServer.ts when pathname starts with /api/v1/.
 * Full CLI parity: all CLI command domains are exposed here.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleUsageRoute } from './usageRouter.js';
import { handleWorkRoute } from './workRouter.js';
import { handleRuntimeNowRoute } from './runtimeNowRouter.js';
import { handleQuietRoute } from './quietRouter.js';
import { handleStandingRoute } from './standingRouter.js';
import { handleShieldRoute } from './shieldRouter.js';
import { handleEnforceRoute } from './enforceRouter.js';
import { handleVaultRoute } from './vaultRouter.js';
import { handleWatchRoute } from './watchRouter.js';
import { handleObserveRoute } from './observeRouter.js';
import { handleScoreRoute } from './scoreRouter.js';
import { handleProductRoute } from './productRouter.js';
import { handleAgentRoute } from './presetProposalRouter.js';
import { handleAssuranceRoute } from './assuranceRouter.js';
import { handleFleetRoute } from './fleetRouter.js';
import { handlePassportRoute } from './passportRouter.js';
import { handleIncidentRoute } from './incidentRouter.js';
import { handleEvidenceRoute } from './evidenceRouter.js';
import { handleFixerRoute } from './fixerRouter.js';
import { handleGatewayRoute } from './gatewayRouter.js';
import { handleConfigRoute } from './configRouter.js';
import { handleDriftRoute } from './driftRouter.js';
import { handleSandboxRoute } from './sandboxRouter.js';
import { handleCiRoute } from './ciRouter.js';
import { handleBenchmarkRoute } from './benchmarkRouter.js';
import { handleWorkflowRoute } from './workflowRouter.js';
import { handleOrgRunRoute } from './orgRunRouter.js';
import { handleFirewallRoute } from './firewallRouter.js';
import { handleKillSwitchRoute, handleRuntimeRoute } from './runtimeRouter.js';
import { handleImporterRoute } from './importerRouter.js';
import { handleStrategyRoute } from './strategyRouter.js';
import { handleGovernorRoute } from './governorRouter.js';
import { handleAdaptersRoute } from './adaptersRouter.js';
import { handleToolsRoute } from './toolsRouter.js';
import { handleSecurityRoute } from './securityRouter.js';
import { handleCanaryRoute } from './canaryRouter.js';
import { handleIdentityRoute } from './identityRouter.js';
import { handleCryptoRoute } from './cryptoRouter.js';
import { handleBomRoute } from './bomRouter.js';
import { handleSignaturesRoute } from './signaturesRouter.js';
import { handleAllowedAisRoute } from './allowedAisRouter.js';
import { handleComplianceRoute } from './complianceRouter.js';
import { handleMemoryRoute } from './memoryRouter.js';
import { handleMetricsRoute } from './metricsRouter.js';
import { handleExportRoute } from './exportRouter.js';
import { admitRequestBody, apiError, apiInternalError, labelResultsOn } from './apiHelpers.js';
import { bindRequestContext, requestContextOf, resolveRequestId } from './requestContext.js';
import { API_RESULT_ROUTES, labelResult, matchResultRoute } from './resultRouteRegistry.js';
import { buildHealthPayload } from './health.js';
import { deprecatedBridgeRoute, sdkVersionPolicy } from '../sdk/versioning.js';
import { handleMarketplaceRoute } from '../marketplace/marketplaceRouter.js';
import { handleDomainProofRoute } from './domainProofRouter.js';
import { chatMessageBytes, handleNativeTasksRoute, type NativeTaskApiContext } from './nativeTasksRouter.js';
import { handleAboutYouRoute } from './aboutYouRouter.js';
import { handleAccountRoute } from './accountRouter.js';
import { handleInstructionsRoute } from './instructionsRouter.js';
import { handleToldRoute } from './toldRouter.js';
import { handleSettingsRoute } from './settingsRouter.js';
import { handleFenceRoute } from './fenceRouter.js';
import { handleChatsRoute } from './chatsRouter.js';
import { handleOperatorRoute } from './operatorRouter.js';
import { handleLifecycleRoute } from './lifecycleRouter.js';
import { handleExampleRoute } from '../studio/exampleRuns.js';
import { handleA4Route } from '../a4/a4Router.js';
import { handleSkillsRoute } from './skillsRouter.js';
import { handleChangesRoute } from './changesRouter.js';
import { handleFoldersRoute } from './foldersRouter.js';
import { handleHooksRoute } from '../extensions/hooksRouter.js';
import { handleAddonsRoute } from './pluginAddons.js';
import { handleBringRoute } from './bringRouter.js';
import { handleKeepingRoute } from './keepingRouter.js';
import { handleHelperKindsRoute } from './helperKindsRouter.js';
import { handleOtherProgramsRoute } from './otherProgramsRouter.js';
import { handleSetupsRoute } from './setupsRouter.js';
import { handleSchedulesRoute } from './schedulesRouter.js';
import { handleProgramPassRoute } from './programPassRouter.js';
import { handleConsoleReadRoute } from './consoleReadRouter.js';

export type ApiAuthPolicy = 'public' | 'protected';
export type ApiValidationPolicy = 'schema-validated' | 'router-local' | 'passthrough';

export interface ApiRouteContext {
  memoryReview?: import("../studio/studioPassword.js").SigningRequest;
  principalId?: string;
  toolhub?: Pick<import("../toolhub/toolhubServer.js").ToolHubService, "commandReviews" | "pendingCommand">;
  workspace: string;
  /** Set only after a Studio owner session passes browser admission for this action. */
  browserOwnerId?: string;
  roles?: ReadonlySet<string>;
  apiToken?: string;
  /**
   * Identity of the authenticated caller, supplied by the auth layer.
   * Never populated from request input — routes that attribute a write to a
   * person must read it from here rather than trusting a body field.
   */
  principal?: string;
  /** True when the caller authenticated with the Studio admin token (a shared secret, not a person), set by the auth layer. */
  adminToken?: boolean;
  /** Trusted authentication layer only: rereads the same credential/current roles before an awaited write returns. */
  revalidateAuthority?: () => boolean;
  /** Present only after Studio has checked native-task browser admission. */
  nativeTasks?: NativeTaskApiContext;
}

export type ApiRouteHandler = (
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  context: ApiRouteContext
) => Promise<boolean>;

export interface ApiRouteDefinition {
  id: string;
  description: string;
  prefixes: readonly string[];
  methods: readonly string[];
  auth: ApiAuthPolicy;
  validationPolicy: ApiValidationPolicy;
  handler: ApiRouteHandler;
}

function workspaceRoute(
  handler: (
    pathname: string,
    method: string,
    req: IncomingMessage,
    res: ServerResponse,
    workspace: string
  ) => Promise<boolean>
): ApiRouteHandler {
  return (pathname, method, req, res, context) => handler(pathname, method, req, res, context.workspace);
}

export const PUBLIC_API_V1_PATHS = new Set<string>([
  '/api/v1/health',
  '/api/v1/chat/completions',
  '/api/v1/completions',
  '/api/v1/embeddings'
]);

export const API_ROUTE_REGISTRY: readonly ApiRouteDefinition[] = [
  {
    id: 'mcp-servers', description: 'Saved tool programs in user and project scope, and what the owner does with one of them (docs/NATIVE_MCP.md)',
    prefixes: ['/api/v1/mcp/servers'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'router-local',
    handler: async (...request) => await handleMcpServersRoute(...request) || await handleMcpServerAddRoute(...request) || handleMcpServerStepsRoute(...request)
  },
  {
    id: 'usage', description: 'Recorded AI costs by company, model, agent and local day',
    prefixes: ['/api/v1/usage'], methods: ['GET'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: workspaceRoute(handleUsageRoute)
  },
  {
    id: 'console-work', description: 'Work recorded today and current use of the limits',
    prefixes: ['/api/v1/console/today', '/api/v1/console/limits-today'], methods: ['GET'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: workspaceRoute(handleWorkRoute)
  },
  {
    id: 'runtime-now', description: 'Open chats and unsettled actions',
    prefixes: ['/api/v1/runtime/now'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleRuntimeNowRoute(pathname, method, req, res, context.workspace, context.principalId)
  },
  {
    id: 'fleet-quiet', description: 'Sign the interval between records for one agent',
    prefixes: ['/api/v1/fleet/quiet'], methods: ['POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleQuietRoute
  },
  {
    id: 'standing-yes', description: 'Steps that run without a question until their chat ends',
    prefixes: ['/api/v1/approvals/standing'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleStandingRoute
  },
  {
    id: 'program-chats', description: 'Personal chats with a verified local program',
    prefixes: ['/api/v1/program-chats'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleProgramTasksRoute
  },
  {
    id: 'chats', description: "How a person sorts their own list of chats",
    prefixes: ['/api/v1/chats'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleChatsRoute
  },
  {
    id: 'native-tasks', description: 'Authenticated standalone native task sessions in Studio',
    prefixes: ['/api/v1/native-tasks'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleNativeTasksRoute
  },
  {
    id: 'skills', description: "The owner's skills: which work, which wait and why, one of them to read, and the decision about it (docs/NATIVE_SKILLS.md)",
    prefixes: ['/api/v1/skills'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSkillsRoute
  },
  {
    id: 'helper-kinds', description: "The kinds of helper of this folder: which there are, a new or changed one, off and on again (docs/HELPERS.md)",
    prefixes: ['/api/v1/helper-kinds'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleHelperKindsRoute
  },
  {
    id: 'other-programs', description: 'The other AI programs of this computer that may get one task: the list, a look at one, the signature under it, and one less (docs/HELPERS.md)',
    prefixes: ['/api/v1/other-programs'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleOtherProgramsRoute
  },
  {
    id: 'setups', description: 'Whole set-ups for chats under one name: the list, a look at a new or changed one, the signature under it, and one less (docs/HELPERS.md)',
    prefixes: ['/api/v1/setups'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSetupsRoute
  },
  {
    id: 'schedules', description: 'The plans that ask an AI at set times: the list with its answers, a new or changed plan, and pause, go on, start now and remove (docs/HELPERS.md)',
    prefixes: ['/api/v1/schedules'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSchedulesRoute
  },
  {
    id: 'changes', description: "What a chat changed in the files of this folder, for the person of the chat, and putting them back for an owner (docs/AGENT_LOOP_CONTINUITY.md)",
    prefixes: ['/api/v1/changes'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleChangesRoute
  },
  {
    id: 'folders', description: 'The folders that this computer trusts: what the open one brings along, and the decision of an owner (docs/WORKSPACE_TRUST.md)',
    prefixes: ['/api/v1/folders'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleFoldersRoute
  },
  {
    id: 'hooks', description: "The hooks of this folder: what runs and when, the programs, the owner's trust in exactly this version, and a try (docs/NATIVE_HOOKS.md)",
    prefixes: ['/api/v1/hooks'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleHooksRoute
  },
  {
    id: 'addons', description: "The add-ons an owner looks after: which plugins of Claude Code are here, one from an address, off, on and away (docs/PLUGINS.md)",
    prefixes: ['/api/v1/addons'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleAddonsRoute
  },
  {
    id: 'bring', description: 'Bringing things over from Claude Code and Codex on this computer: what is there, what a copy would bring, the copy, and taking it back (docs/NATIVE_SKILLS.md)',
    prefixes: ['/api/v1/bring'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleBringRoute
  },
  {
    id: 'account', description: 'This computer and its people: the way out through the network of a company (docs/COMPANY_NETWORK.md), and the own password',
    prefixes: ['/api/v1/account'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleAccountRoute
  },
  {
    id: 'program-passes', description: 'Passes with which a program of the owner can only read: the list, a new one, and the end of one (docs/PROGRAM_PASS.md)',
    prefixes: ['/api/v1/program-passes'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleProgramPassRoute
  },
  {
    id: 'keeping', description: 'Records and copies: copies of the workspace, and what an owner decides about how records are kept (docs/BACKUPS.md)',
    prefixes: ['/api/v1/keeping'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleKeepingRoute
  },
  {
    id: 'about-you', description: "The signed-in person's own file: what they told AMC about themselves, and which AI gets it (docs/ABOUT_YOU.md)",
    prefixes: ['/api/v1/about-you'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleAboutYouRoute
  },
  {
    id: 'instructions', description: 'What the folder of this AMC tells the AIs that work in it: which instruction files count, one to read, and a change by an owner (docs/FOLDER_INSTRUCTIONS.md)',
    prefixes: ['/api/v1/instructions'], methods: ['GET', 'POST', 'PUT'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleInstructionsRoute
  },
  {
    id: 'told', description: 'What the AI was told for one answer in a chat of the signed-in person, read from its signed record (docs/WHAT_AN_AI_WAS_TOLD.md)',
    prefixes: ['/api/v1/told'], methods: ['GET'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleToldRoute
  },
  {
    id: 'settings', description: "The signed-in person's own settings of AMC (docs/SETTINGS.md)",
    prefixes: ['/api/v1/settings'], methods: ['GET', 'POST', 'PATCH', 'DELETE'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSettingsRoute
  },
  {
    id: 'fence', description: 'A try of the fence around commands, with three fixed commands, and the downloads of commands (docs/SANDBOX.md)',
    prefixes: ['/api/v1/fence'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleFenceRoute
  },
  {
    id: 'clinic-example', description: 'Private North Clinic example with a real stop and decision',
    prefixes: ['/api/v1/a4/examples'], methods: ['GET', 'POST', 'DELETE'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleExampleRoute
  },
  {
    id: 'a4', description: 'A4 Forge projects and gates (preview, on by default: 404 A4_PREVIEW_DISABLED under AMC_A4_PREVIEW=0)',
    prefixes: ['/api/v1/a4'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleA4Route
  },
  {
    id: 'operator', description: 'Operator workflow: plan diff and activation, blocker inbox, review packets, opt-in review timing (P2-22)',
    prefixes: ['/api/v1/operator'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleOperatorRoute
  },
  {
    id: 'lifecycle',
    description: 'Governed agent lifecycle: state, transitions, reassessments and the OWNER transition (P2-23)',
    prefixes: ['/api/v1/lifecycle/agents'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'schema-validated',
    handler: handleLifecycleRoute
  },
  {
    id: 'score',
    description: 'Scoring, diagnostics, quickscore, and trust scoring',
    prefixes: ['/api/v1/score'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'schema-validated',
    handler: (pathname, method, req, res, context) => handleScoreRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'fleet',
    description: 'Fleet registry, lifecycle, health, and governance',
    prefixes: ['/api/v1/fleet'],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleFleetRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority, context.principal)
  },
  {
    id: 'org',
    description: 'Org runner and lifecycle workspace operations',
    prefixes: ['/api/v1/org'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleOrgRunRoute)
  },
  {
    id: 'evidence',
    description: 'Evidence lifecycle and artifact export APIs',
    prefixes: ['/api/v1/evidence'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleEvidenceRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority, context.roles)
  },
  {
    id: 'fixer',
    description: 'RCA and repair proposal APIs',
    prefixes: ['/api/v1/fixer'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleFixerRoute)
  },
  {
    id: 'vault',
    description: 'Vault, DLP, and key management',
    prefixes: ['/api/v1/vault'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleVaultRoute)
  },
  {
    id: 'watch',
    description: 'Watch, guardrails, and monitoring APIs',
    prefixes: ['/api/v1/watch'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleWatchRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'observe',
    description: 'Observe timeline and anomaly read APIs',
    prefixes: ['/api/v1/observe'],
    methods: ['GET'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleObserveRoute)
  },
  {
    id: 'gateway',
    description: 'Gateway and LLM proxy controls',
    prefixes: ['/api/v1/gateway'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleGatewayRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'firewall',
    description: 'Runtime firewall protection controls',
    prefixes: ['/api/v1/firewall'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleFirewallRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority, context.roles)
  },
  {
    // Before 'runtime': its prefix would match first. The kill switch records the authenticated principal (P2-26).
    id: 'runtime-kill-switch',
    description: 'Runtime kill switch: status, OWNER activation and signed OWNER release',
    prefixes: ['/api/v1/runtime/kill-switch'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleKillSwitchRoute(pathname, method, req, res, context.workspace, context.principal, context.adminToken)
  },
  {
    id: 'runtime',
    description: 'Runtime run manager APIs',
    prefixes: ['/api/v1/runtime'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleRuntimeRoute)
  },
  {
    id: 'imports',
    description: 'Neutral importers for traces, runs, graphs, configs, memory, and evals',
    prefixes: ['/api/v1/imports'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleImporterRoute)
  },
  {
    id: 'strategy',
    description: 'Inference strategy comparisons and governed receipts',
    prefixes: ['/api/v1/strategy'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleStrategyRoute)
  },
  {
    id: 'config',
    description: 'Runtime config and logs',
    prefixes: ['/api/v1/config'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleConfigRoute)
  },
  {
    id: 'drift',
    description: 'Drift, freeze, and alerts',
    prefixes: ['/api/v1/drift'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleDriftRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority, context.principal)
  },
  {
    id: 'sandbox',
    description: 'Sandbox execution APIs',
    prefixes: ['/api/v1/sandbox'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleSandboxRoute)
  },
  {
    id: 'incidents',
    description: 'Incident operations and dispatch workflows',
    prefixes: ['/api/v1/incidents'],
    methods: ['GET', 'POST', 'PATCH'],
    auth: 'protected',
    validationPolicy: 'router-local',
    // The oversight route signs a record naming its reviewer: it needs the authenticated principal (P1-17).
    handler: (pathname, method, req, res, context) => handleIncidentRoute(pathname, method, req, res, context.workspace, context.principal, context.revalidateAuthority, context.adminToken)
  },
  {
    id: 'assurance',
    description: 'Assurance packs and control-plane APIs',
    prefixes: ['/api/v1/assurance'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleAssuranceRoute(pathname, method, req, res, context.workspace, context.principal)
  },
  {
    id: 'shield',
    description: 'Shield security scanning APIs',
    prefixes: ['/api/v1/shield'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleShieldRoute)
  },
  {
    id: 'enforce',
    description: 'Policy enforcement APIs',
    prefixes: ['/api/v1/enforce'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleEnforceRoute)
  },
  {
    id: 'agents',
    description: 'Agent timelines and owner-reviewed local preset proposals',
    prefixes: ['/api/v1/agents'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: handleAgentRoute
  },
  {
    id: 'product',
    description: 'Product value signal APIs',
    prefixes: ['/api/v1/product'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleProductRoute(pathname, method, req, res, context)
  },
  {
    id: 'passport',
    description: 'Agent passport APIs',
    prefixes: ['/api/v1/passport', '/api/v1/passports'],
    methods: ['GET', 'POST', 'DELETE'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handlePassportRoute(pathname, method, req, res, context.workspace, context.apiToken)
  },
  {
    id: 'ci',
    description: 'CI/CD gate helpers',
    prefixes: ['/api/v1/ci'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleCiRoute)
  },
  {
    id: 'benchmarks',
    description: 'Benchmark APIs',
    prefixes: ['/api/v1/benchmarks'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleBenchmarkRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'workflow',
    description: 'Work orders, tickets, and lifecycle APIs',
    prefixes: ['/api/v1/workorder', '/api/v1/workorders', '/api/v1/ticket', '/api/v1/tickets', '/api/v1/lifecycle'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleWorkflowRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'governor',
    description: 'Governor, oversight, and mode APIs',
    prefixes: ['/api/v1/governor', '/api/v1/oversight', '/api/v1/mode'],
    methods: ['GET', 'POST', 'PUT'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleGovernorRoute)
  },
  {
    id: 'adapters',
    description: 'Adapter integration APIs',
    prefixes: ['/api/v1/adapters'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleAdaptersRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'tools',
    description: 'Tools, plugins, and guardrails APIs',
    prefixes: ['/api/v1/tools', '/api/v1/plugins', '/api/v1/guardrails'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleToolsRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'identity',
    description: 'Identity and SCIM token APIs',
    prefixes: ['/api/v1/identity'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleIdentityRoute)
  },
  {
    id: 'crypto',
    description: 'Notary, certificates, merkle, and receipts APIs',
    prefixes: ['/api/v1/crypto'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleCryptoRoute)
  },
  {
    id: 'security',
    description: 'ATO, taint, secrets, threat-intel, and insider APIs',
    prefixes: ['/api/v1/security'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleSecurityRoute)
  },
  {
    id: 'canary',
    description: 'Policy canary and micro-canary APIs',
    prefixes: ['/api/v1/canary'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleCanaryRoute)
  },
  {
    id: 'bom',
    description: 'BOM, SBOM, badge, and bundle APIs',
    prefixes: ['/api/v1/bom', '/api/v1/sbom', '/api/v1/badge', '/api/v1/bundle'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleBomRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'compliance',
    description: 'Compliance, policy, waiver, and regulatory APIs',
    prefixes: ['/api/v1/compliance', '/api/v1/policy', '/api/v1/waiver', '/api/v1/regulatory'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => pathname === '/api/v1/policy/allowed-ais'
      ? handleAllowedAisRoute(pathname, method, req, res, context) : pathname === '/api/v1/policy/signatures' ? handleSignaturesRoute(pathname, method, req, res, context) : handleComplianceRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority, context.browserOwnerId, context.memoryReview)
  },
  {
    id: 'proof',
    description: 'Domain Proof Lane checks for declared source-to-rule manifests across Enforce, Comply, Score, Vault, and Watch',
    prefixes: ['/api/v1/proof'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'schema-validated',
    handler: workspaceRoute(handleDomainProofRoute)
  },
  {
    id: 'console-read',
    description: 'Read-only console pages: evolve runs, harness records, rewind plans, signatures, validation packages, monitoring, held memory (HP-47)',
    prefixes: ['/api/v1/console'],
    methods: ['GET'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (path, method, req, res, ctx) => handleConsoleReadRoute(path, method, req, res, ctx.workspace, ctx)
  },
  {
    id: 'memory',
    description: 'Maturity, integrity, and correction memory APIs',
    prefixes: ['/api/v1/memory'],
    methods: ['GET', 'POST', 'DELETE'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (path, method, req, res, ctx) => handleMemoryRoute(path, method, req, res, ctx.workspace, ctx.browserOwnerId, ctx.revalidateAuthority, ctx.memoryReview)
  },
  {
    id: 'metrics',
    description: 'Metrics, SLO, and failure-risk index APIs',
    prefixes: ['/api/v1/metrics', '/api/v1/slo', '/api/v1/indices'],
    methods: ['GET', 'POST', 'PUT'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleMetricsRoute)
  },
  {
    id: 'export',
    description: 'Export and attestation APIs',
    prefixes: ['/api/v1/export', '/api/v1/attest'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: (pathname, method, req, res, context) => handleExportRoute(pathname, method, req, res, context.workspace, context.revalidateAuthority)
  },
  {
    id: 'marketplace',
    description: 'Marketplace APIs',
    prefixes: ['/api/v1/marketplace'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'router-local',
    handler: workspaceRoute(handleMarketplaceRoute)
  },
  {
    id: 'health',
    description: 'Server health and version payload',
    prefixes: ['/api/v1/health'],
    methods: ['GET'],
    auth: 'public',
    validationPolicy: 'passthrough',
    handler: async (_pathname, _method, _req, res, context) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(buildHealthPayload(context.workspace)));
      return true;
    }
  }
];

function matchesApiPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function matchApiRoute(pathname: string): ApiRouteDefinition | undefined {
  return API_ROUTE_REGISTRY.find((route) => route.prefixes.some((prefix) => matchesApiPrefix(pathname, prefix)));
}

export function isPublicApiRoute(pathname: string): boolean {
  if (PUBLIC_API_V1_PATHS.has(pathname)) {
    return true;
  }
  return matchApiRoute(pathname)?.auth === 'public';
}

export async function handleApiRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  apiToken?: string,
  principal?: string,
  nativeTasks?: NativeTaskApiContext,
  revalidateAuthority?: () => boolean,
  adminToken = false,
  browserOwnerId?: string,
  roles?: ReadonlySet<string>,
  principalId?: string,
  toolhub?: ApiRouteContext["toolhub"],
  memoryReview?: ApiRouteContext["memoryReview"]
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/')) return false;
  // Studio binds first (it may trust a forwarder's id); every other caller gets a server-generated one.
  if (!requestContextOf(res)) {
    bindRequestContext(res, { requestId: resolveRequestId(req, { trustInbound: false }), method, path: pathname, startedAt: Date.now() });
  }

  try {
    if (!admitRequestBody(req, res, nativeTasks && chatMessageBytes(pathname, method))) return true;
    const route = matchApiRoute(pathname);
    const resultRoute = matchResultRoute(API_RESULT_ROUTES, method.toUpperCase(), pathname);
    if (resultRoute) labelResultsOn(res, (data) => labelResult(resultRoute, data, workspace));
    if (route) {
      const handled = await route.handler(pathname, method, req, res, {
        workspace, apiToken, principal, adminToken, browserOwnerId, roles, principalId, toolhub, memoryReview, ...(nativeTasks ? { nativeTasks } : {}), ...(revalidateAuthority ? { revalidateAuthority } : {})
      });
      if (handled) {
        return true;
      }
      apiError(res, 404, `API route not found: ${method} ${pathname}`);
      return true;
    }

    // ── Legacy bridge redirects ───────────────────────────────────
    const deprecated = deprecatedBridgeRoute(pathname);
    if (deprecated) {
      const sunset = new Date(`${deprecated.sunsetOn}T00:00:00.000Z`).toUTCString();
      res.writeHead(308, {
        'Location': deprecated.replacementPath,
        'Deprecation': 'true',
        'Sunset': sunset,
        'Link': `<${sdkVersionPolicy.policyDocPath}>; rel="deprecation"`,
        'Warning': '299 - "Deprecated bridge endpoint; use ' + deprecated.replacementPath + ' instead"',
        'Content-Type': 'application/json',
      });
      res.end(JSON.stringify({
        error: 'Deprecated endpoint',
        redirect: deprecated.replacementPath,
        announcedOn: deprecated.announcedOn,
        sunsetOn: deprecated.sunsetOn,
        policy: sdkVersionPolicy.policyDocPath
      }));
      return true;
    }

    apiError(res, 404, `API route not found: ${method} ${pathname}`);
    return true;
  } catch (error) {
    apiInternalError(res, error);
    return true;
  }
}
