import { beforeServiceUpdate } from "../setup/updateNotice.js";
import { optionalRequestFile, requestFile, requestRegistryKey } from "../api/requestFile.js";
import { reviewedPost, sendCase, sendReview, visibleInventory, visibleVerification } from "./caseRoutes.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { URL } from "node:url";
import { basename, join, resolve } from "node:path";
import { readdirSync } from "node:fs";
import { CLI_BRIDGE_ROLES, cliBatchRefusal, cliExecRefusal, type CliBatchRequest, type CliBridgeAccess, type CliExecRequest,
  execCliCommand as cliBridgeExec, execCliBatch as cliBridgeBatch, listCliCommands as cliBridgeList } from "./cliBridge.js";
import { HOST_MODE_SCORE_REFUSAL, isHostModeRefusedPath } from "./cliBridge.js";
import { spawnSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import { listAgents } from "../fleet/registry.js";
import { chosenAgentId } from "../fleet/chosenAgent.js";
import { getAgentPaths, normalizeAgentId, resolveAgentId } from "../fleet/paths.js";
import { a4PreviewEnabled } from "../a4/a4Schema.js";
import { fullScoreForApi, onboardingRunForApi, onboardingStatusForApi } from "./onboardingApi.js";
import { runDiagnostic, generateReport, loadRunReport } from "../diagnostic/runner.js";
import { agentLastStatus } from "./agentLastStatus.js";
import { agentAssessmentStatus } from "./agentAssessment.js";
import { autoAnswerFromLatestRun, runAutoAnswer } from "../diagnostic/autoAnswer/autoAnswerEngine.js";
import { runAssurance } from "../assurance/assuranceRunner.js";
import {
  auditBinderCreateForApi,
  auditBinderVerifyForApi,
  auditBindersForApi,
  auditMapApplyForApiAsync,
  auditMapShowForApiAsync,
  auditMapVerifyForApi,
  auditPolicyApplyForApiAsync,
  auditPolicyForApiAsync,
  auditReadinessGate,
  auditRequestApproveForApi,
  auditRequestCreateForApiAsync as auditRequestCreateForApi,
  auditRequestFulfillForApi,
  auditRequestListForApi,
  auditRequestRejectForApiAsync as auditRequestRejectForApi,
  auditSchedulerEnableForApiAsync,
  auditSchedulerRunNowForApi,
  auditSchedulerStatusForApi
} from "../audit/auditApi.js";
import { approvalSelection, auditRequestId, binderSelection, fulfillmentSelection, parseAuditBody, parseScope, requestSelection } from "../audit/auditSelection.js";
import { AdminTokenApprovalRefusedError } from "../approvals/adminTokenApproval.js"; import { captureAuditPolicyMapReadiness } from "../audit/auditPolicyMapPublication.js";
import { verifyAuditMapActiveSignature } from "../audit/auditMapStore.js";
import { auditBindersExportsDir, verifyAuditPolicySignature } from "../audit/auditPolicyStore.js";
import { assertPlainRequestPath, containedPath, isWithin } from "../utils/pathSafety.js";
import { answerJson } from "../utils/answerJson.js";
import { requestUrl } from "../utils/controlHttpResponses.js";
import { auditSchedulerTick } from "../audit/auditScheduler.js";
import { emitAuditSse } from "../audit/auditSse.js";
import {
  importValueCsvForApiAsync as importValueCsvForApi,
  ingestValueWebhookForApiAsync as ingestValueWebhookForApi,
  valueContractApplyForApiAsync as valueContractApplyForApi,
  valueContractForApi,
  valueContractInitForApiAsync as valueContractInitForApi,
  valuePolicyApplyForApiAsync as valuePolicyApplyForApi,
  valuePolicyForApiAsync as valuePolicyForApi,
  valueReadinessGate,
  valueReportForApi,
  valueSchedulerRunNowForApi,
  valueSchedulerSetEnabledForApiAsync as valueSchedulerSetEnabledForApi,
  valueSchedulerStatusForApi, valueSnapshotStoredForApi,
  valueWebhookProblem, verifyValueWebhookToken, assertValueWebhookTokenCurrent
} from "../value/valueApi.js";
import { loadValuePolicyReadOnly as loadValuePolicy, verifyValuePolicySignature } from "../value/valueStore.js";
import { valueSchedulerTick } from "../value/valueScheduler.js";
import { StartingFileKeptError } from "../utils/readWholeFile.js";
import { timeCheckpointTick } from "../time/checkpoint.js";
import { emitValueSse } from "../value/valueSse.js";
import {
  assuranceCertIssueForApi,
  assuranceCertLatestForApi,
  assurancePolicyApplyForApiAsync as assurancePolicyApplyForApi,
  assurancePolicyForApiAsync as assurancePolicyForApi,
  assuranceReadinessGate, prepareAssuranceReadinessAsync,
  assuranceAgent, assuranceRunDetailForApi,
  assuranceRunBodySchema,
  assuranceRunForApi,
  assuranceRunsForApi,
  assuranceSchedulerEnableForApiAsync as assuranceSchedulerEnableForApi,
  assuranceSchedulerRunNowForApi,
  assuranceSchedulerStatusForApi,
  assuranceWaiverRequestForApi,
  assuranceWaiverRevokeForApiAsync as assuranceWaiverRevokeForApi,
  assuranceWaiverStatusForApiAsync as assuranceWaiverStatusForApi
} from "../assurance/assuranceControlPlane.js";
import { verifyAssurancePolicySignature } from "../assurance/assurancePolicyStore.js";
import { assuranceSchedulerTick } from "../assurance/assuranceScheduler.js";
import { emitAssuranceSse, emitMeasuredAssuranceBreach } from "../assurance/assuranceSse.js";
import { buildDashboard } from "../dashboard/build.js";
import { exportEvidenceBundle } from "../bundles/bundle.js";
import { exportPolicyPack } from "../exports/policyExport.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import {
  AgentTokenGrantError,
  describeAgentToken,
  readStudioState
} from "./studioState.js";
import { assertStandaloneWorkspace } from "../workspaces/standaloneWorkspace.js";
import { studioAdminAuthority } from "./adminToken.js";
import { prepareAgentTokenIndex } from "./agentTokenIndex.js";
import { agentExecuteClassCheck, scopeRefusal } from "./agentTokenScopeGuard.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { getVaultSecret, vaultStatus } from "../vault/vault.js"; import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { ToolHubService } from "../toolhub/toolhubServer.js";
import { ApprovalRequestContinuationError } from "../approvals/approvalRequestPublication.js";
import { authenticate, hasScope, verifyLeaseForScope, captureStudioToolhubIntentAuthority, StudioToolhubIntentAuthorityError, type AuthContext } from "./toolhubIntentAuthority.js";
import { normalizeActionClass } from "../tickets/execTicketCli.js";
import type { ActionClass } from "../types.js";
import { runGovernorCheck } from "../governor/governorCli.js";
import { studioInputError, studioSetupError } from "./studioInputErrors.js";
import { textDestinations } from "../gateway/textDestination.js";
import { issueStudioLease, revokeStudioLease } from "./studioLeases.js";
import { readRevokedLeaseIds, readVerifiedLeaseRevocations } from "../leases/leaseStore.js";
import { runLease } from "../leases/runLease.js"; import { LeasePrincipalRefused } from "../leases/leasePrincipal.js";
import { extractLeaseCarrier } from "../leases/leaseCarriers.js";
import { runCoordinatedStudioTrial } from "./trialCoordination.js";
import { serveConsolePath } from "../console/consoleServer.js";
import { handleStudioApiDelegation } from "./apiDelegation.js";
import { publishConsoleSnapshotAsync, consoleSnapshotErrorStatus, CONSOLE_SNAPSHOT_UNAVAILABLE } from "./consoleSnapshot.js";
import { bindStudioResultRoute, ENTITLEMENT_NOTE, studioStoredRunReport, withClaimBody } from "./studioClaimOutput.js";
import { respondReportSigningError } from "./reportSigningError.js";
import { allowStudioCors as allowCors } from "./studioCors.js";
import { createStreamCap, makeRateLimiter, makeRateLimiterDetailed, setRateLimitHeaders } from "./rateLimiter.js";
import { catalogRecoveryHead, recoveryRoute, requireRecoveryVault } from "./catalogRecovery.js";
import { studioPasswordLogin } from "./ownerLogin.js";
import { createSigningThrottle } from "./loginThrottle.js";
import { handleStudioEsignRoutes, withDecisionCode } from "./studioEsignRoutes.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS, requestUsesHttps, resolveClientAddress } from "./clientAddress.js";
import { allowedHostnamesFrom, hostAllowed } from "./hostAllow.js";
import { needsSecondStep } from "../auth/userSchema.js";
import { answerLockRoute, lockedAnswer } from "../auth/lock.js";
import { bindSessionAuthority, type SessionAuthority } from "../auth/sessionAuthority.js";
import { routerSecretValid } from "./routerSecret.js";
import { applySecurityHeaders, isConsoleStaticAsset } from "./securityHeaders.js";
import { missingOutcomeContract, missingStandardSchema, missingValueInput, optionalRead, type EmptyState } from "./emptyStates.js";
import { listenWithTimeouts } from "./serverTimeouts.js";
import { createNativeTaskService } from "./nativeTaskService.js";
import { endSignIns } from "../identity/endSignIns.js";
import { isNativeApprovalMutationPath, isNativeProtectedPath, nativeAllowedBrowserOrigins, nativeCsrfTokenForSession } from "./nativeAdmission.js";
import { admitStudioApproval } from "./studioApprovalAdmission.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { approvalStatusPayload } from "../approvals/approvalEngine.js";
import {
  listApprovalDecisions,
  loadApprovalRequestRecord
} from "../approvals/approvalChainStore.js";
import { parseApprovalStatus } from "../approvals/approvalCli.js";
import {
  getApprovalInboxItem,
  listApprovalInbox,
  projectApprovalInboxSummary
} from "../approvals/approvalInbox.js";
import { approvalOutcome, approvalOutcomeFields } from "../approvals/approvalOutcome.js";
import { parseApprovalActivitySearchParams, searchApprovalActivity } from "../approvals/approvalActivity.js";
import { deliverApprovalLifecycle } from "../approvals/approvalDelivery.js";
import {
  ApprovalStudioError,
  cancelApprovalInStudio,
  decideApprovalInStudio,
  observeApprovalStatusInStudio,
  studioApprovalDenyInputSchema
} from "../approvals/approvalStudioService.js";
import { questionBank } from "../diagnostic/questionBank.js";
import { loadTargetProfile } from "../targets/targetProfile.js";
import { simulateTargetWhatIf } from "../simulator/targetWhatIf.js";
import { captureStudioTargetPublication } from "../targets/targetProfilePublication.js";
import { loadContextGraph } from "../context/contextGraph.js";
import { exportBenchmarkArtifact } from "../benchmarks/benchExport.js";
import { ingestBenchmarks } from "../benchmarks/benchImport.js";
import { listImportedBenchmarks } from "../benchmarks/benchStore.js";
import { benchmarkStats } from "../benchmarks/benchStats.js";
import {
  benchCompareForApiAsync as benchCompareForApi,
  benchComparisonLatestForApi,
  benchCreateForApiAsync as benchCreateForApi,
  benchExportsForApi,
  benchImportForApi,
  benchImportsForApi,
  benchPolicyApplyForApiAsync as benchPolicyApplyForApi,
  benchPolicyForApi,
  benchPublishExecuteForApiAsync as benchPublishExecuteForApi,
  benchPublishRequestForApi,
  benchRegistriesForApiAsync as benchRegistriesForApi,
  benchRegistryApplyForApiAsync as benchRegistryApplyForApi, benchRegistryAddForApiAsync,
  benchRegistryBrowseForApi
} from "../bench/benchApi.js";
import { loadBenchPolicy, verifyBenchPolicySignature } from "../bench/benchPolicyStore.js";
import { emitBenchSse } from "../bench/benchSse.js";
import { readLimits, saveLimits } from "./houseLimits.js";
import { captureBudgetsPublication } from "../budgets/budgets.js";
import { driftCheckForStudio } from "../drift/studioDriftCheck.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import YAML from "yaml";
import {
  activeUserRecord, signInRule, setOwnFullName, addUserAsync, revokeUserAsync, setUserRolesAsync, createUsersMutationGuard, ownerNoticesFor, publicUsersMutationRecord, readOwnerNoticesAsync, respondUsersMutationError, sessionActor,
  listUsers as listHumanUsers,
  revokeSessionByToken,
  sessionFromRequest,
  signInFrom,
  verifyUsersConfigSignature, verifyTrackedSessionToken
} from "../auth/authApi.js";
import { manageSignIns } from "../auth/sessionRecords.js";
import { clearSignIn } from "../auth/browserSignIn.js";
import { accountRequest, InvalidName, nameRequest } from "../auth/printedName.js";
import { noticesReadSchema } from "../auth/ownerNotices.js";
import { osUserName } from "../auth/userAudit.js";
import { passwordFromOwnerSchema, PasswordRefusedError, setPasswordAsOwner } from "../auth/passwordFromOwner.js";
import { enforceRoleOrAdmin, hasAnyRole, type AccessContext } from "../auth/rbac.js";
import type { UserRole } from "../auth/roles.js";
import { parseUserRoles } from "../auth/roles.js";
import { claimPairingForResponseAsync, clearPairingCookie, pairingCookieValid } from "../pairing/pairingApi.js";
import { loadLanMode, verifyLanModeSignature } from "../pairing/lanMode.js";
import { createPairingCode } from "../pairing/pairingCodes.js";
import { verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { loadGatewayConfig } from "../gateway/config.js";
import { writeOpenAuditCounts } from "../gateway/preAuthAudit.js";
import { policyPackApplyCliAsync, policyPackDescribeCli, policyPackDiffCli, policyPackListCli } from "../policyPacks/packCli.js";
import { tailTransparencyEntries, verifyTransparencyLog } from "../transparency/logCli.js";
import { captureStudioSelfRunTransparency } from "./studioSelfRunTransparency.js";
import {
  currentTransparencyMerkleRoot,
  listTransparencyMerkleRoots,
  verifyTransparencyMerkle
} from "../transparency/merkleIndexStore.js";
import { exportTransparencyProofBundleAsync } from "../transparency/merkleProofPublication.js";
import { verifyWorkspaceProofBundle } from "../transparency/workspaceProofBundle.js";
import { getSigningKey, signHexDigest } from "../crypto/keys.js";
import { writeStudioAuditEvent, writeStudioAuditEventAsync, writeUnprovenCallerAudit } from "./studioAudit.js";
import { captureReportSigningAuthority } from "./reportSigningAuthority.js";
import { complianceChoices, complianceQuery } from "../compliance/reportSelection.js";
import { generateComplianceReport, verifyComplianceMapsSignature } from "../compliance/complianceEngine.js";
import { complianceFleetReportCli } from "../compliance/complianceCli.js";
import { federateExportCli, federateImportCli, federatePeerListCli, federateVerifyCli } from "../federation/federationCli.js";
import { verifyOpsReceiptForEvent } from "../integrations/opsReceipt.js";
import {
  dispatchIntegrationEventWithAuthority,
  drainDueIntegrationDeliveriesWithAuthority
} from "../integrations/integrationDispatcher.js";
import { resolveSecretRef } from "../integrations/integrationStore.js";
import {
  outcomesFleetReportCli,
  outcomesReportCliAsync,
  outcomesVerifyCli
} from "../outcomes/outcomeCli.js";
import { ingestFeedbackOutcome, ingestOutcomeWebhook, verifyHmacSignature } from "../outcomes/outcomeApi.js";
import {
  experimentAnalyzeCli,
  experimentCreateCli,
  experimentGateCli,
  experimentListCli,
  experimentOptimizeCli,
  experimentOptimizerListCli,
  experimentOptimizerShowCli,
  experimentRunCliAsync,
  experimentSetBaselineCli,
  experimentSetCandidateCli,
  experimentLatestRunCli,
  ExperimentInputError
} from "../experiments/experimentCli.js";
import {
  addOrgNodeAsync,
  assignAgentToNodeAsync,
  loadOrgConfig,
  unassignAgentFromNodeAsync,
  verifyOrgConfigSignature
} from "../org/orgStore.js";
import { compareNodeScorecards, loadLatestOrgScorecard } from "../org/orgScorecard.js";
import { computeOrgScorecard, nodeHierarchy } from "../org/orgEngine.js";
import { captureStudioOrgSecondary, createStudioOutcomeOrgWork } from "./studioOrgSecondary.js";
import { renderOrgCompareMarkdown, renderOrgNodeReportMarkdown, renderOrgSystemicMarkdown } from "../org/orgReports.js";
import { generateOrgEocAsync, recomputeOrgScorecardsApiAsync } from "../org/orgApi.js";
import { orgCommitmentPath } from "../org/orgCommitments.js";
import { prepareOrgConfigUpdateLog } from "../org/orgPublication.js";
import { listOrgRuns, loadOrgRun, orgRunRoleDefinitions, orgRunSummaryForUi, parseOrgRoleList, runOrg } from "../org/orgRun.js";
import { scheduleRecordCheck, watchRecords } from "./recordChecks.js";
import { endNightTests, nightTestsTick, watchByTheClock } from "./studioClock.js";
import { followHouse, writesHouseRule } from "../org/houseEvents.js";
import { OrgSseHub } from "../org/orgSse.js";
import {
  applyTransformMapForApiAsync,
  attestAgentTransformTaskForApiAsync,
  attestNodeTransformTaskForApiAsync,
  transformAttestRole,
  createAgentTransformPlanForApiAsync,
  createNodeTransformPlanForApiAsync,
  getLatestAgentTransformPlanForApi,
  getLatestNodeTransformPlanForApi,
  getTransformMapForApi,
  trackAgentTransformPlanForApiAsync,
  trackNodeTransformPlanForApiAsync
} from "../transformation/transformApi.js";
import { renderTransformReportMarkdown } from "../transformation/transformReports.js";
import { TransformPublicationError } from "../transformation/transformPublication.js";
import { loadOpsPolicy, verifyOpsPolicySignature } from "../ops/policy.js";
import { retentionStatusCli, retentionRunStudioAsync } from "../ops/retention/retentionCli.js";
import {
  maintenancePruneCacheCli,
  maintenanceStatsCli,
  maintenanceVacuumCli
} from "../ops/maintenance/maintenanceCli.js";
import {
  recordApprovalRequestMetric,
  recordHttpRequestMetric,
  recordToolhubExecMetric,
  recordToolhubIntentMetric,
  setBlobMetrics,
  setDbSizeMetric,
  setRetentionSegmentsMetric
} from "../ops/metrics/metricsMiddleware.js";
import {
  browsePluginRegistryForWorkspace,
  executePluginRequest,
  listInstalledPlugins,
  pendingPluginRequest,
  requestPluginInstall,
  requestPluginRemove,
  verifyPluginWorkspace
} from "../plugins/pluginApi.js";
import {
  loadPluginRegistriesConfig,
  savePluginRegistriesConfig,
  verifyPluginRegistriesConfig
} from "../plugins/pluginStore.js";
import { loadInstalledPluginAssets } from "../plugins/pluginLoader.js";
import { checkNotaryTrust, fetchNotaryLogTail, loadTrustConfig, verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { requestTrustOverride } from "../trust/requestTrust.js";
import {
  ackAdvisoryForAuthority,
  applyForecastPolicyForApiForAuthority,
  forecastSchedulerRunNowForApiForAuthority,
  forecastSchedulerSetEnabledForApiForAuthority,
  forecastSchedulerStatusForApi,
  getForecastLatestForApi,
  getForecastPolicyForApi,
  listAdvisoriesForApi,
  refreshForecastForAuthority, refreshForecastsAfterPrimary,
  refreshAllForecastsForApi
} from "../forecast/forecastApi.js";
import { schedulerTickAsync } from "../forecast/forecastPublication.js";
import { verifyForecastPolicySignature } from "../forecast/forecastStore.js";
import { renderForecastMarkdown } from "../forecast/forecastReports.js";
import { handleBridgeRequest } from "../bridge/bridgeServer.js";
import { handleDecisionReadRoute } from "./decisionReadRoutes.js";
import { handleTraceReviewRoute } from "./traceReviewRoutes.js";
import type { HostedTraceIdentity } from "../identity/hostedTraceRead.js";
import { handleProjectTraceRoute } from "./projectTraceRoutes.js";
import { otlpIngress } from "./otlpIngress.js";
import { handleOtlpHttp, isOtlpPath } from "../watch/otlpReceiver.js";
import { createBridgePairingCode, redeemBridgePairingCode } from "../bridge/bridgeAuth.js";
import { buildHealthPayload } from "../api/health.js";
import { closeScoreSessionStores } from "../api/scoreStore.js";
import { bindRequestContext, resolveRequestId } from "../api/requestContext.js";
import { canonApplyForPublicationAsync, CanonAuditIncompleteError, canonGetForApi, canonVerifyForApi } from "../canon/canonApi.js";
import { diagnosticBankForReading } from "../diagnostic/bank/bankLoader.js";
import { verifyCanonSignature } from "../canon/canonLoader.js";
import {
  diagnosticBankApplyForApiAsync as diagnosticBankApplyForApi,
  diagnosticBankGetForApiAsync as diagnosticBankGetForApi,
  diagnosticBankVerifyForApi
} from "../diagnostic/bank/bankApi.js";
import { verifyDiagnosticBankSignature } from "../diagnostic/bank/bankLoader.js";
import {
  cgxBuildForApiAsync as cgxBuildForApi,
  cgxLatestGraphForApi,
  cgxLatestPackForApi,
  cgxPolicyApplyForApiAsync as cgxPolicyApplyForApi,
  cgxPolicyForApiAsync as cgxPolicyForApi,
  cgxVerifyForApi
} from "../cgx/cgxApi.js";
import { verifyCgxPolicySignature } from "../cgx/cgxStore.js";
import { renderContextualizedDiagnostic } from "../diagnostic/contextualizer/contextualizer.js";
import { emitCgxSse } from "../cgx/cgxSse.js";
import { validateTruthguardForWorkspace } from "../truthguard/truthguardApi.js";
import { mechanicTargetsApplyForAuthority as mechanicTargetsApplyForApi, mechanicProfileApplyForAuthority as mechanicProfileApplyForApi, mechanicTuningApplyForAuthority as mechanicTuningApplyForApi } from "../mechanic/mechanicSettingsPublication.js";
import { mechanicGapFromLatestRun, mechanicCreatePlanForAuthority as mechanicCreatePlanForApi, mechanicSimulateForAuthority as mechanicSimulateForApi } from "../mechanic/mechanicAnalysisPublication.js";
import {
  initMechanicWorkspace,
  mechanicLatestPlanForApi,
  mechanicLatestSimulationForApi,
  mechanicPlanDiffForApi,
  mechanicProfilesForApi,
  mechanicTargetsForApi,
  mechanicTuningForApi,
  verifyMechanicWorkspace
} from "../mechanic/mechanicApi.js";
import { mechanicPlanRequestApprovalForAuthority as mechanicPlanRequestApprovalForApi, mechanicPlanExecuteForAuthority as mechanicPlanExecuteForApi } from "../mechanic/mechanicExecutionPublication.js";
import { verifyMechanicTargetsSignature } from "../mechanic/targetsStore.js";
import { verifyMechanicProfilesSignature } from "../mechanic/profiles.js";
import { verifyMechanicTuningSignature } from "../mechanic/tuningStore.js";
import { emitMechanicSse } from "../mechanic/mechanicSse.js";
import { sessionSettings } from "../settings/settingsView.js";
import {
  buildPromptPackForApiAsync as buildPromptPackForApi,
  promptDiffForApi,
  promptInitForApiAsync as promptInitForApi,
  promptPolicyApplyForApiAsync as promptPolicyApplyForApi,
  promptPolicyForApiAsync as promptPolicyForApi,
  promptSchedulerRunNowForApiAsync as promptSchedulerRunNowForApi,
  promptSchedulerSetEnabledForApiAsync as promptSchedulerSetEnabledForApi,
  promptSchedulerStatusForApi,
  promptSchedulerTickAsync as promptSchedulerTick,
  promptShowForApi,
  promptStatusForApiAsync as promptStatusForApi,
  promptVerifyForApi
} from "../prompt/promptPackApi.js";
import { verifyWorkspacePromptPack } from "../prompt/promptPackVerifier.js";
import {
  listPromptAgentsWithPacks,
  verifyPromptLintSignature
} from "../prompt/promptPackStore.js";
import {
  loadPromptPolicy,
  promptLatestPackPath,
  verifyPromptPolicySignature
} from "../prompt/promptPolicyStore.js";
import { promptPolicySchema } from "../prompt/promptPolicySchema.js";
import { emitPromptPackSse } from "../prompt/promptPackSse.js";
import {
  passportCacheLatestForApi,
  passportCreateAttemptForApiAsync,
  passportExportExecuteForApi,
  passportExportLatestAttemptForApiAsync,
  passportExportRequestForApi,
  passportExportsForApi,
  capturePassportInitialization,
  passportPolicyApplyAttemptForApiAsync,
  passportPolicyForApi,
  passportReadinessGate,
  passportVerifyBytesForApi, passportVerifyForApi
} from "../passport/passportApi.js";
import { verifyPassportPolicySignatureForApi as verifyPassportPolicySignature } from "../passport/passportReadAdmission.js";
import { passportPublicationFailure } from "../passport/passportPublication.js";
import { emitPassportSse } from "../passport/passportSse.js";
import { handleStudioPassportBadge } from "./passportBadgeRead.js";
import { listenerProof } from "../setup/openPrivately.js";
import { organisationMessage } from "../managed/organisationView.js";
import { directSameOrigin, fromThisComputer, startLink, linkDone, mayStartHere } from "./startLink.js";
import { regulatedWorkspace } from "./regulatedWorkspace.js";
import { peopleState } from "../auth/firstPerson.js";
import { endThisComputerSessions } from "../auth/sessionRecords.js";
import { ACCOUNT_NEEDED, isThisComputerRoute } from "./nativeAdmission.js";
import { secretEquals } from "../utils/secretEquals.js";
import { firstOwnerChannel, firstOwnerSetup, type FirstOwnerChannel } from "./firstOwner.js";
import {
  standardGenerateForApiAsync as standardGenerateForApi,
  standardSchemaReadForApi,
  standardSchemasForApi,
  standardValidateWorkspaceFileForApi,
  standardVerifyForApiAsync as standardVerifyForApi
} from "../standard/standardApi.js";

interface StudioApiOptions extends FirstOwnerChannel {
  gatewayListenerUrl?: string;
  /** Require the same verified head the supervisor selected before starting any service. */
  expectedCatalogRecoveryHead?: string;
  workspace: string;
  host: string;
  port: number;
  token: string;
  allowedCidrs?: string[];
  trustedProxyHops?: number;
  /** The proxies whose forwarding headers count (AMC_TRUSTED_PROXY_CIDRS, SR-1); absent or empty, none do. */
  trustedProxyCidrs?: readonly string[];
  maxRequestBytes?: number;
  corsAllowedOrigins?: string[];
  nativeAllowedOrigins?: readonly string[];
  minFreeDiskMb?: number;
  publicConsoleBasePath?: string;
  /** Set by the host router for a workspace API it starts: every request must carry it (routerSecret.ts). */
  routerSecret?: string;
  sessionAuthority?: SessionAuthority;
  hostedTraceIdentity?: HostedTraceIdentity;
}

/** The value routes' scope query: an agent or node by id, else the workspace; windowDays only when positive. */
function valueScopeQuery(url: URL): { scopeType: string; requestedId: string; scopeId: string; windowDays: number | undefined } {
  const raw = (url.searchParams.get("scope") ?? "workspace").toLowerCase();
  const scope = raw === "agent" || raw === "node" ? raw : "workspace";
  const requestedId = url.searchParams.get("id") ?? "workspace";
  const windowDays = Number(url.searchParams.get("windowDays") ?? "");
  return { scopeType: scope.toUpperCase(), requestedId, scopeId: scope === "workspace" ? "workspace" : requestedId,
    windowDays: Number.isFinite(windowDays) && windowDays > 0 ? Math.trunc(windowDays) : undefined };
}

async function readBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8"); if (text.trim() === "null") throw new SyntaxError("The body has to be a JSON object"); return text;
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(answerJson(res, status, withClaimBody(res, status, withDecisionCode(res, status, payload))));
}

/** An Industry Packs licence request: its `licenseKey` (null when none) and whether it also names an `expiresAt`. */
async function readLicenseRequest(req: IncomingMessage, maxBytes = 1_048_576): Promise<{ licenseKey: string | null; expiresAt: boolean }> {
  const body = await readBody(req, maxBytes);
  const parsed = (body ? JSON.parse(body) : {}) as { licenseKey?: unknown; expiresAt?: unknown };
  return { licenseKey: typeof parsed.licenseKey === "string" && parsed.licenseKey.length > 0 ? parsed.licenseKey : null, expiresAt: "expiresAt" in parsed };
}

function workspaceWritable(workspace: string): boolean {
  try {
    const dir = join(workspace, ".amc", "studio", "tmp");
    ensureDir(dir);
    const probe = join(dir, "readyz.probe");
    writeFileAtomic(probe, "ok", 0o600);
    return true;
  } catch {
    return false;
  }
}

function freeDiskMb(path: string): number | null {
  try {
    const out = spawnSync("df", ["-k", path], { encoding: "utf8" });
    if (out.status !== 0) {
      return null;
    }
    const lines = (`${out.stdout ?? ""}`).split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length < 2) {
      return null;
    }
    const cols = lines[1]!.trim().split(/\s+/);
    if (cols.length < 4) {
      return null;
    }
    const availKb = Number(cols[3]);
    if (!Number.isFinite(availKb)) {
      return null;
    }
    return Math.floor(availKb / 1024);
  } catch {
    return null;
  }
}

async function buildReadiness(options: StudioApiOptions, assertOriginal: () => void): Promise<{
  ok: boolean;
  reasons: string[];
  checks: Record<string, unknown>;
}> {
  const reasons: string[] = [];
  const opsSig = verifyOpsPolicySignature(options.workspace);
  if (!opsSig.valid) {
    reasons.push(`OPS_POLICY_UNTRUSTED: ${opsSig.reason ?? "unknown"}`);
  }
  const forecastSig = verifyForecastPolicySignature(options.workspace);
  if (!forecastSig.valid) {
    reasons.push(`FORECAST_POLICY_UNTRUSTED: ${forecastSig.reason ?? "unknown"}`);
  }
  const benchSig = verifyBenchPolicySignature(options.workspace);
  if (!benchSig.valid) {
    reasons.push(`BENCH_POLICY_UNTRUSTED: ${benchSig.reason ?? "unknown"}`);
  }
  const auditPolicySig = verifyAuditPolicySignature(options.workspace);
  if (!auditPolicySig.valid) {
    reasons.push(`AUDIT_POLICY_UNTRUSTED: ${auditPolicySig.reason ?? "unknown"}`);
  }
  const auditMapSig = verifyAuditMapActiveSignature(options.workspace);
  if (!auditMapSig.valid) {
    reasons.push(`AUDIT_MAP_UNTRUSTED: ${auditMapSig.reason ?? "unknown"}`);
  }
  const valuePolicy = (() => {
    try {
      return loadValuePolicy(options.workspace);
    } catch {
      return null;
    }
  })();
  const valuePolicySig = verifyValuePolicySignature(options.workspace);
  if (!valuePolicySig.valid) {
    if (!valuePolicy || valuePolicy.valuePolicy.enforceSignedInputs) {
      reasons.push(`VALUE_POLICY_UNTRUSTED: ${valuePolicySig.reason ?? "unknown"}`);
    }
  }
  const passportPolicySig = verifyPassportPolicySignature(options.workspace);
  if (!passportPolicySig.valid) {
    reasons.push(`PASSPORT_POLICY_UNTRUSTED: ${passportPolicySig.reason ?? "unknown"}`);
  }
  const canonSig = verifyCanonSignature(options.workspace);
  if (!canonSig.valid) {
    reasons.push(`CANON_UNTRUSTED: ${canonSig.reason ?? "unknown"}`);
  }
  const bankSig = verifyDiagnosticBankSignature(options.workspace);
  if (!bankSig.valid) {
    reasons.push(`DIAGNOSTIC_BANK_UNTRUSTED: ${bankSig.reason ?? "unknown"}`);
  }
  const cgxSig = verifyCgxPolicySignature(options.workspace);
  if (!cgxSig.valid) {
    reasons.push(`CGX_POLICY_UNTRUSTED: ${cgxSig.reason ?? "unknown"}`);
  }
  const mechanicTargetsSig = verifyMechanicTargetsSignature(options.workspace);
  if (!mechanicTargetsSig.valid) {
    reasons.push(`MECHANIC_TARGETS_UNTRUSTED: ${mechanicTargetsSig.reason ?? "unknown"}`);
  }
  const mechanicProfilesSig = verifyMechanicProfilesSignature(options.workspace);
  if (!mechanicProfilesSig.valid) {
    reasons.push(`MECHANIC_PROFILES_UNTRUSTED: ${mechanicProfilesSig.reason ?? "unknown"}`);
  }
  const mechanicTuningSig = verifyMechanicTuningSignature(options.workspace);
  if (!mechanicTuningSig.valid) {
    reasons.push(`MECHANIC_TUNING_UNTRUSTED: ${mechanicTuningSig.reason ?? "unknown"}`);
  }
  let promptPolicyEnforced = true;
  let promptPolicyLoaded: ReturnType<typeof loadPromptPolicy> | null = null;
  try {
    promptPolicyLoaded = promptPolicySchema.parse(YAML.parse(readUtf8(join(options.workspace, ".amc", "prompt", "policy.yaml"))) as unknown);
    promptPolicyEnforced = promptPolicyLoaded.promptPolicy.enforcement.mode === "ENFORCE";
  } catch {
    promptPolicyEnforced = true;
  }
  const promptPolicySig = verifyPromptPolicySignature(options.workspace);
  if (!promptPolicySig.valid && promptPolicyEnforced) {
    reasons.push(`PROMPT_POLICY_UNTRUSTED: ${promptPolicySig.reason ?? "unknown"}`);
  }
  const promptPackErrors: string[] = [];
  const promptPackAgents = listPromptAgentsWithPacks(options.workspace);
  for (const agentId of promptPackAgents) {
    const verify = verifyWorkspacePromptPack(options.workspace, promptLatestPackPath(options.workspace, agentId));
    if (!verify.ok) {
      promptPackErrors.push(`pack(${agentId}) ${verify.errors.join("; ")}`);
    }
    const lintSig = verifyPromptLintSignature(options.workspace, agentId);
    if (!(lintSig.valid || !lintSig.signatureExists)) {
      promptPackErrors.push(`lint(${agentId}) ${lintSig.reason ?? "invalid signature"}`);
    }
    if (verify.lintStatus === "FAIL") {
      promptPackErrors.push(`lint(${agentId}) status FAIL`);
    }
  }
  if (promptPolicyEnforced && promptPackErrors.length > 0) {
    reasons.push(`PROMPT_PACK_INVALID: ${promptPackErrors.join(" | ")}`);
  }
  const writable = workspaceWritable(options.workspace);
  if (!writable) {
    reasons.push("WORKSPACE_NOT_WRITABLE");
  }
  let dbReachable = true;
  try {
    const ledger = openLedger(options.workspace);
    ledger.close();
  } catch {
    dbReachable = false;
    reasons.push("LEDGER_DB_UNREACHABLE");
  }
  const freeMb = freeDiskMb(options.workspace);
  const minFree = Math.max(1, options.minFreeDiskMb ?? 1024);
  if (freeMb === null) {
    reasons.push("DISK_SPACE_CHECK_FAILED");
  } else if (freeMb < minFree) {
    reasons.push(`DISK_SPACE_LOW:${freeMb}MB<${minFree}MB`);
  }
  const tlog = verifyTransparencyLog(options.workspace);
  if (!tlog.ok) {
    reasons.push("TRANSPARENCY_SEAL_INVALID");
  }
  const merkle = verifyTransparencyMerkle(options.workspace);
  if (!merkle.ok) {
    reasons.push("MERKLE_ROOT_INVALID");
  }
  const pluginVerify = verifyPluginWorkspace({ workspace: options.workspace });
  if (!pluginVerify.ok) {
    reasons.push("PLUGIN_INTEGRITY_BROKEN");
  }
  const assurance = await prepareAssuranceReadinessAsync(options.workspace, assertOriginal);
  let assuranceGate = assurance.current();
  const assuranceReasonIndex = reasons.length;
  if (!assuranceGate.ok) {
    reasons.push(...assuranceGate.reasons);
  }
  const auditGate = (() => {
    try {
      return auditReadinessGate(options.workspace);
    } catch (error) {
      return {
        ok: false,
        reasons: [`AUDIT_READY_CHECK_FAILED:${String(error)}`],
        warnings: []
      };
    }
  })();
  if (!auditGate.ok) {
    reasons.push(...auditGate.reasons);
  }
  const valueGate = (() => {
    try {
      return valueReadinessGate(options.workspace);
    } catch (error) {
      return {
        ok: false,
        reasons: [`VALUE_READY_CHECK_FAILED:${String(error)}`],
        warnings: []
      };
    }
  })();
  if (!valueGate.ok) {
    reasons.push(...valueGate.reasons);
  }
  const passportGate = (() => {
    try {
      return passportReadinessGate(options.workspace);
    } catch (error) {
      return {
        ok: false,
        reasons: [`PASSPORT_READY_CHECK_FAILED:${String(error)}`],
        warnings: []
      };
    }
  })();
  if (!passportGate.ok) {
    reasons.push(...passportGate.reasons);
  }
  const trustSig = verifyTrustConfigSignature(options.workspace);
  if (!trustSig.valid) {
    reasons.push(`TRUST_CONFIG_UNTRUSTED:${trustSig.reason ?? "unknown"}`);
  }
  let trustCheck:
    | Awaited<ReturnType<typeof checkNotaryTrust>>
    | null = null;
  try {
    if (trustSig.valid) {
      trustCheck = await checkNotaryTrust(options.workspace);
      if (!trustCheck.ok) {
        for (const reason of trustCheck.reasons) {
          reasons.push(reason);
        }
      }
    }
  } catch (error) {
    reasons.push(`TRUST_CHECK_FAILED:${String(error)}`);
  }
  let blobEncryptionEnabled = true;
  try {
    blobEncryptionEnabled = loadOpsPolicy(options.workspace).opsPolicy.encryption.blobEncryptionEnabled;
  } catch {
    blobEncryptionEnabled = true;
  }
  const vault = vaultStatus(options.workspace);
  if (blobEncryptionEnabled && !vault.unlocked) {
    reasons.push("VAULT_LOCKED_FOR_BLOB_ENCRYPTION");
  }
  const finalAssuranceGate = assurance.current();
  reasons.splice(assuranceReasonIndex, assuranceGate.ok ? 0 : assuranceGate.reasons.length,
    ...(finalAssuranceGate.ok ? [] : finalAssuranceGate.reasons));
  assuranceGate = finalAssuranceGate;
  return {
    ok: reasons.length === 0,
    reasons,
    checks: {
      opsPolicySignatureValid: opsSig.valid,
      forecastPolicySignatureValid: forecastSig.valid,
      benchPolicySignatureValid: benchSig.valid,
      auditPolicySignatureValid: auditPolicySig.valid,
      auditMapSignatureValid: auditMapSig.valid,
      valuePolicySignatureValid: valuePolicySig.valid,
      passportPolicySignatureValid: passportPolicySig.valid,
      canonSignatureValid: canonSig.valid,
      diagnosticBankSignatureValid: bankSig.valid,
      cgxPolicySignatureValid: cgxSig.valid,
      mechanicTargetsSignatureValid: mechanicTargetsSig.valid,
      mechanicProfilesSignatureValid: mechanicProfilesSig.valid,
      mechanicTuningSignatureValid: mechanicTuningSig.valid,
      promptPolicyEnforcement: promptPolicyEnforced ? "ENFORCE" : "OFF",
      promptPolicySignatureValid: promptPolicySig.valid,
      promptPolicySignatureReason: promptPolicySig.reason ?? null,
      promptPackAgents,
      promptPackErrors,
      workspaceWritable: writable,
      dbReachable,
      freeDiskMb: freeMb,
      minFreeDiskMb: minFree,
      transparencyValid: tlog.ok,
      merkleValid: merkle.ok,
      pluginIntegrityValid: pluginVerify.ok,
      assurance: {
        ok: assuranceGate.ok,
        reasons: assuranceGate.reasons,
        warnings: assuranceGate.warnings,
        latestRunId: assuranceGate.latestRunId,
        latestStatus: assuranceGate.latestStatus,
        waiver: assuranceGate.waiver
      },
      audit: {
        ok: auditGate.ok,
        reasons: auditGate.reasons,
        warnings: auditGate.warnings
      },
      value: {
        ok: valueGate.ok,
        reasons: valueGate.reasons,
        warnings: valueGate.warnings
      },
      passport: {
        ok: passportGate.ok,
        reasons: passportGate.reasons,
        warnings: passportGate.warnings
      },
      trustConfigSignatureValid: trustSig.valid,
      trustMode: trustCheck?.mode ?? (() => {
        try {
          return loadTrustConfig(options.workspace).trust.mode;
        } catch {
          return "LOCAL_VAULT";
        }
      })(),
      trustOk: trustCheck?.ok ?? trustSig.valid,
      trustReasons: trustCheck?.reasons ?? [],
      blobEncryptionEnabled,
      vaultUnlocked: vault.unlocked
    }
  };
}

function normalizeMetricRoute(pathname: string): string {
  if (!pathname || pathname === "/") {
    return "/";
  }
  const parts = pathname.split("/").filter((part) => part.length > 0);
  const normalized = parts.map((part) => {
    if (/^[0-9a-f]{16,}$/i.test(part) || /^[0-9a-f-]{24,}$/i.test(part)) {
      return ":id";
    }
    if (/^(run|wo|intent|exec|appr|apprreq|apprdec|lease|blob|seg|bkp|att|tp|bench|cert)_/i.test(part)) {
      return ":id";
    }
    if (part.length > 48) {
      return ":id";
    }
    return part;
  });
  return `/${normalized.join("/")}`;
}

function backupStatusSummary(workspace: string): {
  lastBackupTs: number | null;
  backupAgeDays: number | null;
  warning: boolean;
  warningThresholdDays: number;
  backupEventHash: string | null;
} {
  const threshold = loadOpsPolicy(workspace).opsPolicy.backups.maxBackupAgeDaysWarning;
  const entries = tailTransparencyEntries(workspace, Number.MAX_SAFE_INTEGER);
  const latest = entries.reduce<typeof entries[number] | null>((last, row) =>
    row.type === "BACKUP_CREATED" && (!last || row.ts >= last.ts) ? row : last, null);
  if (!latest) {
    return {
      lastBackupTs: null,
      backupAgeDays: null,
      warning: true,
      warningThresholdDays: threshold,
      backupEventHash: null
    };
  }
  const ageDays = Number(((Date.now() - latest.ts) / (24 * 60 * 60 * 1000)).toFixed(3));
  return {
    lastBackupTs: latest.ts,
    backupAgeDays: ageDays,
    warning: ageDays > threshold,
    warningThresholdDays: threshold,
    backupEventHash: latest.hash
  };
}

function accessContext(auth: AuthContext): AccessContext {
  if (auth.isAdmin) {
    return {
      isAdminToken: true,
      principal: null
    };
  }
  if (!auth.username) {
    return {
      isAdminToken: false,
      principal: null
    };
  }
  return {
    isAdminToken: false,
    principal: {
      userId: auth.username,
      username: auth.username,
      roles: [...auth.roles]
    }
  };
}

function requireRoles(params: {
  auth: AuthContext;
  res: ServerResponse;
  roles: UserRole[];
  workspace: string;
}): boolean {
  const usersSig = verifyUsersConfigSignature(params.workspace);
  const check = enforceRoleOrAdmin({
    access: accessContext(params.auth),
    requiredAny: params.roles,
    usersConfigValid: usersSig.valid || params.auth.sessionAuthSource === "WORKSPACE_ROUTER"
  });
  if (!check.ok) {
    json(params.res, check.status, { error: check.error ?? "forbidden" });
    return false;
  }
  return true;
}

function requiresReadOnlyMode(workspace: string): boolean {
  const usersSig = verifyUsersConfigSignature(workspace);
  const trustSig = verifyTrustConfigSignature(workspace);
  return (usersSig.signatureExists && !usersSig.valid) || !trustSig.valid;
}

function hmacHeaderValue(req: IncomingMessage): string | null {
  const raw = req.headers["x-amc-signature"];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  const alt = req.headers["x-amc-hmac-sha256"];
  if (typeof alt === "string" && alt.trim().length > 0) {
    return alt.trim();
  }
  return null;
}

function resolveWebhookSecret(workspace: string, kind: "feedback" | "outcomes"): { ref: string; secret: string } | null {
  const refs =
    kind === "feedback"
      ? ["vault:integrations/feedback-webhook", "vault:integrations/ops-webhook"]
      : ["vault:integrations/outcomes-webhook", "vault:integrations/ops-webhook"];
  for (const ref of refs) {
    try {
      const secret = resolveSecretRef(workspace, ref);
      if (secret && secret.length > 0) {
        return { ref, secret };
      }
    } catch {
      // ignore and try fallback ref
    }
  }
  return null;
}

interface OutcomeHistoryRow {
  reportId: string;
  ts: number;
  valueScore: number;
  economicSignificanceIndex: number;
  valueRegressionRisk: number;
  trustLabel: string;
  observedCoverageRatio: number;
}

function listOutcomeHistory(workspace: string, agentId: string, limit = 20): OutcomeHistoryRow[] {
  const dir = join(getAgentPaths(workspace, agentId).rootDir, "outcomes", "reports");
  if (!pathExists(dir)) {
    return [];
  }
  const rows = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        const parsed = JSON.parse(readUtf8(join(dir, name))) as Record<string, unknown>;
        return {
          reportId: String(parsed.reportId ?? name.replace(/\.json$/, "")),
          ts: Number(parsed.ts ?? 0),
          valueScore: Number(parsed.valueScore ?? 0),
          economicSignificanceIndex: Number(parsed.economicSignificanceIndex ?? 0),
          valueRegressionRisk: Number(parsed.valueRegressionRisk ?? 0),
          trustLabel: String(parsed.trustLabel ?? "UNTRUSTED CONFIG"),
          observedCoverageRatio: Number(parsed.observedCoverageRatio ?? 0)
        };
      } catch {
        return null;
      }
    })
    .filter((row): row is OutcomeHistoryRow => row !== null)
    .sort((a, b) => a.ts - b.ts);
  return rows.slice(Math.max(0, rows.length - Math.max(1, limit)));
}

function listExperimentHistory(workspace: string, agentId: string): Array<{
  experimentId: string;
  name: string;
  casebookId: string;
  latestRun: Record<string, unknown> | null;
  /** Why the newest run was not shown: unreadable, unsealed, or for another candidate. */
  latestRunProblem: string | null;
}> {
  // Reads go through the experiment store: only real experiments, and only a verified latest run.
  return experimentListCli({ workspace, agentId }).map((row) => {
    let latestRun: Record<string, unknown> | null = null;
    let latestRunProblem: string | null = null;
    try {
      latestRun = experimentLatestRunCli({ workspace, agentId, experimentId: row.experimentId }) as unknown as Record<string, unknown> | null;
    } catch { // A fixed reason: the error text names server paths, and VIEWER roles read this list.
      latestRunProblem = "the latest run is unreadable, unsealed or for another candidate; inspect it with amc experiment analyze";
    }
    return { experimentId: row.experimentId, name: row.name, casebookId: row.casebookId, latestRun, latestRunProblem };
  });
}



function currentSigningAuthority(req: IncomingMessage, res: ServerResponse, workspace: string, token: () => string,
  initial: NonNullable<ReturnType<typeof authenticate>>, requested: UserRole[]) {
  const roles = [...requested], expected = { isAdmin: initial.isAdmin, userId: initial.userId, agentId: initial.agentId };
  return () => {
    const current = authenticate(req, workspace, token());
    if (!current || current.isAdmin !== expected.isAdmin || current.userId !== expected.userId || current.agentId !== expected.agentId) {
      if (!res.headersSent) json(res, 401, { error: "authenticated authority changed while signing" });
      throw new Error("authenticated authority changed while signing");
    }
    if (!requireRoles({ auth: current, res, workspace, roles })) throw new Error("authenticated authority changed while signing");
  };
}

function currentOrgRunActor(req: IncomingMessage, workspace: string, token: () => string, initial: NonNullable<ReturnType<typeof authenticate>>) {
  workspace = resolve(workspace);
  const expected = { isAdmin: initial.isAdmin, userId: initial.userId, agentId: initial.agentId };
  return () => {
    const current = authenticate(req, workspace, token());
    if (!current || current.isAdmin !== expected.isAdmin || current.userId !== expected.userId || current.agentId !== expected.agentId)
      throw new Error("authenticated authority changed while preparing optional org recompute");
    const usersSig = verifyUsersConfigSignature(workspace);
    const check = enforceRoleOrAdmin({ access: accessContext(current), requiredAny: ["OPERATOR", "OWNER"],
      usersConfigValid: usersSig.valid || current.sessionAuthSource === "WORKSPACE_ROUTER" });
    if (!check.ok) throw new Error(check.error ?? "optional org recompute authority refused");
  };
}

async function writeConsoleSnapshot(workspace: string, beforePublish: () => void) {
  const state = readStudioState(workspace);
  const agents = listAgents(workspace).map((agent) => agent.id);
  if (!agents.includes("default")) {
    agents.push("default");
  }
  const agentSummaries = agents.map((agentId) => agentLastStatus(workspace, agentId));
  const payload: Record<string, unknown> = {
    v: 1,
    ts: Date.now(),
    studio: state
      ? {
          running: true,
          host: state.host,
          apiPort: state.apiPort,
          gatewayPort: state.gatewayPort,
          proxyPort: state.proxyPort,
          currentAgent: state.currentAgent,
          untrustedConfig: state.untrustedConfig
        }
      : { running: false },
    agents: agentSummaries
  };
  return publishConsoleSnapshotAsync(workspace, payload, beforePublish);
}

function findVerifiedApproval(workspace: string, approvalId: string): { agentId: string; approval: ReturnType<typeof loadApprovalRequestRecord> } | null {
  const candidates = new Set<string>(listAgents(workspace).map((agent) => agent.id));
  candidates.add("default");
  for (const agentId of candidates) {
    try {
      const approval = loadApprovalRequestRecord({
        workspace,
        agentId,
        approvalRequestId: approvalId,
        requireValidSignature: true
      });
      return {
        agentId,
        approval
      };
    } catch {
      continue;
    }
  }
  return null;
}

export async function startStudioApiServer(input: StudioApiOptions): Promise<{
  server: Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}> {
  const { options, active: bootstrapAuthority, listener } = studioAdminAuthority(input);
  if (!options.routerSecret) assertStandaloneWorkspace(options.workspace);
  beforeServiceUpdate(options.workspace);
  const recoveryHead = catalogRecoveryHead(options.workspace, options.host, options.routerSecret !== undefined);
  if (options.expectedCatalogRecoveryHead && recoveryHead !== options.expectedCatalogRecoveryHead) throw new Error("The recovery plan changed before startup.");
  let setupOwner: ReturnType<typeof firstOwnerSetup> | undefined;
  const takesLinks = (): boolean => !shuttingDown && !recoveryHead && !requiresReadOnlyMode(options.workspace) && mayStartHere(options);
  if (recoveryHead) requireRecoveryVault(options.workspace);
  else {
    prepareAgentTokenIndex(options.workspace);
    const passportStartup = capturePassportInitialization(options.workspace);
    await promptInitForApi(options.workspace);
    await passportStartup.initialize();
  }
  const toolhub = recoveryHead ? undefined : new ToolHubService(options.workspace);
  function pickAgentApproval(workspace: string, approvalId: string) {
    const found = findVerifiedApproval(workspace, approvalId);
    if (!found) toolhub?.commandReviews.onUnavailableRequest(approvalId);
    return found;
  }
  const nativeTaskService = recoveryHead ? undefined : createNativeTaskService({ workspace: options.workspace, onApproval: (type, agentId) => emitOrgEvent(type, orgNodeIdsForAgent(agentId)) });
  const orgSse = new OrgSseHub();
  const orgStreams = createStreamCap(64, 4); // LIVE-RUNTIME-13, SR-8: per hub and principal, counted at the route (src/org is not edited)
  const remoteTraces = process.env.AMC_OTLP_REMOTE_TRACES === "1";
  const allowedCidrs = options.allowedCidrs ?? LOOPBACK_CIDRS;
  const allowByIp = (ip: string): boolean => ipAllowedByCidrs(ip, allowedCidrs);
  const allowedHostnames = allowedHostnamesFrom([...(options.corsAllowedOrigins ?? []), ...(options.nativeAllowedOrigins ?? []), options.host, process.env.AMC_HOST_PUBLIC_BASEURL]);
  const passwords = studioPasswordLogin(options.workspace, recoveryHead);
  const signingThrottle = createSigningThrottle(); // review M3-1: signing's own buckets, never /auth/login's
  const healthLimiter = makeRateLimiter(120, 60_000);
  const authLimiter = makeRateLimiter(20, 60_000);
  const writeLimiter = makeRateLimiterDetailed(180, 60_000);
  const leaseWriteLimiter = makeRateLimiterDetailed(600, 60_000); // S-01: what programs send with a lease; the rate of one `amc connect` lease
  const pairRedeemLimiter = makeRateLimiter(40, 60_000);
  const apiLimiter = makeRateLimiterDetailed(240, 60_000);
  const privilegedApiLimiter = makeRateLimiterDetailed(600, 60_000), localReadLimiter = makeRateLimiterDetailed(1800, 60_000);

  const emitOrgEvent = (type: Parameters<OrgSseHub["emit"]>[0]["type"], nodeIds?: string[]): void => {
    const config = (() => {
      try {
        return loadOrgConfig(options.workspace);
      } catch {
        return null;
      }
    })();
    const ids = nodeIds && nodeIds.length > 0
      ? nodeIds
      : config
        ? config.nodes.map((node) => node.id)
        : [];
    orgSse.emit({
      type,
      nodeIds: [...new Set(ids)].sort((a, b) => a.localeCompare(b)),
      ts: Date.now(),
      version: 1
    });
  };

  const orgNodeIdsForAgent = (agentId: string): string[] => {
    try {
      const config = loadOrgConfig(options.workspace);
      return config.memberships
        .filter((row) => row.agentId === agentId)
        .flatMap((row) => row.nodeIds)
        .filter((id, index, arr) => arr.indexOf(id) === index)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  };


  const recomputeOwnedOrgAndEmit = async (nodeIds: string[], beforePublish: () => void): Promise<void> => {
    try { await recomputeOrgScorecardsApiAsync({ workspace: options.workspace, window: "14d" }, { beforePublish }); }
    catch { /* Preserve the existing best-effort secondary recompute contract. */ }
    emitOrgEvent("ORG_SCORECARD_UPDATED", nodeIds);
  };

  const emitForecastEvents = (params: {
    agentId: string | null;
    advisories: Array<{ severity: "INFO" | "WARN" | "CRITICAL"; category: string }>;
    status: "OK" | "INSUFFICIENT_EVIDENCE";
  }): void => {
    const nodeIds = params.agentId ? orgNodeIdsForAgent(params.agentId) : undefined;
    emitOrgEvent("FORECAST_UPDATED", nodeIds);
    if (params.status === "INSUFFICIENT_EVIDENCE") {
      emitOrgEvent("ANOMALY_DETECTED", nodeIds);
    }
    if (params.advisories.some((advisory) => advisory.category === "DRIFT")) {
      emitOrgEvent("DRIFT_DETECTED", nodeIds);
    }
    if (params.advisories.length > 0) {
      emitOrgEvent("ADVISORY_CREATED", nodeIds);
    }
  };

  let shuttingDown = false; const outcomeOrgWork = createStudioOutcomeOrgWork();
  const integrationQueueWork = new Set<Promise<void>>();
  const drainIntegrationQueue = (): void => {
    const work = import("../integrations/connectionNotices.js").then(async ({ reconcileNotices }) => {
      await reconcileNotices(options.workspace);
      return drainDueIntegrationDeliveriesWithAuthority({ workspace: options.workspace }, () => {
      if (shuttingDown) throw new Error("integration queue worker stopped");
    }); }).then(() => undefined, () => undefined); // Durable queue state remains available for a later tick.
    integrationQueueWork.add(work); void work.then(() => integrationQueueWork.delete(work));
  };

  const forecastSchedulerWork = new Set<Promise<void>>();
  const scheduledWork = () => {
    try {
      drainIntegrationQueue();
      nightTestsTick(options.workspace);
      const orgWorkspace = resolve(options.workspace), orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (shuttingDown) throw new Error("scheduler org recompute stopped"); if (resolve(options.workspace) !== orgWorkspace) throw new Error("original scheduler workspace changed while preparing optional org recompute"); }, emitOrgEvent); const readinessWorkspace = options.workspace;
      const readiness = buildReadiness({ ...options, workspace: orgWorkspace }, () => {
        if (shuttingDown) throw new Error("assurance readiness scheduler stopped");
        if (options.workspace !== readinessWorkspace || resolve(readinessWorkspace) !== orgWorkspace) throw new Error("original scheduler readiness workspace changed");
      });
      const forecastWork = readiness.then(async (state) => {
        const tick = await schedulerTickAsync({
          workspace: options.workspace,
          workspaceReady: state.ok
        });
        const promptTick = await promptSchedulerTick({
          workspace: options.workspace,
          workspaceReady: state.ok
        }, { beforePublish: () => { if (shuttingDown) throw new Error("prompt scheduler stopped"); } });
        const assuranceTick = await assuranceSchedulerTick({
          workspace: options.workspace,
          workspaceReady: state.ok
        }, { beforePublish: () => { if (shuttingDown) throw new Error("assurance scheduler stopped"); } });
        const auditTick = await auditSchedulerTick({
          workspace: options.workspace,
          workspaceReady: state.ok
        }, { beforePublish: () => { if (shuttingDown) throw new Error("audit scheduler stopped"); } });
        const valueTick = await valueSchedulerTick({
          workspace: options.workspace,
          workspaceReady: state.ok
        });
        if (tick.ran) {
          await orgSecondary.run("FORECAST_UPDATED");
        }
        if (promptTick.ran) {
          emitPromptPackSse({
            hub: orgSse,
            type: "PROMPT_PACK_UPDATED"
          });
        }
        if (assuranceTick.ran) {
          emitAssuranceSse({
            hub: orgSse,
            type: "ASSURANCE_RUN_UPDATED"
          });
          emitOrgEvent("ASSURANCE_RUN_COMPLETED");
          emitAssuranceSse({
            hub: orgSse,
            type: "ASSURANCE_CERT_UPDATED"
          });
        }
        if (auditTick.ran) {
          emitAuditSse({
            hub: orgSse,
            type: "AUDIT_BINDER_UPDATED"
          });
        }
        if (valueTick.ran) {
          emitValueSse({
            hub: orgSse,
            type: "VALUE_UPDATED"
          });
          if (valueTick.status === "INSUFFICIENT_EVIDENCE") {
            emitValueSse({
              hub: orgSse,
              type: "VALUE_EVIDENCE_INSUFFICIENT"
            });
          }
        }
        // P1-25: a no-op unless time.tsa is configured; pending checkpoints retry on the next tick.
        if (state.ok) await timeCheckpointTick(options.workspace);
      }).catch(() => {
        // Scheduler loop is best effort; failures are surfaced via explicit endpoints and subsequent ticks.
      });
      forecastSchedulerWork.add(forecastWork); void forecastWork.then(() => forecastSchedulerWork.delete(forecastWork), () => forecastSchedulerWork.delete(forecastWork));
    } catch {
      // Scheduler is best effort; readiness and explicit refresh endpoints remain authoritative.
    }
  };

  let inFlightRequests = 0;
  let handlersFinished: (() => void) | undefined;
  const openSockets = new Set<Socket>();

  const server = createServer(async (req, res) => {
    if (shuttingDown) {
      res.setHeader("connection", "close");
      json(res, 503, { error: "server shutting down" });
      return;
    }

    const requestStartedAt = Date.now();
    let metricRoute = "/unknown";
    const metricMethod = (req.method ?? "GET").toUpperCase();
    res.once("finish", () => {
      recordHttpRequestMetric(metricRoute, metricMethod, res.statusCode || 0, Date.now() - requestStartedAt);
    });
    const url = requestUrl(req, res);
    if (!url) return;
    inFlightRequests += 1;
    try {
      // Follow-up 11: a workspace API the host router started answers the router only.
      if (options.sessionAuthority) bindSessionAuthority(req, options.sessionAuthority);
      if (options.routerSecret !== undefined && !routerSecretValid(req, options.routerSecret)) { json(res, 403, { error: "this workspace API answers its host router only" }); return; }
      // LIVE-RUNTIME-19, SR-4: a request no trusted proxy forwarded must name a host DNS rebinding cannot forge.
      const { clientIp, trustForwarded, addressTrusted } = resolveClientAddress(req, { trustedProxyHops: options.trustedProxyHops ?? 0, trustedProxyCidrs: options.trustedProxyCidrs ?? [] });
      if (!trustForwarded && !hostAllowed(req.headers.host, allowedHostnames)) {
        json(res, 403, { error: "host not allowed" });
        return;
      }
      if (req.method === "POST" && req.url?.split("?")[0] === "/auth/start" && req.headers.origin !== "http://" + req.headers.host) {
        json(res, 403, linkDone); return;
      }
      if (!allowCors(req, res, options, trustForwarded)) {
        return;
      }
      if (!allowByIp(clientIp)) {
        json(res, 403, { error: "client IP not allowed", ip: clientIp });
        return;
      }

      const pathname = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();
      applySecurityHeaders(res, { trustedHttps: requestUsesHttps(req, trustForwarded), noStore: !isConsoleStaticAsset(pathname) }); // LIVE-RUNTIME-07
      metricRoute = normalizeMetricRoute(pathname);
      bindStudioResultRoute(res, method, pathname, options.workspace);
      assertPlainRequestPath(pathname);

      if (recoveryHead && method === "GET" && ["/", "/console", "/console/", "/console/home"].includes(pathname)) {
        res.writeHead(302, { location: "/console/a4", "cache-control": "no-store" }).end();
        return;
      }
      // Browsers ask for /favicon.ico by themselves: answer with the console's icon instead of a 401 (C-14).
      if (pathname === "/favicon.ico" && method === "GET" && serveConsolePath("/console/assets/icons/favicon-32.png", res)) {
        return;
      }
      if (pathname.startsWith("/console")) {
        if ((method === "GET" || method === "HEAD") && serveConsolePath(pathname, res, "/console", url.searchParams.get("agent"))) {
          return;
        }
      }

      // Apply the closed list before public dispatch or write throttling. What a start link opened stays on this computer. Page files carry no session authority.
      const accountOnly = pathname.startsWith("/api/v1/a4/");
      const outside = !isThisComputerRoute(pathname, method, req.url);
      if (outside || !pathname.startsWith("/auth/")) {
        const cookie = signInFrom(options.workspace, req.headers.cookie);
        if (cookie && !secretEquals(req.headers["x-amc-admin-token"], options.token) &&
            verifyTrackedSessionToken({ workspace: options.workspace, token: cookie, acceptScope: "this_computer" }).payload?.scope === "this_computer" &&
            (outside || !fromThisComputer(req, req.socket.localPort!) || regulatedWorkspace(options.workspace) || (accountOnly && peopleState(options.workspace) !== "first"))) {
          json(res, 403, ACCOUNT_NEEDED); return;
        }
      }
      const locked = secretEquals(req.headers["x-amc-admin-token"], options.token) ? null : await lockedAnswer(options.workspace, req, pathname);
      if (locked) { orgSse.checkClients(); json(res, 401, locked); return; }
      if (pathname === "/auth/start" || pathname === "/auth/login" || pathname === "/auth/first-owner" || pathname === "/auth/owner-check" || pathname === "/auth/unlock") {
        if (!authLimiter(`auth:${clientIp}`)) {
          json(res, 429, { error: "too many login attempts" });
          return;
        }
      } else if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
        // Telemetry, hooks, model calls and tool calls of an agent count apart, so a busy agent cannot use up what a person at the same address may do.
        const byAgent = isOtlpPath(pathname) || pathname.startsWith("/bridge/")
          || (pathname.startsWith("/toolhub/") && extractLeaseCarrier({ headers: req.headers }).leaseToken !== null);
        const writes = (byAgent ? leaseWriteLimiter : writeLimiter)(`write:${clientIp}`);
        if (!writes.allowed) {
          res.setHeader("retry-after", String(writes.retryAfterSeconds));
          json(res, 429, { error: "too many write requests" });
          return;
        }
      }

      // T-094: no CLI bridge, identity or adapter run route behind the host router, for any role. A workspace owner is scoped to one workspace; these act on the host.
      if (options.routerSecret !== undefined && isHostModeRefusedPath(pathname)) {
        json(res, 404, { error: "not found" });
        return;
      }

      if (recoveryHead && !recoveryRoute(pathname, method)) {
        json(res, 403, { ok: false, code: "CATALOG_RECOVERY_ONLY", error: "Only catalog review is available. Restart Studio after the update." });
        return;
      }
      if (pathname === "/health" || pathname === "/healthz") {
        if (!healthLimiter(`health:${clientIp}`)) {
          json(res, 429, { error: "rate limited" });
          return;
        }
        const nonce = req.headers["x-amc-challenge"];
        const secret = typeof nonce === "string" && /^[a-f0-9]{48}$/.test(nonce) ? listener() : null;
        if (secret && typeof nonce === "string" && req.socket.localPort && !options.routerSecret && !options.trustedProxyHops &&
            !options.trustedProxyCidrs?.length && (options.host === "127.0.0.1" || (options.host === "0.0.0.0" && fromThisComputer(req, req.socket.localPort)))) {
          res.setHeader("x-amc-listener", listenerProof(secret, nonce, process.pid, req.socket.localPort));
          if (takesLinks()) res.setHeader("x-amc-links", "1");
        }
        json(res, 200, buildHealthPayload(options.workspace));
        return;
      }

      const traceAdmission = {
        hostedIdentity: options.routerSecret ? options.hostedTraceIdentity : undefined,
        origins: () => nativeAllowedBrowserOrigins(options.host, (server.address() as { port?: number } | null)?.port ?? options.port,
          [...(options.corsAllowedOrigins ?? []), ...(options.nativeAllowedOrigins ?? [])]),
        readOnly: () => requiresReadOnlyMode(options.workspace),
      };
      if (await handleDecisionReadRoute(req, res, url, options.workspace, traceAdmission.origins)) return;
      if (await handleTraceReviewRoute(req, res, url, options.workspace, traceAdmission)) return;
      if (await handleProjectTraceRoute(req, res, url, options.workspace, options.token, traceAdmission)) return;

      // ── AMC REST API v1 ─────────────────────────────────────────────
      if (pathname.startsWith("/api/v1/")) {
        bindRequestContext(res, { requestId: resolveRequestId(req, { trustInbound: trustForwarded }), method, path: pathname, startedAt: requestStartedAt, emitOrgEvent });
        const handled = await handleStudioApiDelegation({
          pathname,
          method,
          clientIp,
          workspace: options.workspace,
          token: options.token,
          req,
          res,
          authenticate,
          requireRoles: (params) => requireRoles({ auth: params.auth as AuthContext, res: params.res, workspace: params.workspace, roles: params.roles as UserRole[] }),
          json,
          apiLimiter,
          privilegedApiLimiter, localReadLimiter,
          nativeTaskService, toolhub, catalogRecoveryOnly: !!recoveryHead, signing: { signingThrottle, trustForwarded, linkPhone: passwords.link },
          nativeExecutionAllowed: () => !requiresReadOnlyMode(options.workspace),
          nativeAllowedOrigins: isNativeProtectedPath(pathname, method) ? nativeAllowedBrowserOrigins(options.host,
            (server.address() as { port?: number } | null)?.port ?? options.port,
            [...(options.corsAllowedOrigins ?? []), ...(options.nativeAllowedOrigins ?? [])]) : undefined,
          setRateLimitHeaders: (response, decision) => setRateLimitHeaders(response, decision)
        });
        if (handled && method === "POST" && res.statusCode >= 200 && res.statusCode < 300 && writesHouseRule(url.pathname))
          emitOrgEvent("HOUSE_RULES_CHANGED");
        if (handled) return;
      }

      if (pathname === "/readyz") {
        if (!healthLimiter(`ready:${clientIp}`)) {
          json(res, 429, { error: "rate limited" });
          return;
        }
        const readinessWorkspace = options.workspace, readinessRoot = resolve(readinessWorkspace);
        const readiness = await buildReadiness({ ...options, workspace: readinessRoot }, () => {
          if (shuttingDown) throw new Error("readiness check stopped");
          if (options.workspace !== readinessWorkspace || resolve(readinessWorkspace) !== readinessRoot) throw new Error("original readiness workspace changed");
        });
        // LIVE-RUNTIME-14 (D-R10): probes read status and reason codes; messages and checks go to signed-in humans only.
        // A non-writing check: requireRoles would answer agents and role-less callers 403 instead of the anonymous body.
        const readyAuth = authenticate(req, options.workspace, options.token);
        const human = readyAuth !== null && enforceRoleOrAdmin({ access: accessContext(readyAuth), requiredAny: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"],
          usersConfigValid: verifyUsersConfigSignature(options.workspace).valid || readyAuth.sessionAuthSource === "WORKSPACE_ROUTER" }).ok;
        json(res, readiness.ok ? 200 : 503, {
          status: readiness.ok ? "READY" : "NOT_READY",
          reasons: human ? readiness.reasons : readiness.reasons.map((reason) => reason.split(":", 1)[0]!.trim()),
          ...(human ? { checks: readiness.checks } : {}),
          ts: Date.now()
        });
        return;
      }

      if (pathname === "/events/org" && req.method === "GET") {
        const auth = authenticate(req, options.workspace, options.token);
        if (!auth) {
          json(res, 401, { error: "missing or invalid token" });
          return;
        }
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] })) {
          return;
        }
        const principal = auth.userId ? `user:${auth.userId}` : auth.agentId ? `agent:${auth.agentId}` : auth.isAdmin ? "admin-token" : `ip:${clientIp}`;
        const release = orgStreams.admit(principal, () => res.destroy(), auth.isAdmin); // destroy: no write lands after it
        if (!release) { json(res, 503, { error: "too many event streams" }); return; }
        res.once("close", release);
        orgSse.addClient(res, () => authenticate(req, options.workspace, options.token)?.userId === auth.userId);
        return;
      }

      if (pathname === "/console/snapshot" && req.method === "GET") {
        const auth = authenticate(req, options.workspace, options.token);
        if (!auth) {
          json(res, 401, { error: "missing or invalid token" });
          return;
        }
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] })) {
          return;
        }
        try {
          const snapshot = await writeConsoleSnapshot(options.workspace, currentSigningAuthority(req, res, options.workspace, () => options.token, auth,
            ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]));
          json(res, 200, { ...snapshot.payload, snapshotPath: snapshot.path, signaturePath: snapshot.sigPath });
        } catch (error) {
          if (!res.headersSent) json(res, consoleSnapshotErrorStatus(error), { error: "Console snapshot unavailable", code: CONSOLE_SNAPSHOT_UNAVAILABLE });
        }
        return;
      }

      // OTLP/HTTP rows are always self-reported. Proxy access requires a separate opt-in.
      if (isOtlpPath(pathname)) return void await handleOtlpHttp({ workspace: options.workspace, req, res, url, pathname,
        ingress: otlpIngress(req, options, remoteTraces, trustForwarded, clientIp) });

      if (pathname.startsWith("/bridge/")) {
        const state = options.gatewayListenerUrl ? null : readStudioState(options.workspace);
        const gatewayBaseUrl = options.gatewayListenerUrl ?? (state ? `http://${state.host}:${state.gatewayPort}` : null);
        const handled = await handleBridgeRequest({
          workspace: options.workspace,
          req,
          res,
          url,
          pathname,
          maxRequestBytes: options.maxRequestBytes ?? 1_048_576,
          gatewayBaseUrl
        });
        if (handled) {
          return;
        }
      }

      const lanMode = loadLanMode(options.workspace);
      const lanSig = verifyLanModeSignature(options.workspace);
      if (pathname === "/auth/start" && req.method === "POST") {
        const result = await startLink(options.workspace, req, res, () => readBody(req, 2048),
          takesLinks);
        json(res, result ? 200 : 403, result ?? linkDone);
        return;
      }
      if (pathname === "/auth/first-owner" && setupOwner) {
        const result = await setupOwner(req, () => readBody(req, Math.min(8192, options.maxRequestBytes ?? 8192)));
        json(res, result.status, result.body);
        return;
      }

      if (pathname === "/auth/organisation" && method === "GET") {
        // Before the sign-in, because whoever cannot sign in needs the contact most. Only these two texts.
        if (!healthLimiter(`organisation:${clientIp}`)) { json(res, 429, { error: "rate limited" }); return; }
        json(res, 200, { message: organisationMessage() });
        return;
      }

      if (pathname === "/pair/create" && req.method === "POST") {
        const auth = authenticate(req, options.workspace, options.token);
        if (!auth) {
          json(res, 401, { error: "missing or invalid token" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { ttlSeconds?: number; ttlMinutes?: number; agentName?: string; mode?: string })
          : {};
        const wantsAgentPair = typeof parsed.agentName === "string" && parsed.agentName.trim().length > 0;
        if (wantsAgentPair) {
          if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["OWNER", "OPERATOR"] })) {
            return;
          }
          const ttlMinutes = Math.max(1, Math.trunc(Number(parsed.ttlMinutes ?? 10)));
          const created = createBridgePairingCode({
            workspace: options.workspace,
            agentName: parsed.agentName!,
            ttlMinutes
          });
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "PAIR_CREATED",
            severity: "LOW",
            payload: {
              pairingId: created.pairingId,
              expiresTs: created.expiresTs,
              mode: "AGENT_BRIDGE",
              agentId: created.agentId
            }
          });
          json(res, 200, {
            code: created.code,
            pairingId: created.pairingId,
            agentId: created.agentId,
            expiresTs: created.expiresTs,
            mode: "AGENT_BRIDGE"
          });
          return;
        }

        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["OWNER"] })) {
          return;
        }
        if (!lanMode.enabled || !lanMode.requirePairing || !lanSig.valid) {
          json(res, 400, { error: "pairing is not enabled" });
          return;
        }
        const ttlSeconds = Math.max(60, Number(parsed.ttlSeconds ?? 10 * 60));
        const created = createPairingCode({
          workspace: options.workspace,
          ttlMs: ttlSeconds * 1000
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PAIR_CREATED",
          severity: "LOW",
          payload: {
            pairingId: created.id,
            expiresTs: created.expiresTs,
            mode: "LAN_LOGIN"
          }
        });
        json(res, 200, {
          code: created.code,
          pairingId: created.id,
          expiresTs: created.expiresTs,
          mode: "LAN_LOGIN"
        });
        return;
      }

      if (pathname === "/pair/redeem" && req.method === "POST") {
        if (!pairRedeemLimiter(`pair-redeem:${clientIp}`)) {
          writeUnprovenCallerAudit(clientIp, {
            workspace: options.workspace,
            auditType: "PAIR_REDEEM_RATE_LIMITED",
            severity: "MEDIUM",
            payload: {
              ip: clientIp
            }
          });
          json(res, 429, { error: "pair redemption rate limited" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { code?: string; leaseTtlMinutes?: number }) : {};
        if (!parsed.code || parsed.code.trim().length === 0) {
          json(res, 400, { error: "pairing code is required" });
          return;
        }
        const redeemed = redeemBridgePairingCode({
          workspace: options.workspace,
          code: parsed.code,
          leaseTtlMinutes: parsed.leaseTtlMinutes
        });
        if (!redeemed.ok || !redeemed.lease || !redeemed.payload) {
          writeUnprovenCallerAudit(clientIp, {
            workspace: options.workspace,
            auditType: "PAIR_REDEEM_FAILED",
            severity: "MEDIUM",
            payload: {
              reason: redeemed.error ?? "unknown"
            }
          });
          json(res, 400, { error: redeemed.error ?? "pair redemption failed" });
          return;
        }
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PAIR_REDEEMED",
          severity: "LOW",
          payload: {
            pairingId: redeemed.pairingId,
            agentId: redeemed.payload.agentId,
            leaseId: redeemed.payload.leaseId,
            expiresTs: redeemed.payload.expiresTs
          }
        });
        json(res, 200, {
          ok: true,
          pairingId: redeemed.pairingId,
          agentId: redeemed.payload.agentId,
          workspaceId: redeemed.payload.workspaceId,
          expiresTs: redeemed.payload.expiresTs,
          lease: redeemed.lease
        });
        return;
      }

      if (pathname === "/pair/claim" && req.method === "POST") {
        if (!lanMode.enabled || !lanMode.requirePairing || !lanSig.valid) {
          json(res, 400, { error: "pairing is not enabled" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { code?: string }) : {};
        if (!parsed.code || parsed.code.trim().length === 0) {
          json(res, 400, { error: "pairing code is required" });
          return;
        }
        const claimed = await claimPairingForResponseAsync({
          workspace: options.workspace,
          code: parsed.code.trim(),
          res,
          ttlSeconds: 10 * 60
        });
        if (!claimed.ok) {
          writeUnprovenCallerAudit(clientIp, {
            workspace: options.workspace,
            auditType: "PAIR_EXPIRED",
            severity: "MEDIUM",
            payload: {
              reason: claimed.error ?? "claim failed"
            }
          });
          json(res, 400, { error: claimed.error ?? "pairing failed" });
          return;
        }
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PAIR_CLAIMED",
          severity: "LOW",
          payload: {
            pairingId: claimed.pairingId,
            expiresTs: claimed.expiresTs
          }
        });
        json(res, 200, { ok: true, expiresTs: claimed.expiresTs });
        return;
      }

      if ((pathname === "/auth/login" && req.method === "POST") ||
          (pathname === "/auth/owner-check" && (req.method === "GET" || req.method === "POST"))) {
        const usersSig = verifyUsersConfigSignature(options.workspace);
        if (!usersSig.valid) {
          json(res, 403, { error: usersSig.reason === "users config missing" ? "users config missing; login blocked" : "users config signature invalid; login blocked" });
          return;
        }
        if (lanMode.enabled && lanMode.requirePairing && lanSig.valid) {
          // Whoever sits at this computer needs no code for it. Behind a proxy AMC cannot tell who that is.
          const here = !options.trustedProxyHops && !options.trustedProxyCidrs?.length && req.socket.localPort !== undefined &&
            (method === "GET" ? fromThisComputer(req, req.socket.localPort) : directSameOrigin(req, req.socket.localPort));
          const paired = here || pairingCookieValid(options.workspace, req.headers.cookie);
          if (!paired) {
            json(res, 403, { error: "pairing required before login" });
            return;
          }
        }
        const check = pathname === "/auth/owner-check";
        if ((req.headers.origin && !traceAdmission.origins().includes(req.headers.origin)) ||
            (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") ||
            (check && req.method === "POST" && req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")) {
          json(res, 403, { error: "Use the sign-in page on this device." });
          return;
        }
        const body = req.method === "POST" ? await readBody(req, Math.min(options.maxRequestBytes ?? 16384, 16384)) : "";
        await passwords.handle(req, res, check, body ? JSON.parse(body) ?? {} : {}, requestUsesHttps(req, trustForwarded),
          clientIp, addressTrusted, options.token, (status, response) => json(res, status, response));
        return;
      }

      if (await answerLockRoute({ workspace: options.workspace, req, res, pathname, origins: traceAdmission.origins(), throttle: signingThrottle,
        read: () => readBody(req, 16_384), answer: (status, body) => json(res, status, body), trustForwarded, closeNews: () => orgSse.checkClients() })) return;
      if ((pathname === "/auth/sessions" && req.method === "GET") || (pathname === "/auth/logout" && req.method === "POST")) {
        const raw = req.method === "POST" ? await readBody(req, options.maxRequestBytes ?? 1_048_576) : undefined;
        const { ok, payload } = sessionFromRequest({ workspace: options.workspace, req });
        const token = signInFrom(options.workspace, req.headers.cookie);
        const result = manageSignIns(options.workspace, token, ok && !!payload && !payload.scope && payload.userId !== "local-demo", raw);
        if (result) {
          if (req.method === "POST" && result.status === 200) orgSse.checkClients();
          json(res, result.status, result.body);
          return;
        }
        passwords.clear(req);
        if (token) {
          revokeSessionByToken({
            workspace: options.workspace,
            token
          });
        }
        orgSse.checkClients();
        clearSignIn(options.workspace, req, res, requestUsesHttps(req, trustForwarded));
        clearPairingCookie(res);
        if (payload) await nativeTaskService?.endPlanChats?.("session:LOCAL_USER:" + payload.userId);
        const outcome = payload ? await endSignIns(options.workspace, {
          principalId: "session:LOCAL_USER:" + payload.userId, session: nativeCsrfTokenForSession(payload)
        }) : {};
        json(res, 200, { ok: true, ...outcome });
        return;
      }

      if (pathname === "/auth/me" && req.method === "GET") {
        const bootstrap = bootstrapAuthority();
        const auth = authenticate(req, options.workspace, bootstrap?.token ?? "");
        if (auth?.isAdmin && bootstrap) {
          json(res, 200, {
            userId: "bootstrap-admin",
            nativeCsrfToken: null,
            username: auth.username ?? "bootstrap-admin",
            roles: [...auth.roles],
            issuedTs: bootstrap.issuedTs,
            expiresTs: bootstrap.expiresTs
          });
          return;
        }
        const session = sessionFromRequest({ workspace: options.workspace, req });
        if (!session.ok || !session.payload) {
          json(res, 401, { error: session.error ?? "not authenticated" });
          return;
        }
        const marked = session.payload.scope === "this_computer";
        const own = !marked && session.authSource === "LOCAL_USER" && session.payload.userId !== "local-demo"
          ? activeUserRecord(options.workspace, session.payload.userId) : null;
        const ownerNotices = marked ? [] : ownerNoticesFor(options.workspace, session.payload.userId);
        json(res, 200, {
          ...(marked && { thisComputer: true, account: peopleState(options.workspace) === "owner" }),
          userId: session.payload.userId,
          ...(own && { createdTs: own.createdTs, fullName: own.fullName, endsTs: own.endsTs, lent: own.lent, secondStep: needsSecondStep(own, signInRule(options.workspace)) }),
          ...sessionSettings(marked ? null : `${session.authSource}:${session.payload.userId}`),
          nativeCsrfToken: nativeCsrfTokenForSession(session.payload),
          username: session.payload.username,
          roles: session.payload.userId === "local-demo" ? ["VIEWER"] : session.payload.roles,
          ...(session.payload.userId === "local-demo" ? { a4Preview: a4PreviewEnabled() } : { folder: basename(resolve(options.workspace)) }),
          issuedTs: session.payload.issuedTs, expiresTs: session.payload.expiresTs,
          ...(own?.roles.includes("OWNER") && session.payload.roles.includes("OWNER") && addressTrusted && ipAllowedByCidrs(clientIp, LOOPBACK_CIDRS) && { osUser: osUserName() }),
          ...(ownerNotices.length > 0 && { ownerNotices })
        });
        return;
      }

      if ((pathname === "/feedback/ingest" || pathname === "/outcomes/ingest") && req.method === "POST") {
        const kind = pathname === "/feedback/ingest" ? "feedback" : "outcomes";
        const workspace = options.workspace, orgWorkspace = resolve(workspace), token = options.token;
        const operator = () => {
          const auth = authenticate(req, workspace, token);
          return auth && (auth.isAdmin || hasAnyRole([...auth.roles], ["OWNER", "OPERATOR"])) ? auth : null;
        };
        const session = operator();
        const provided = hmacHeaderValue(req);
        const refuse = () => json(res, 401, { error: `invalid ${kind} webhook authentication` });
        if (!session && (!provided || !/^(?:sha256=)?[0-9a-fA-F]{64}$/.test(provided))) return refuse();
        const limit = options.maxRequestBytes ?? 1_048_576;
        if (Number(req.headers["content-length"]) > limit) throw new Error("PAYLOAD_TOO_LARGE");
        // A webhook authenticates the body itself. Enforce the streaming limit even without Content-Length.
        const body = await readBody(req, limit);
        const sameWorkspace = () => options.workspace === workspace && resolve(workspace) === orgWorkspace;
        if (!sameWorkspace()) return refuse();
        let recheck: () => void;
        if (session) {
          const sameOperator = () => {
            const current = operator();
            return options.token === token && current && current.isAdmin === session.isAdmin
              && current.userId === session.userId && current.agentId === session.agentId;
          };
          if (!sameOperator()) return refuse();
          recheck = () => {
            if (!sameOperator()) throw new Error("original outcome session authority changed while preparing optional org recompute");
          };
        } else {
          const selected = resolveWebhookSecret(workspace, kind);
          if (!provided || !selected || !verifyHmacSignature(body, selected.secret, provided)) return refuse();
          recheck = () => {
            const carrier = hmacHeaderValue(req);
            if (!vaultStatus(workspace).unlocked || getVaultSecret(workspace, selected.ref.slice("vault:".length)) !== selected.secret
              || !carrier || !verifyHmacSignature(body, selected.secret, carrier)) {
              throw new Error("original outcome webhook authentication changed while preparing optional org recompute");
            }
          };
        }
        const payload: unknown = body ? JSON.parse(body) : {};
        const payloadAgentId = payload && typeof payload === "object" && "agentId" in payload && typeof payload.agentId === "string"
          ? resolveAgentId(workspace, payload.agentId) : null;
        const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => {
          if (shuttingDown || !sameWorkspace()) throw new Error("original outcome workspace changed or stopped");
          recheck();
        }, emitOrgEvent);
        const attestationKind = session ? "self_attested" : "external_report";
        const ingested = kind === "feedback"
          ? ingestFeedbackOutcome({ workspace, payload, attestationKind })
          : ingestOutcomeWebhook({ workspace, payload, attestationKind,
              sourceLabel: session ? "studio.manual.outcomes.ingest" : "studio.webhook.outcomes.ingest" });
        json(res, 200, { ...ingested, trustTier: "SELF_REPORTED", auth: session ? "session" : "webhook" });
        await outcomeOrgWork.track(orgSecondary.run("OUTCOMES_UPDATED", payloadAgentId ? orgNodeIdsForAgent(payloadAgentId) : undefined));
        return;
      }

      if (pathname === "/value/ingest/webhook" && req.method === "POST") {
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as unknown) : {};
        const sessionAuth = authenticate(req, options.workspace, options.token);
        const canIngestAsOperator =
          sessionAuth && (sessionAuth.isAdmin || hasAnyRole([...sessionAuth.roles], ["OWNER", "OPERATOR"]));
        const webhookToken = req.headers["x-amc-webhook-token"], providedToken = Array.isArray(webhookToken) ? webhookToken[0] : webhookToken;
        const tokenValid = verifyValueWebhookToken(options.workspace, typeof providedToken === "string" ? providedToken : null);
        if (!canIngestAsOperator && !tokenValid) {
          json(res, 401, { error: "value ingest requires OWNER/OPERATOR session or vault-backed webhook token" });
          return;
        }
        const problem = valueWebhookProblem(parsed); if (problem !== null) { json(res, 400, { error: problem, code: "BAD_INPUT" }); return; }
        // Choose the original session or token basis once; a revoked session never falls back to the token after Sign.
        const expected = sessionAuth ? { isAdmin: sessionAuth.isAdmin, userId: sessionAuth.userId, agentId: sessionAuth.agentId } : null;
        const originalToken = typeof providedToken === "string" ? providedToken : "";
        const beforePublish = () => {
          if (canIngestAsOperator) {
            const current = authenticate(req, options.workspace, options.token);
            if (!current || !expected || current.isAdmin !== expected.isAdmin || current.userId !== expected.userId || current.agentId !== expected.agentId) {
              if (!res.headersSent) json(res, 401, { error: "value ingest session changed while signing" }); throw new Error("value ingest session changed while signing");
            }
            if (!requireRoles({ auth: current, res, workspace: options.workspace, roles: ["OWNER", "OPERATOR"] })) throw new Error("value ingest role changed while signing");
          } else {
            try { assertValueWebhookTokenCurrent(options.workspace, originalToken); }
            catch (error) { if (!res.headersSent) json(res, 401, { error: "value webhook authority changed while signing" }); throw error; }
          }
        };
        // Sender authentication never upgrades the SELF_REPORTED event trust tier.
        const out = await ingestValueWebhookForApi({ workspace: options.workspace, payload: parsed }, { beforePublish })
          .catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      const auth = authenticate(req, options.workspace, options.token);
      if (!auth) {
        json(res, 401, { error: "missing or invalid token" });
        return;
      }
      if (isNativeApprovalMutationPath(pathname, method) && !admitStudioApproval({ req, res, actor: auth,
        allowedOrigins: nativeAllowedBrowserOrigins(options.host, (server.address() as { port?: number } | null)?.port ?? options.port,
          [...(options.corsAllowedOrigins ?? []), ...(options.nativeAllowedOrigins ?? [])]), readOnly: requiresReadOnlyMode(options.workspace) })) return;

      // Bind the authenticated request context once; each route retains its role list. P1-78: approvals record who raised them.
      const initiator = auth.userId ?? (auth.agentId ? `agent:${auth.agentId}` : "unknown");
      const requireRouteRoles = (roles: UserRole[]): boolean =>
        requireRoles({ auth, res, workspace: options.workspace, roles });
      const answerEmpty = (state: EmptyState | null): boolean => {
        if (!state) return false;
        const { status, body } = optionalRead(url, state);
        json(res, status, body);
        return true;
      };
      const signingAuthority = (roles: UserRole[]) => currentSigningAuthority(req, res, options.workspace, () => options.token, auth, roles);
      const assurancePublication = (roles: UserRole[], readOnly = false, vault = false) => { const actor = signingAuthority(roles); return { beforePublish() { actor(); if (readOnly && requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } if (vault && !requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }; };
      const auditPublication = (roles: UserRole[], vault = true) => { const actor = signingAuthority(roles); return { studioExport: true, beforePublish() { actor(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } if (vault && !requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }; }; let policyMapReadiness: ReturnType<typeof captureAuditPolicyMapReadiness> | null = null;
      const refreshConsole = async () => {
        const recheck = signingAuthority(["OWNER"]);
        try { await writeConsoleSnapshot(options.workspace, recheck); return {}; }
        catch {
          if (res.headersSent) return null;
          try { recheck(); } catch (error) { if (res.headersSent) return null; throw error; }
          return { warning: { code: CONSOLE_SNAPSHOT_UNAVAILABLE } };
        }
      };
      const usersMutationGuard = (requiredAny?: UserRole[]) => createUsersMutationGuard({ workspace: options.workspace, expected: auth, ...(requiredAny && { requiredAny }),
        authenticate: () => authenticate(req, options.workspace, options.token), access: accessContext, readOnly: () => requiresReadOnlyMode(options.workspace) });
      const assertUsersMutationAuthorized = usersMutationGuard();
      const humanAuditAuthority = (requested: UserRole[], needsVault = false) => {
        const roles = [...requested], expected = { isAdmin: auth.isAdmin, userId: auth.userId, agentId: auth.agentId };
        return () => {
          const current = authenticate(req, options.workspace, options.token);
          if (!current || current.isAdmin !== expected.isAdmin || current.userId !== expected.userId || current.agentId !== expected.agentId) throw new Error("human audit actor changed");
          const check = enforceRoleOrAdmin({ access: accessContext(current), requiredAny: roles,
            usersConfigValid: verifyUsersConfigSignature(options.workspace).valid || current.sessionAuthSource === "WORKSPACE_ROUTER" });
          if (!check.ok || requiresReadOnlyMode(options.workspace) || (needsVault && !vaultStatus(options.workspace).unlocked)) throw new Error("human audit actor is no longer authorized");
        };
      };
      const requireUnlockedVaultForSigning = (): boolean => {
        if (vaultStatus(options.workspace).unlocked) return true;
        json(res, 423, { error: "vault locked; unlock required for signing" });
        return false;
      };

      const denyMechanicLeaseAccess = (): boolean => {
        if (!auth.isAdmin && auth.agentId) {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "LEASE_MECHANIC_ACCESS_DENIED",
            severity: "MEDIUM",
            agentId: auth.agentId,
            payload: {
              path: pathname,
              method
            }
          });
          json(res, 403, { error: "lease-auth cannot access mechanic APIs" });
          return true;
        }
        return false;
      };

      const denyAuditLeaseAccess = (): boolean => {
        if (!auth.isAdmin && auth.agentId) {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "LEASE_AUDIT_ACCESS_DENIED",
            severity: "HIGH",
            agentId: auth.agentId,
            payload: {
              path: pathname,
              method
            }
          });
          json(res, 403, { error: "lease-auth cannot access audit APIs" });
          return true;
        }
        return false;
      };

      const denyPassportLeaseAccess = (): boolean => {
        if (!auth.isAdmin && auth.agentId) {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "LEASE_PASSPORT_ACCESS_DENIED",
            severity: "HIGH",
            agentId: auth.agentId,
            payload: {
              path: pathname,
              method
            }
          });
          json(res, 403, { error: "lease-auth cannot access passport APIs" });
          return true;
        }
        return false;
      };

      /** A value read's scope query, once the lease and role checks and the empty-input answer have let it through. */
      const valueReadQuery = (): ReturnType<typeof valueScopeQuery> | null => {
        if (denyValueLeaseAccess() || !requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) return null;
        const query = valueScopeQuery(url);
        return answerEmpty(missingValueInput(options.workspace, query.scopeType, query.requestedId, true)) ? null : query;
      };
      const denyValueLeaseAccess = (): boolean => {
        if (!auth.isAdmin && auth.agentId) {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "LEASE_VALUE_ACCESS_DENIED",
            severity: "HIGH",
            agentId: auth.agentId,
            payload: {
              path: pathname,
              method
            }
          });
          json(res, 403, { error: "lease-auth cannot access value APIs" });
          return true;
        }
        return false;
      };

      if (pathname === "/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const vault = vaultStatus(options.workspace);
        const usersSig = verifyUsersConfigSignature(options.workspace);
        const approvalSig = verifyApprovalPolicySignature(options.workspace);
        const plugins = verifyPluginWorkspace({ workspace: options.workspace });
        const pluginRegistries = verifyPluginRegistriesConfig(options.workspace);
        const trustSig = verifyTrustConfigSignature(options.workspace);
        const assuranceSig = verifyAssurancePolicySignature(options.workspace);
        const auditPolicySig = verifyAuditPolicySignature(options.workspace);
        const auditMapSig = verifyAuditMapActiveSignature(options.workspace);
        const passportSig = verifyPassportPolicySignature(options.workspace);
        const passportGate = (() => {
          try {
            return passportReadinessGate(options.workspace);
          } catch (error) {
            return {
              ok: false,
              reasons: [`PASSPORT_READY_CHECK_FAILED:${String(error)}`],
              warnings: []
            };
          }
        })();
        const standardStatus = standardSchemasForApi(options.workspace);
        try {
          loadValuePolicy(options.workspace);
        } catch {
          // value status remains signature-invalid if policy cannot be loaded
        }
        const valueSig = verifyValuePolicySignature(options.workspace);
        const assuranceGate = (() => {
          try {
            return assuranceReadinessGate(options.workspace);
          } catch (error) {
            return {
              ok: false,
              reasons: [`ASSURANCE_READY_CHECK_FAILED:${String(error)}`],
              warnings: [],
              latestRunId: null,
              latestStatus: null,
              waiver: null
            };
          }
        })();
        const auditGate = (() => {
          try {
            return auditReadinessGate(options.workspace);
          } catch (error) {
            return {
              ok: false,
              reasons: [`AUDIT_READY_CHECK_FAILED:${String(error)}`],
              warnings: []
            };
          }
        })();
        const valueGate = (() => {
          try {
            return valueReadinessGate(options.workspace);
          } catch (error) {
            return {
              ok: false,
              reasons: [`VALUE_READY_CHECK_FAILED:${String(error)}`],
              warnings: []
            };
          }
        })();
        const assuranceCert = assuranceCertLatestForApi(options.workspace);
        const canonSig = verifyCanonSignature(options.workspace);
        const bankSig = verifyDiagnosticBankSignature(options.workspace);
        const cgxSig = verifyCgxPolicySignature(options.workspace);
        const mechanic = verifyMechanicWorkspace(options.workspace);
        const trust = await checkNotaryTrust(options.workspace).catch((error) => ({
          mode: "LOCAL_VAULT" as const,
          ok: false,
          reasons: [`TRUST_CHECK_FAILED:${String(error)}`],
          signatureValid: trustSig.valid,
          notaryReachable: false,
          pinnedFingerprint: null,
          currentFingerprint: null,
          attestationLevel: null,
          attestationBasis: null,
          requiredAttestationLevel: null,
          lastAttestationTs: null
        }));
        json(res, 200, {
          studio: readStudioState(options.workspace),
          vaultLocked: !vault.unlocked,
          usersSignatureValid: usersSig.valid,
          usersSignatureReason: usersSig.reason,
          approvalPolicySignatureValid: approvalSig.valid,
          plugins: {
            ok: plugins.ok,
            errors: plugins.errors,
            registriesSignatureValid: pluginRegistries.valid,
            registriesSignatureReason: pluginRegistries.reason
          },
          assurance: {
            policySignatureValid: assuranceSig.valid,
            policySignatureReason: assuranceSig.reason ?? null,
            readyGateOk: assuranceGate.ok,
            readyGateReasons: assuranceGate.reasons,
            readyGateWarnings: assuranceGate.warnings,
            latestRunId: assuranceGate.latestRunId,
            latestStatus: assuranceGate.latestStatus,
            waiver: assuranceGate.waiver,
            latestCertificate: assuranceCert.latest
              ? {
                  file: assuranceCert.latest.file,
                  sha256: assuranceCert.latest.sha256,
                  status: assuranceCert.latest.cert.status,
                  riskAssuranceScore: assuranceCert.latest.cert.riskAssuranceScore,
                  verifyOk: assuranceCert.latest.verify.ok
                }
              : null
          },
          audit: {
            policySignatureValid: auditPolicySig.valid,
            policySignatureReason: auditPolicySig.reason ?? null,
            mapSignatureValid: auditMapSig.valid,
            mapSignatureReason: auditMapSig.reason ?? null,
            readyGateOk: auditGate.ok,
            readyGateReasons: auditGate.reasons,
            readyGateWarnings: auditGate.warnings
          },
          value: {
            policySignatureValid: valueSig.valid,
            policySignatureReason: valueSig.reason ?? null,
            readyGateOk: valueGate.ok,
            readyGateReasons: valueGate.reasons,
            readyGateWarnings: valueGate.warnings
          },
          passport: {
            policySignatureValid: passportSig.valid,
            policySignatureReason: passportSig.reason ?? null,
            readyGateOk: passportGate.ok,
            readyGateReasons: passportGate.reasons,
            readyGateWarnings: passportGate.warnings
          },
          standard: {
            verifyOk: standardStatus.verify.ok,
            errors: standardStatus.verify.errors,
            schemaCount: standardStatus.schemas.length,
            generatedTs: standardStatus.meta?.generatedTs ?? null
          },
          canon: {
            signatureValid: canonSig.valid,
            signatureReason: canonSig.reason
          },
          diagnosticBank: {
            signatureValid: bankSig.valid,
            signatureReason: bankSig.reason
          },
          cgx: {
            policySignatureValid: cgxSig.valid,
            policySignatureReason: cgxSig.reason
          },
          mechanic: {
            ok: mechanic.ok,
            errors: mechanic.errors,
            targetsSignatureValid: mechanic.targets.valid,
            profilesSignatureValid: mechanic.profiles.valid,
            tuningSignatureValid: mechanic.tuning.valid
          },
          lanMode: {
            enabled: lanMode.enabled,
            requirePairing: lanMode.requirePairing,
            signatureValid: lanSig.valid
          },
          readOnlyMode: requiresReadOnlyMode(options.workspace),
          trust: {
            configSignatureValid: trustSig.valid,
            configSignatureReason: trustSig.reason,
            mode: trust.mode,
            ok: trust.ok,
            reasons: trust.reasons,
            notaryReachable: trust.notaryReachable,
            pinnedFingerprint: trust.pinnedFingerprint,
            currentFingerprint: trust.currentFingerprint,
            attestationLevel: trust.attestationLevel,
            attestationBasis: trust.attestationBasis,
            requiredAttestationLevel: trust.requiredAttestationLevel,
            lastAttestationTs: trust.lastAttestationTs
          }
        });
        return;
      }

      if (pathname === "/trust/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const sig = verifyTrustConfigSignature(options.workspace);
        const trust = await checkNotaryTrust(options.workspace).catch((error) => ({
          mode: "LOCAL_VAULT" as const,
          ok: false,
          reasons: [`TRUST_CHECK_FAILED:${String(error)}`],
          signatureValid: sig.valid,
          notaryReachable: false,
          pinnedFingerprint: null,
          currentFingerprint: null,
          attestationLevel: null,
          attestationBasis: null,
          requiredAttestationLevel: null,
          lastAttestationTs: null
        }));
        const tail = trust.mode === "NOTARY"
          ? await fetchNotaryLogTail({
              workspace: options.workspace,
              limit: 20
            })
          : {
              ok: true,
              status: 200,
              entries: [],
              error: null
            };
        json(res, 200, {
          signature: sig,
          trust,
          notaryLogTail: tail
        });
        return;
      }

      if (pathname === "/ops/retention/status" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const status = retentionStatusCli(options.workspace);
        const stats = maintenanceStatsCli(options.workspace);
        setRetentionSegmentsMetric(status.segmentCount);
        setBlobMetrics(stats.blobs.count, stats.blobs.bytes);
        setDbSizeMetric(stats.dbSizeBytes);
        json(res, 200, status);
        return;
      }

      if (pathname === "/ops/retention/run" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { dryRun?: boolean }) : {};
        const currentActor = signingAuthority(["OWNER", "OPERATOR"]), beforePublish = () => {
          currentActor(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("retention caller is read-only"); }
        };
        let result: Awaited<ReturnType<typeof retentionRunStudioAsync>>;
        try { result = await retentionRunStudioAsync(options.workspace, parsed.dryRun === true, beforePublish); beforePublish(); }
        catch (error) { if (res.headersSent) return; throw error; }
        const stats = maintenanceStatsCli(options.workspace);
        setRetentionSegmentsMetric(retentionStatusCli(options.workspace).segmentCount);
        setBlobMetrics(stats.blobs.count, stats.blobs.bytes);
        setDbSizeMetric(stats.dbSizeBytes);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "OPS_RETENTION_RUN",
          severity: "MEDIUM",
          payload: {
            dryRun: parsed.dryRun === true,
            segmentId: result.segmentId,
            archivedEventCount: result.archivedEventCount,
            prunedEventCount: result.prunedEventCount,
            prunedBlobCount: result.prunedBlobCount,
            username: auth.username ?? null
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"]));
        json(res, 200, {
          ...result,
          studioAuditEventId: audit.eventId,
          studioAuditReceiptId: audit.receiptId
        });
        return;
      }

      if (pathname === "/ops/maintenance/stats" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const stats = maintenanceStatsCli(options.workspace);
        setRetentionSegmentsMetric(stats.archive.segmentCount);
        setBlobMetrics(stats.blobs.count, stats.blobs.bytes);
        setDbSizeMetric(stats.dbSizeBytes);
        json(res, 200, stats);
        return;
      }

      if (pathname === "/ops/maintenance/vacuum" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const result = maintenanceVacuumCli(options.workspace);
        const stats = maintenanceStatsCli(options.workspace);
        setRetentionSegmentsMetric(stats.archive.segmentCount);
        setBlobMetrics(stats.blobs.count, stats.blobs.bytes);
        setDbSizeMetric(stats.dbSizeBytes);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "OPS_MAINTENANCE_VACUUM",
          severity: "LOW",
          payload: {
            lastVacuumTs: result.lastVacuumTs,
            username: auth.username ?? null
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"]));
        json(res, 200, {
          ...result,
          studioAuditEventId: audit.eventId,
          studioAuditReceiptId: audit.receiptId
        });
        return;
      }

      if (pathname === "/ops/maintenance/prune" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const result = maintenancePruneCacheCli(options.workspace);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "OPS_MAINTENANCE_PRUNE",
          severity: "LOW",
          payload: {
            removedConsoleSnapshots: result.removedConsoleSnapshots.length,
            removedTransformSnapshots: result.removedTransformSnapshots.length,
            removedGenericCacheFiles: result.removedGenericCacheFiles.length,
            username: auth.username ?? null
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"]));
        json(res, 200, {
          ...result,
          studioAuditEventId: audit.eventId,
          studioAuditReceiptId: audit.receiptId
        });
        return;
      }

      if (pathname === "/ops/backup/status" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        json(res, 200, backupStatusSummary(options.workspace));
        return;
      }

      if (pathname === "/org" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const config = loadOrgConfig(options.workspace);
        json(res, 200, {
          config,
          signature: verifyOrgConfigSignature(options.workspace),
          tree: nodeHierarchy(config)
        });
        return;
      }

      if (pathname === "/org/roles" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const roles = orgRunRoleDefinitions();
        json(res, 200, { roles, total: roles.length });
        return;
      }

      if (pathname === "/org/runs" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const runs = listOrgRuns({ workspace: options.workspace, limit: 25, redacted: true });
        json(res, 200, {
          runs,
          summaries: runs.map((run) => orgRunSummaryForUi(run)),
          total: runs.length
        });
        return;
      }

      if (pathname === "/org/runs" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as {
          roles?: string[] | string;
          goal?: string;
          orgRunId?: string;
          heartbeatPolicy?: {
            intervalMinutes?: number;
            maxStaleMinutes?: number;
            plateauAfterHeartbeats?: number;
          };
        }) : {};
        const result = runOrg({
          workspace: options.workspace,
          roles: parseOrgRoleList(parsed.roles),
          goal: parsed.goal,
          orgRunId: parsed.orgRunId,
          heartbeatPolicy: parsed.heartbeatPolicy,
          source: "studio",
          command: "Studio org run"
        });
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_RUN_CREATED",
          severity: result.artifact.status === "completed" ? "LOW" : "MEDIUM",
          payload: {
            orgRunId: result.artifact.orgRunId,
            roleCount: result.artifact.summary.roleCount,
            status: result.artifact.status
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"]));
        emitOrgEvent("ORG_RUN_CREATED");
        json(res, 201, {
          ...result,
          summary: orgRunSummaryForUi(result.artifact),
          auditEventId: audit.eventId
        });
        return;
      }

      const orgRunGetMatch = pathname.match(/^\/org\/runs\/([^/]+)$/);
      if (orgRunGetMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const run = loadOrgRun({
          workspace: options.workspace,
          selector: decodeURIComponent(orgRunGetMatch[1]!),
          redacted: true
        });
        json(res, 200, { run, summary: orgRunSummaryForUi(run) });
        return;
      }

      if (pathname === "/org/scorecards/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const latest = loadLatestOrgScorecard(options.workspace);
        if (!latest) {
          answerEmpty({ status: 404, body: { error: "no scorecard computed yet", code: "NO_SCORECARD" } });
          return;
        }
        json(res, 200, latest);
        return;
      }

      if (pathname === "/org/scorecards/recompute" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { window?: string }) : {};
        const out = await recomputeOrgScorecardsApiAsync({
          workspace: options.workspace,
          window: parsed.window ?? "14d"
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) });
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_SCORECARD_UPDATED",
          severity: "LOW",
          payload: {
            window: parsed.window ?? "14d",
            latestPath: out.latestPath,
            latestSigPath: out.latestSigPath
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"], true));
        emitOrgEvent("ORG_SCORECARD_UPDATED");
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/org/nodes" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { id?: string; type?: string; name?: string; parentId?: string | null })
          : {};
        if (!parsed.id || !parsed.type || !parsed.name) {
          json(res, 400, { error: "id, type, and name are required" });
          return;
        }
        const type = String(parsed.type).toUpperCase();
        if (!["ENTERPRISE", "TEAM", "FUNCTION", "PROCESS", "ECOSYSTEM"].includes(type)) {
          json(res, 400, { error: "invalid node type" });
          return;
        }
        const orgUpdate = prepareOrgConfigUpdateLog(options.workspace, signingAuthority(["OWNER"]), humanAuditAuthority(["OWNER"], true));
        const saved = await addOrgNodeAsync({
          workspace: options.workspace,
          id: parsed.id,
          type: type as "ENTERPRISE" | "TEAM" | "FUNCTION" | "PROCESS" | "ECOSYSTEM",
          name: parsed.name,
          parentId: parsed.parentId ?? null
        }, { beforePublish: orgUpdate.assertCurrent });
        const orgLog = orgUpdate.published(saved.path, saved.config);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_NODE_ADDED",
          severity: "LOW",
          payload: {
            nodeId: parsed.id,
            nodeType: type
          }
        }, humanAuditAuthority(["OWNER"], true));
        await orgLog.append(`node_${parsed.id}`, audit.eventId);
        await recomputeOwnedOrgAndEmit([parsed.id], orgLog.beforeRecompute);
        json(res, 200, {
          path: saved.path,
          sigPath: saved.sigPath,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/org/assign" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; nodeId?: string; weight?: number }) : {};
        if (!parsed.agentId || !parsed.nodeId) {
          json(res, 400, { error: "agentId and nodeId are required" });
          return;
        }
        const orgUpdate = prepareOrgConfigUpdateLog(options.workspace, signingAuthority(["OWNER"]), humanAuditAuthority(["OWNER"], true));
        const saved = await assignAgentToNodeAsync({
          workspace: options.workspace,
          agentId: parsed.agentId,
          nodeId: parsed.nodeId,
          weight: parsed.weight ?? 1
        }, { beforePublish: orgUpdate.assertCurrent });
        const orgLog = orgUpdate.published(saved.path, saved.config);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_AGENT_ASSIGNED",
          severity: "LOW",
          payload: {
            agentId: parsed.agentId,
            nodeId: parsed.nodeId,
            weight: parsed.weight ?? 1
          }
        }, humanAuditAuthority(["OWNER"], true));
        await orgLog.append(`assign_${parsed.agentId}_${parsed.nodeId}`, audit.eventId);
        await recomputeOwnedOrgAndEmit([parsed.nodeId], orgLog.beforeRecompute);
        json(res, 200, {
          path: saved.path,
          sigPath: saved.sigPath,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/org/unassign" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; nodeId?: string }) : {};
        if (!parsed.agentId || !parsed.nodeId) {
          json(res, 400, { error: "agentId and nodeId are required" });
          return;
        }
        const orgUpdate = prepareOrgConfigUpdateLog(options.workspace, signingAuthority(["OWNER"]), humanAuditAuthority(["OWNER"], true));
        const saved = await unassignAgentFromNodeAsync({
          workspace: options.workspace,
          agentId: parsed.agentId,
          nodeId: parsed.nodeId
        }, { beforePublish: orgUpdate.assertCurrent });
        const orgLog = orgUpdate.published(saved.path, saved.config);
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_AGENT_UNASSIGNED",
          severity: "LOW",
          payload: {
            agentId: parsed.agentId,
            nodeId: parsed.nodeId
          }
        }, humanAuditAuthority(["OWNER"], true));
        await orgLog.append(`unassign_${parsed.agentId}_${parsed.nodeId}`, audit.eventId);
        await recomputeOwnedOrgAndEmit([parsed.nodeId], orgLog.beforeRecompute);
        json(res, 200, {
          path: saved.path,
          sigPath: saved.sigPath,
          auditEventId: audit.eventId
        });
        return;
      }

      const orgNodeMatch = pathname.match(/^\/org\/nodes\/([^/]+)$/);
      if (orgNodeMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const nodeId = decodeURIComponent(orgNodeMatch[1] ?? "");
        const config = loadOrgConfig(options.workspace);
        const scorecard = computeOrgScorecard({
          workspace: options.workspace,
          window: url.searchParams.get("window") ?? "14d",
          config
        });
        const node = scorecard.nodes.find((row) => row.nodeId === nodeId);
        if (!node) {
          json(res, 404, { error: "node not found" });
          return;
        }
        json(res, 200, {
          node,
          orgNode: config.nodes.find((item) => item.id === nodeId) ?? null
        });
        return;
      }

      const orgNodeScoreMatch = pathname.match(/^\/org\/nodes\/([^/]+)\/scorecard$/);
      if (orgNodeScoreMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const nodeId = decodeURIComponent(orgNodeScoreMatch[1] ?? "");
        const scorecard = computeOrgScorecard({
          workspace: options.workspace,
          window: url.searchParams.get("window") ?? "14d"
        });
        const node = scorecard.nodes.find((row) => row.nodeId === nodeId);
        if (!node) {
          json(res, 404, { error: "node not found" });
          return;
        }
        const compareTo = url.searchParams.get("compareTo");
        if (compareTo) {
          json(res, 200, {
            node,
            comparison: compareNodeScorecards(scorecard, nodeId, compareTo)
          });
          return;
        }
        json(res, 200, {
          node,
          scorecard
        });
        return;
      }

      if (pathname === "/org/commitments/generate" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { nodeId?: string; kind?: string; days?: number }) : {};
        if (!parsed.nodeId) {
          json(res, 400, { error: "nodeId is required" });
          return;
        }
        const kind = (parsed.kind ?? "commit").toLowerCase();
        const out = await generateOrgEocAsync({ workspace: options.workspace, nodeId: parsed.nodeId,
          type: kind === "learn" ? "learn" : kind === "own" ? "own" : "commit", window: "14d",
          days: parsed.days === 14 || parsed.days === 30 || parsed.days === 90 ? parsed.days : 30 },
        { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) });
        const audit = await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "ORG_COMMITMENT_GENERATED",
          severity: "LOW",
          payload: {
            nodeId: parsed.nodeId,
            kind,
            outPath: out.outPath
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"], true));
        emitOrgEvent("ORG_SCORECARD_UPDATED", [parsed.nodeId]);
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      const orgCommitmentGetMatch = pathname.match(/^\/org\/commitments\/([^/]+)\/([^/]+)$/);
      if (orgCommitmentGetMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const nodeId = decodeURIComponent(orgCommitmentGetMatch[1] ?? "");
        const commitId = decodeURIComponent(orgCommitmentGetMatch[2] ?? "");
        const path = orgCommitmentPath(options.workspace, nodeId, commitId);
        if (!pathExists(path)) {
          json(res, 404, { error: "commitment not found" });
          return;
        }
        json(res, 200, {
          nodeId,
          commitId,
          content: readUtf8(path)
        });
        return;
      }

      if (pathname === "/transform/map" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, getTransformMapForApi(options.workspace));
        return;
      }

      if (pathname === "/transform/map/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { map?: unknown }) : {};
        if (!parsed.map || typeof parsed.map !== "object") {
          json(res, 400, { error: "map payload is required" });
          return;
        }
        const applied = await applyTransformMapForApiAsync({
          workspace: options.workspace,
          map: parsed.map as ReturnType<typeof getTransformMapForApi>["map"]
        }, { beforePublish: () => {
          signingAuthority(["OWNER"])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_MAP_UPDATED",
          severity: "LOW",
          payload: {
            path: applied.path,
            sigPath: applied.sigPath
          }
        });
        emitOrgEvent("TRANSFORM_PLAN_UPDATED");
        json(res, 200, {
          ...applied,
          auditEventId: audit.eventId
        });
        return;
      }

      const agentTransformMatch = pathname.match(/^\/agents\/([^/]+)\/transform\/latest$/);
      if (agentTransformMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTransformMatch[1] ?? "default"));
        const out = getLatestAgentTransformPlanForApi({
          workspace: options.workspace,
          agentId
        });
        json(res, 200, out);
        return;
      }

      const agentTransformPlanMatch = pathname.match(/^\/agents\/([^/]+)\/transform\/plan$/);
      if (agentTransformPlanMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTransformPlanMatch[1] ?? "default"));
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { to?: "targets" | "excellence" | "custom"; window?: string; preview?: boolean; targetOverride?: Record<string, number> })
          : {};
        const out = await createAgentTransformPlanForApiAsync({
          workspace: options.workspace,
          agentId,
          to: parsed.to ?? "targets",
          window: parsed.window ?? "14d",
          preview: parsed.preview === true,
          targetOverride: parsed.targetOverride
        }, { beforePublish: () => {
          signingAuthority(["OWNER", "OPERATOR"])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_PLAN_CREATED",
          severity: "LOW",
          payload: {
            agentId,
            planId: out.plan.planId,
            preview: parsed.preview === true
          }
        });
        emitOrgEvent("TRANSFORM_PLAN_CREATED", orgNodeIdsForAgent(agentId));
        json(res, 200, {
          ...out,
          markdown: renderTransformReportMarkdown(out.plan),
          auditEventId: audit.eventId
        });
        return;
      }

      const agentTransformTrackMatch = pathname.match(/^\/agents\/([^/]+)\/transform\/track$/);
      if (agentTransformTrackMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTransformTrackMatch[1] ?? "default"));
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { window?: string }) : {};
        const out = await trackAgentTransformPlanForApiAsync({
          workspace: options.workspace,
          agentId,
          window: parsed.window
        }, { beforePublish: () => {
          signingAuthority(["OWNER", "OPERATOR"])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_PLAN_UPDATED",
          severity: "LOW",
          payload: {
            agentId,
            planId: out.after.planId,
            changed: out.changed
          }
        });
        emitOrgEvent("TRANSFORM_PLAN_UPDATED", orgNodeIdsForAgent(agentId));
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      const agentTransformAttestMatch = pathname.match(/^\/agents\/([^/]+)\/transform\/attest$/);
      if (agentTransformAttestMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "AUDITOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTransformAttestMatch[1] ?? "default"));
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { taskId?: string; statement?: string; files?: string[]; evidenceLinks?: string[] }) : {};
        if (!parsed.taskId || !parsed.statement) {
          json(res, 400, { error: "taskId and statement are required" });
          return;
        }
        const role = transformAttestRole(auth);
        const out = await attestAgentTransformTaskForApiAsync({
          workspace: options.workspace,
          agentId,
          taskId: parsed.taskId,
          statement: parsed.statement,
          files: Array.isArray(parsed.files) ? parsed.files : [],
          evidenceLinks: Array.isArray(parsed.evidenceLinks) ? parsed.evidenceLinks : [],
          createdByUser: auth.username ?? "owner",
          role
        }, { beforePublish: () => {
          signingAuthority([role])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_TASK_ATTESTED",
          severity: "LOW",
          payload: {
            agentId,
            attestationId: out.attestation.attestationId,
            taskId: parsed.taskId,
            role
          }
        });
        emitOrgEvent("TRANSFORM_TASK_ATTESTED", orgNodeIdsForAgent(agentId));
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      const nodeTransformLatestMatch = pathname.match(/^\/org\/nodes\/([^/]+)\/transform\/latest$/);
      if (nodeTransformLatestMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const nodeId = decodeURIComponent(nodeTransformLatestMatch[1] ?? "");
        const out = getLatestNodeTransformPlanForApi({
          workspace: options.workspace,
          nodeId
        });
        json(res, 200, out);
        return;
      }

      const nodeTransformPlanMatch = pathname.match(/^\/org\/nodes\/([^/]+)\/transform\/plan$/);
      if (nodeTransformPlanMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const nodeId = decodeURIComponent(nodeTransformPlanMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { to?: "targets" | "excellence" | "custom"; window?: string; preview?: boolean; targetOverride?: Record<string, number> })
          : {};
        const out = await createNodeTransformPlanForApiAsync({
          workspace: options.workspace,
          nodeId,
          to: parsed.to ?? "targets",
          window: parsed.window ?? "14d",
          preview: parsed.preview === true,
          targetOverride: parsed.targetOverride
        }, { beforePublish: () => {
          signingAuthority(["OWNER", "OPERATOR"])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_PLAN_CREATED",
          severity: "LOW",
          payload: {
            nodeId,
            planId: out.plan.planId,
            preview: parsed.preview === true
          }
        });
        emitOrgEvent("TRANSFORM_PLAN_CREATED", [nodeId]);
        json(res, 200, {
          ...out,
          markdown: renderTransformReportMarkdown(out.plan),
          auditEventId: audit.eventId
        });
        return;
      }

      const nodeTransformTrackMatch = pathname.match(/^\/org\/nodes\/([^/]+)\/transform\/track$/);
      if (nodeTransformTrackMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const nodeId = decodeURIComponent(nodeTransformTrackMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { window?: string }) : {};
        const out = await trackNodeTransformPlanForApiAsync({
          workspace: options.workspace,
          nodeId,
          window: parsed.window
        }, { beforePublish: () => {
          signingAuthority(["OWNER", "OPERATOR"])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_PLAN_UPDATED",
          severity: "LOW",
          payload: {
            nodeId,
            planId: out.after.planId,
            changed: out.changed
          }
        });
        emitOrgEvent("TRANSFORM_PLAN_UPDATED", [nodeId]);
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      const nodeTransformAttestMatch = pathname.match(/^\/org\/nodes\/([^/]+)\/transform\/attest$/);
      if (nodeTransformAttestMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "AUDITOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const nodeId = decodeURIComponent(nodeTransformAttestMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { taskId?: string; statement?: string; files?: string[]; evidenceLinks?: string[] }) : {};
        if (!parsed.taskId || !parsed.statement) {
          json(res, 400, { error: "taskId and statement are required" });
          return;
        }
        const role = transformAttestRole(auth);
        const out = await attestNodeTransformTaskForApiAsync({
          workspace: options.workspace,
          nodeId,
          taskId: parsed.taskId,
          statement: parsed.statement,
          files: Array.isArray(parsed.files) ? parsed.files : [],
          evidenceLinks: Array.isArray(parsed.evidenceLinks) ? parsed.evidenceLinks : [],
          createdByUser: auth.username ?? "owner",
          role
        }, { beforePublish: () => {
          signingAuthority([role])();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing");
        } });
        if (res.headersSent) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "TRANSFORM_TASK_ATTESTED",
          severity: "LOW",
          payload: {
            nodeId,
            attestationId: out.attestation.attestationId,
            taskId: parsed.taskId,
            role
          }
        });
        emitOrgEvent("TRANSFORM_TASK_ATTESTED", [nodeId]);
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/canon" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, canonGetForApi(options.workspace));
        return;
      }

      if (pathname === "/canon/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, canonVerifyForApi(options.workspace));
        return;
      }

      if (pathname === "/canon/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { canon?: unknown }) : {};
        if (!parsed.canon || typeof parsed.canon !== "object") {
          json(res, 400, { error: "canon object is required" });
          return;
        }
        const actorCurrent = signingAuthority(["OWNER"]), beforePublish = () => { actorCurrent(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); };
        const applied = await canonApplyForPublicationAsync({
          workspace: options.workspace,
          canon: parsed.canon as ReturnType<typeof canonGetForApi>["canon"]
        }, { beforePublish }).catch(error => { if (res.headersSent) return null; throw error; }); if (applied === null) return;
        const out = applied.result;
        let audit: ReturnType<typeof writeStudioAuditEvent>;
        try { applied.assertCurrent(); audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "CANON_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath
          }
        }); } catch (cause) { throw new CanonAuditIncompleteError(Object.freeze([out.path, out.sigPath]), cause); }
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/cgx/policy" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await cgxPolicyForApi(options.workspace, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/cgx/policy/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object is required" });
          return;
        }
        const out = await cgxPolicyApplyForApi({
          workspace: options.workspace,
          policy: parsed.policy as Awaited<ReturnType<typeof cgxPolicyForApi>>["policy"]
        }, { beforePublish: () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } } }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "CGX_POLICY_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath
          }
        });
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/cgx/build" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { scope?: string; targetId?: string | null }) : {};
        const scopeRaw = String(parsed.scope ?? url.searchParams.get("scope") ?? "workspace").toLowerCase();
        if (scopeRaw !== "workspace" && scopeRaw !== "agent") {
          json(res, 400, { error: "scope must be workspace|agent" });
          return;
        }
        const targetId = typeof parsed.targetId === "string" ? parsed.targetId : url.searchParams.get("targetId");
        const built = await cgxBuildForApi({
          workspace: options.workspace,
          scope: scopeRaw as "workspace" | "agent",
          targetId
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (built === null) return;
        emitCgxSse({
          hub: orgSse,
          type: "CGX_GRAPH_UPDATED"
        });
        if (scopeRaw === "agent") {
          emitCgxSse({
            hub: orgSse,
            type: "CGX_PACK_UPDATED"
          });
        }
        json(res, 200, built);
        return;
      }

      if (pathname === "/cgx/graph/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const scopeRaw = String(url.searchParams.get("scope") ?? "workspace").toLowerCase();
        if (scopeRaw !== "workspace" && scopeRaw !== "agent") {
          json(res, 400, { error: "scope must be workspace|agent" });
          return;
        }
        const targetId = url.searchParams.get("targetId");
        json(
          res,
          200,
          cgxLatestGraphForApi({
            workspace: options.workspace,
            scope: scopeRaw as "workspace" | "agent",
            targetId
          })
        );
        return;
      }

      if (pathname === "/cgx/pack/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = url.searchParams.get("agentId");
        json(
          res,
          200,
          cgxLatestPackForApi({
            workspace: options.workspace,
            agentId
          })
        );
        return;
      }

      if (pathname === "/cgx/verify" && req.method === "GET") {
        if (!requireRouteRoles(["AUDITOR", "OWNER", "OPERATOR", "VIEWER"])) {
          return;
        }
        json(res, 200, cgxVerifyForApi(options.workspace));
        return;
      }

      if (pathname === "/prompt/policy" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        const out = await promptPolicyForApi(options.workspace, { beforePublish: signingAuthority(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/prompt/verify" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        json(res, 200, promptVerifyForApi(options.workspace));
        return;
      }

      if (pathname === "/prompt/policy/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown; reason?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object is required" });
          return;
        }
        const out = await promptPolicyApplyForApi({
          workspace: options.workspace,
          policy: promptPolicySchema.parse(parsed.policy),
          reason: typeof parsed.reason === "string" && parsed.reason.trim().length > 0 ? parsed.reason : "prompt policy update",
          actor: auth.username ?? "owner"
        }, { beforePublish: () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("prompt signing is read-only"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        emitPromptPackSse({
          hub: orgSse,
          type: "PROMPT_POLICY_UPDATED"
        });
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PROMPT_POLICY_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath,
            reason: out.reason
          }
        });
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/prompt/status" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        const agents = await promptStatusForApi(options.workspace, { beforePublish: signingAuthority(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (agents === null) return;
        json(res, 200, { agents });
        return;
      }

      if (pathname === "/prompt/pack/build" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: unknown }) : {};
        const out = await buildPromptPackForApi({
          workspace: options.workspace,
          agentId: typeof parsed.agentId === "string" ? parsed.agentId : undefined
        }, { beforePublish: () => { signingAuthority(["OWNER", "OPERATOR"])(); if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        emitPromptPackSse({
          hub: orgSse,
          type: "PROMPT_PACK_UPDATED"
        });
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PROMPT_PACK_CREATED",
          severity: "LOW",
          payload: {
            agentId: out.agentId,
            packId: out.pack.packId,
            sha256: out.sha256
          }
        });
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/prompt/pack/show" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const providerRaw = (url.searchParams.get("provider") ?? "generic").toLowerCase();
        if (!["openai", "anthropic", "gemini", "xai", "openrouter", "generic"].includes(providerRaw)) {
          json(res, 400, { error: "provider must be openai|anthropic|gemini|xai|openrouter|generic" });
          return;
        }
        const format = (url.searchParams.get("format") ?? "text").toLowerCase() === "json" ? "json" : "text";
        json(res, 200, {
          agentId,
          provider: providerRaw,
          format,
          value: promptShowForApi({
            workspace: options.workspace,
            agentId,
            provider: providerRaw as "openai" | "anthropic" | "gemini" | "xai" | "openrouter" | "generic",
            format
          })
        });
        return;
      }

      if (pathname === "/prompt/pack/diff" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        json(res, 200, promptDiffForApi({
          workspace: options.workspace,
          agentId
        }));
        return;
      }

      if (pathname === "/prompt/scheduler" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        json(res, 200, promptSchedulerStatusForApi(options.workspace));
        return;
      }

      if (pathname === "/prompt/scheduler/run-now" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agent?: unknown }) : {};
        const out = await promptSchedulerRunNowForApi({
          workspace: options.workspace,
          agent: typeof parsed.agent === "string" && parsed.agent.trim().length > 0 ? parsed.agent : "all"
        }, { beforePublish: () => { signingAuthority(["OWNER", "OPERATOR"])(); if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        emitPromptPackSse({
          hub: orgSse,
          type: "PROMPT_PACK_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/prompt/scheduler/enable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await promptSchedulerSetEnabledForApi({ workspace: options.workspace, enabled: true }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/prompt/scheduler/disable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await promptSchedulerSetEnabledForApi({ workspace: options.workspace, enabled: false }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/forecast/policy" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, getForecastPolicyForApi(options.workspace));
        return;
      }

      if (pathname === "/forecast/policy/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object is required" });
          return;
        }
        const authority = signingAuthority(["OWNER"]);
        const beforePublish = () => {
          authority();
          if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("forecast read-only gate changed while signing"); }
          if (!requireUnlockedVaultForSigning()) throw new Error("forecast vault entry gate changed while signing");
        };
        const out = await applyForecastPolicyForApiForAuthority({
          workspace: options.workspace,
          policy: parsed.policy as ReturnType<typeof getForecastPolicyForApi>["policy"]
        }, beforePublish)
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "FORECAST_POLICY_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath
          }
        });
        emitOrgEvent("FORECAST_UPDATED");
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/forecast/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const scopeRaw = (url.searchParams.get("scope") ?? "workspace").toLowerCase();
        if (scopeRaw !== "workspace" && scopeRaw !== "agent" && scopeRaw !== "node") {
          json(res, 400, { error: "scope must be workspace|agent|node" });
          return;
        }
        const targetId = url.searchParams.get("targetId");
        const forecast = getForecastLatestForApi({
          workspace: options.workspace,
          scope: scopeRaw as "workspace" | "agent" | "node",
          targetId
        });
        const format = (url.searchParams.get("format") ?? "json").toLowerCase();
        if (format === "md") {
          res.statusCode = 200;
          res.setHeader("content-type", "text/markdown; charset=utf-8");
          res.end(renderForecastMarkdown(forecast));
          return;
        }
        json(res, 200, forecast);
        return;
      }

      if (pathname === "/forecast/refresh" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { scope?: string; targetId?: string | null }) : {};
        const scopeRaw = String(parsed.scope ?? url.searchParams.get("scope") ?? "workspace").toLowerCase();
        if (scopeRaw !== "workspace" && scopeRaw !== "agent" && scopeRaw !== "node") {
          json(res, 400, { error: "scope must be workspace|agent|node" });
          return;
        }
        const targetId = typeof parsed.targetId === "string" ? parsed.targetId : url.searchParams.get("targetId");
        const authority = signingAuthority(["OWNER", "OPERATOR"]);
        const beforePublish = () => {
          authority();
          if (!requireUnlockedVaultForSigning()) throw new Error("forecast vault entry gate changed while signing");
        };
        const out = await refreshForecastForAuthority({
          workspace: options.workspace,
          scope: scopeRaw as "workspace" | "agent" | "node",
          targetId
        }, beforePublish)
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "FORECAST_CREATED",
          severity: out.forecast.status === "INSUFFICIENT_EVIDENCE" ? "MEDIUM" : "LOW",
          payload: {
            scopeType: out.forecast.scope.type,
            scopeId: out.forecast.scope.id,
            status: out.forecast.status,
            advisories: out.advisories.length
          }
        });
        emitForecastEvents({
          agentId: out.forecast.scope.type === "AGENT" ? out.forecast.scope.id : null,
          advisories: out.advisories.map((advisory) => ({
            severity: advisory.severity,
            category: advisory.category
          })),
          status: out.forecast.status
        });
        json(res, 200, {
          ...out,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/forecast/scheduler/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, forecastSchedulerStatusForApi(options.workspace));
        return;
      }

      if (pathname === "/forecast/scheduler/run-now" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const authority = signingAuthority(["OWNER", "OPERATOR"]);
        const beforePublish = () => {
          authority();
          if (!requireUnlockedVaultForSigning()) throw new Error("forecast vault entry gate changed while signing");
        };
        const out = await forecastSchedulerRunNowForApiForAuthority({
          workspace: options.workspace
        }, beforePublish)
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        emitOrgEvent("FORECAST_UPDATED");
        json(res, 200, out);
        return;
      }

      if (pathname === "/forecast/scheduler/enable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await forecastSchedulerSetEnabledForApiForAuthority({
          workspace: options.workspace,
          enabled: true
        }, signingAuthority(["OWNER", "OPERATOR"]))
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        json(res, 200, out);
        return;
      }

      if (pathname === "/forecast/scheduler/disable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await forecastSchedulerSetEnabledForApiForAuthority({
          workspace: options.workspace,
          enabled: false
        }, signingAuthority(["OWNER", "OPERATOR"]))
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/policy" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await assurancePolicyForApi(options.workspace, assurancePublication(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return; json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/policy/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object is required" });
          return;
        }
        const out = await assurancePolicyApplyForApi({
          workspace: options.workspace,
          policy: parsed.policy
        }, assurancePublication(["OWNER"], true, true)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "ASSURANCE_POLICY_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath
          }
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/run" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = assuranceRunBodySchema.safeParse(body ? JSON.parse(body) : {});
        if (!parsed.success) {
          json(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid assurance run request" });
          return;
        }
        const request = parsed.data;
        const authority = captureReportSigningAuthority(options.workspace, signingAuthority(["OWNER", "OPERATOR"]));
        const out = await assuranceRunForApi({
          workspace: options.workspace, scopeType: "AGENT", scopeId: request.scopeId ?? request.id,
          pack: request.pack, windowDays: request.windowDays, ai: request.ai, person: auth.isAdmin ? null : auth.userId
        }, { beforePublish() { authority(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); } }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "ASSURANCE_RUN_COMPLETED",
          severity: out.run.score.status === "INSUFFICIENT_EVIDENCE" ? "MEDIUM" : out.run.score.pass ? "LOW" : "HIGH",
          payload: {
            runId: out.run.runId,
            scope: out.run.scope,
            status: out.run.score.status,
            riskAssuranceScore: out.run.score.riskAssuranceScore,
            findingCounts: out.run.score.findingCounts
          }
        });
        emitAssuranceSse({
          hub: orgSse,
          type: "ASSURANCE_RUN_UPDATED"
        });
        emitOrgEvent("ASSURANCE_RUN_COMPLETED");
        emitMeasuredAssuranceBreach(orgSse, out.run.score);

        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/runs" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const chosen = assuranceAgent.optional().safeParse(url.searchParams.get("agentId") ?? undefined);
        if (!chosen.success) { json(res, 400, { error: "Choose a valid agent ID." }); return; }
        const agentId = resolveAgentId(options.workspace, chosen.data);
        json(res, 200, { agentId, runs: assuranceRunsForApi(options.workspace, agentId) });
        return;
      }

      const assuranceRunMatch = pathname.match(/^\/assurance\/runs\/([^/]+)$/);
      if (assuranceRunMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const runId = decodeURIComponent(assuranceRunMatch[1] ?? "");
        const chosen = assuranceAgent.optional().safeParse(url.searchParams.get("agentId") ?? undefined);
        if (!chosen.success) { json(res, 400, { error: "Choose a valid agent ID." }); return; }
        const detail = assuranceRunDetailForApi({ workspace: options.workspace, runId, agentId: chosen.data });
        if (!detail.run) {
          json(res, 404, { error: "run not found" });
          return;
        }
        json(res, 200, detail);
        return;
      }

      if (pathname === "/assurance/cert/issue" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { runId?: unknown; outFile?: unknown }) : {};
        if (typeof parsed.runId !== "string" || parsed.runId.length === 0) {
          json(res, 400, { error: "runId is required" });
          return;
        }
        const out = await assuranceCertIssueForApi({
          workspace: options.workspace,
          runId: parsed.runId,
          outFile: typeof parsed.outFile === "string" ? requestFile(options.workspace, parsed.outFile, "write") : undefined
        }, assurancePublication(["OWNER", "OPERATOR"], true, true)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "ASSURANCE_CERT_ISSUED",
          severity: out.cert.status === "INSUFFICIENT_EVIDENCE" ? "MEDIUM" : out.cert.status === "PASS" ? "LOW" : "HIGH",
          payload: {
            certId: out.cert.certId,
            runId: out.cert.runId,
            status: out.cert.status,
            sha256: out.sha256
          }
        });
        emitAssuranceSse({
          hub: orgSse,
          type: "ASSURANCE_CERT_UPDATED"
        });
        emitMeasuredAssuranceBreach(orgSse, out.cert);

        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/cert/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, assuranceCertLatestForApi(options.workspace));
        return;
      }

      if (pathname === "/assurance/waiver/request" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { reason?: unknown; hours?: unknown }) : {};
        if (typeof parsed.reason !== "string" || parsed.reason.trim().length === 0) {
          json(res, 400, { error: "reason is required" });
          return;
        }
        const out = assuranceWaiverRequestForApi({
          workspace: options.workspace, initiator,
          agentId: resolveAgentId(options.workspace),
          reason: parsed.reason.trim(),
          hours: Number.isFinite(Number(parsed.hours)) ? Number(parsed.hours) : 24
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "ASSURANCE_WAIVER_REQUESTED",
          severity: "HIGH",
          payload: {
            requestId: out.requestId,
            approvalRequestId: out.approvalRequestId,
            hours: out.hours
          }
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/waiver/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await assuranceWaiverStatusForApi(options.workspace, assurancePublication(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return; json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/waiver/revoke" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { waiverId?: unknown }) : {};
        const out = await assuranceWaiverRevokeForApi({
          workspace: options.workspace,
          waiverId: typeof parsed.waiverId === "string" ? parsed.waiverId : undefined
        }, assurancePublication(["OWNER"], true)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        if (out.revoked) {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "ASSURANCE_WAIVER_REVOKED",
            severity: "MEDIUM",
            payload: {
              waiverId: out.waiverId
            }
          });
        }
        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/scheduler/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, assuranceSchedulerStatusForApi(options.workspace));
        return;
      }

      if (pathname === "/assurance/scheduler/run-now" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const out = await assuranceSchedulerRunNowForApi({
          workspace: options.workspace
        }, assurancePublication(["OWNER", "OPERATOR"], true, true)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAssuranceSse({
          hub: orgSse,
          type: "ASSURANCE_RUN_UPDATED"
        });
        emitOrgEvent("ASSURANCE_RUN_COMPLETED");
        if (out.cert) {
          emitAssuranceSse({
            hub: orgSse,
            type: "ASSURANCE_CERT_UPDATED"
          });
        }
        if (out.scheduler.lastCertStatus !== "PASS") {
          emitAssuranceSse({
            hub: orgSse,
            type: "ASSURANCE_THRESHOLD_BREACH"
          });
        }
        json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/scheduler/enable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await assuranceSchedulerEnableForApi({
          workspace: options.workspace,
          enabled: true
        }, assurancePublication(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return; json(res, 200, out);
        return;
      }

      if (pathname === "/assurance/scheduler/disable" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await assuranceSchedulerEnableForApi({
          workspace: options.workspace,
          enabled: false
        }, assurancePublication(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return; json(res, 200, out);
        return;
      }

      if (pathname.startsWith("/audit/")) {
        const gate = auditReadinessGate(options.workspace);
        if (!gate.ok) {
          json(res, 503, {
            error: "AUDIT_ENDPOINTS_UNAVAILABLE",
            reasons: gate.reasons,
            warnings: gate.warnings
          });
          return;
        }
        if ((req.method === "GET" && (pathname === "/audit/policy" || pathname === "/audit/map/active")) || (req.method === "POST" && (pathname === "/audit/policy/apply" || pathname === "/audit/map/apply"))) policyMapReadiness = captureAuditPolicyMapReadiness(options.workspace, req.method === "POST" ? pathname === "/audit/policy/apply" ? "policy" : "active" : null);
      }

      if (pathname === "/audit/policy" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await auditPolicyForApiAsync(options.workspace, policyMapReadiness!.withOptions({ beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) })).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/audit/policy/apply" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy) {
          json(res, 400, { error: "policy is required" });
          return;
        }
        const out = await auditPolicyApplyForApiAsync({
          workspace: options.workspace,
          policy: parsed.policy
        }, policyMapReadiness!.withOptions(auditPublication(["OWNER"], false))).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_BINDER_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/audit/map/active" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await auditMapShowForApiAsync({
          workspace: options.workspace,
          id: "active"
        }, policyMapReadiness!.withOptions({ beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) })).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/audit/map/apply" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { map?: unknown }) : {};
        if (!parsed.map) {
          json(res, 400, { error: "map is required" });
          return;
        }
        const out = await auditMapApplyForApiAsync({
          workspace: options.workspace,
          map: parsed.map
        }, policyMapReadiness!.withOptions(auditPublication(["OWNER"], false))).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_BINDER_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/audit/map/verify" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, auditMapVerifyForApi(options.workspace));
        return;
      }

      if (pathname === "/audit/binder/create" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = parseAuditBody(binderSelection, body);
        const out = await auditBinderCreateForApi({
          workspace: options.workspace,
          ...parseScope(parsed)
        }, auditPublication(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_BINDER_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (["POST /audit/binder/export", "POST /audit/binder/preview"].includes(method + " " + pathname)) {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        res.setHeader("Cache-Control","private, no-store");
        const preview = pathname === "/audit/binder/preview";
        const reply = await reviewedPost(options.workspace, req, auth, preview, body, auditPublication(["OWNER"]))
          .catch(error => {
            if (res.headersSent || respondReportSigningError(error, (status, value) => json(res, status, value))) return null;
            throw error;
          });
        if (reply) {
          if (!preview && reply.status === 200) emitAuditSse({ hub: orgSse, type: "AUDIT_BINDER_UPDATED" });
          json(res, reply.status, reply.body);
        }
        return;
      }

      if (pathname === "/audit/binders" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        res.setHeader("Cache-Control","private, no-store");
        json(res, 200, visibleInventory(options.workspace,req,auth));
        return;
      }

      const caseDownloadMatch = pathname.match(/^\/audit\/binders\/([^/]+)\/file$/);
      if (caseDownloadMatch && req.method === "GET") {
        if (denyAuditLeaseAccess()) return;
        if (!requireRouteRoles(["AUDITOR","OWNER"])) return;
        sendCase(options.workspace,req,res,auth,caseDownloadMatch[1]!,signingAuthority(["AUDITOR","OWNER"]),json);
        return;
      }
      const caseReviewMatch = pathname.match(/^\/audit\/binder\/reviews\/([^/]+)$/);
      if (caseReviewMatch && req.method === "GET") {
        if (denyAuditLeaseAccess()) return;
        if (!requireRouteRoles(["APPROVER","AUDITOR","OWNER"])) return;
        sendReview(options.workspace,req,res,auth,caseReviewMatch[1]!,signingAuthority(["APPROVER","AUDITOR","OWNER"]),json);
        return;
      }

      const auditVerifyMatch = pathname.match(/^\/audit\/binders\/([^/]+)\/verify$/);
      if (auditVerifyMatch && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const binderId = decodeURIComponent(auditVerifyMatch[1] ?? "");
        const fileQuery = url.searchParams.get("file");
        let file = "";
        if (fileQuery) {
          // P0-20: a request names a file only inside the binder exports directory (AMC writes binders and industry-pack audits
          // nowhere else): the name that `GET /audit/binders` gives (`.amc/...`), or one from that directory. Anything else is refused unread.
          const exportsDir = auditBindersExportsDir(options.workspace), listed = resolve(options.workspace, fileQuery);
          try { file = containedPath(exportsDir, "the audit binder exports directory", isWithin(exportsDir, listed) ? listed : fileQuery); }
          catch { json(res, 400, { error: "file must be inside the audit binder exports directory" }); return; }
        } else {
          file = auditBindersForApi(options.workspace).exports.find((item) => item.binderId === binderId)?.file ?? "";
        }
        if (!file) {
          json(res, 404, { error: "binder export not found" });
          return;
        }
        // P0-09: the server operator's trust context decides, never the workspace's own keys. No public-key path is
        // taken from a request.
        const verify = auditBinderVerifyForApi({ file, workspace: options.workspace, trust: loadTrustContext() });
        res.setHeader("Cache-Control","private, no-store");
        json(res, verify.ok ? 200 : 422, visibleVerification(req,auth,verify));
        return;
      }

      if (pathname === "/audit/requests/create" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["AUDITOR"])) {
          return;
        }
        if (auth.isAdmin || !auth.username) throw new AdminTokenApprovalRefusedError("Sign in as an auditor to request evidence. A shared token cannot identify the requester.");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = parseAuditBody(requestSelection, body);
        const out = await auditRequestCreateForApi({
          workspace: options.workspace,
          ...parseScope(parsed),
          expectedMapSha256: parsed.expectedMapSha256,
          requestedItems: parsed.requestedItems ?? parsed.items!,
          requesterUserId: auth.username
        }, auditPublication(["AUDITOR"], false)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_EVIDENCE_REQUEST_UPDATED"
        });
        json(res, 201, out);
        return;
      }

      if (pathname === "/audit/requests" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR"])) {
          return;
        }
        json(res, 200, {
          requests: auditRequestListForApi(options.workspace, auth.username ?? undefined)
        });
        return;
      }

      const auditRequestApproveMatch = pathname.match(/^\/audit\/requests\/([^/]+)\/approve$/);
      if (auditRequestApproveMatch && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        const requestId = auditRequestId(auditRequestApproveMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = parseAuditBody(approvalSelection, body);
        const out = auditRequestApproveForApi({
          workspace: options.workspace,
          requestId,
          agentId: parsed.agentId,
          expectedEvidenceDigestSha256: parsed.expectedEvidenceDigestSha256,
          actorUserId: auth.username ?? "owner",
          actorUsername: auth.username ?? "owner",
          actorRoles: Array.from(auth.roles) as Array<"OWNER" | "AUDITOR" | "APPROVER" | "OPERATOR" | "VIEWER" | "AGENT">,
          reason: parsed.reason ?? "owner approved evidence request",
          actorAuthentication: auth.isAdmin ? "admin-token" : "authenticated" // requireRouteRoles resolved the session; the admin token is refused
        });
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_EVIDENCE_REQUEST_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      const auditRequestRejectMatch = pathname.match(/^\/audit\/requests\/([^/]+)\/reject$/);
      if (auditRequestRejectMatch && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        const requestId = auditRequestId(auditRequestRejectMatch[1] ?? "");
        const out = await auditRequestRejectForApi({
          workspace: options.workspace,
          requestId
        }, auditPublication(["OWNER"], false)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_EVIDENCE_REQUEST_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      const auditRequestFulfillMatch = pathname.match(/^\/audit\/requests\/([^/]+)\/fulfill$/);
      if (auditRequestFulfillMatch && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const requestId = auditRequestId(auditRequestFulfillMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = parseAuditBody(fulfillmentSelection, body);
        const out = await auditRequestFulfillForApi({
          workspace: options.workspace,
          requestId,
          outFile: optionalRequestFile(options.workspace, parsed.outFile, "write")
        }, auditPublication(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_EVIDENCE_REQUEST_UPDATED"
        });
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_BINDER_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/audit/scheduler/status" && req.method === "GET") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        json(res, 200, auditSchedulerStatusForApi(options.workspace));
        return;
      }

      if (pathname === "/audit/scheduler/run-now" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = parseAuditBody(binderSelection, body);
        const out = await auditSchedulerRunNowForApi({
          workspace: options.workspace,
          ...parseScope(parsed)
        }, auditPublication(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        emitAuditSse({
          hub: orgSse,
          type: "AUDIT_BINDER_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/audit/scheduler/enable" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await auditSchedulerEnableForApiAsync({ workspace: options.workspace, enabled: true }, auditPublication(["OWNER", "OPERATOR"], false)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        json(res, 200, out);
        return;
      }

      if (pathname === "/audit/scheduler/disable" && req.method === "POST") {
        if (denyAuditLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await auditSchedulerEnableForApiAsync({ workspace: options.workspace, enabled: false }, auditPublication(["OWNER", "OPERATOR"], false)).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; }); if (out === null) return;
        json(res, 200, out);
        return;
      }

      if (pathname.startsWith("/value/")) {
        const gate = valueReadinessGate(options.workspace);
        if (!gate.ok) {
          json(res, 503, {
            error: "VALUE_ENDPOINTS_UNAVAILABLE",
            reasons: gate.reasons,
            warnings: gate.warnings
          });
          return;
        }
      }

      if (pathname === "/value/policy" && req.method === "GET") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await valuePolicyForApi(options.workspace, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/value/policy/apply" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy) {
          json(res, 400, { error: "policy is required" });
          return;
        }
        const out = await valuePolicyApplyForApi({
          workspace: options.workspace,
          policy: parsed.policy
        }, { beforePublish: () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } } }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/contracts" && req.method === "GET") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const scopeRaw = (url.searchParams.get("scope") ?? "workspace").toLowerCase();
        const scope = scopeRaw === "agent" || scopeRaw === "node" ? scopeRaw : "workspace";
        const scopeId = url.searchParams.get("id") ?? "workspace";
        if (answerEmpty(missingValueInput(options.workspace, scope.toUpperCase(), scopeId, false))) return;
        json(
          res,
          200,
          valueContractForApi({
            workspace: options.workspace,
            scopeType: scope.toUpperCase() as "WORKSPACE" | "NODE" | "AGENT",
            scopeId: scope === "workspace" ? "workspace" : scopeId
          })
        );
        return;
      }

      if (pathname === "/value/contracts/apply" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { contract?: unknown; scopeType?: unknown; scopeId?: unknown; type?: unknown; deployment?: unknown })
          : {};
        if (!parsed.contract && typeof parsed.type === "string") {
          const out = await valueContractInitForApi({
            workspace: options.workspace,
            scopeType:
              typeof parsed.scopeType === "string"
                ? (parsed.scopeType.toUpperCase() as "WORKSPACE" | "NODE" | "AGENT")
                : "WORKSPACE",
            scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : "workspace",
            type: parsed.type as "code-agent" | "support-agent" | "ops-agent" | "research-agent" | "sales-agent" | "other",
            deployment: typeof parsed.deployment === "string" ? (parsed.deployment as "single" | "host" | "k8s" | "compose") : undefined
          }, { beforePublish: () => { signingAuthority(["OWNER", "OPERATOR"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } } }).catch(error => { if (error instanceof StartingFileKeptError) json(res, 409, { error: error.message }); if (res.headersSent) return null; throw error; }); if (out === null) return;
          emitValueSse({
            hub: orgSse,
            type: "VALUE_UPDATED"
          });
          json(res, 200, out);
          return;
        }
        if (!parsed.contract) {
          json(res, 400, { error: "contract or type is required" });
          return;
        }
        const out = await valueContractApplyForApi({
          workspace: options.workspace,
          contract: parsed.contract,
          scopeType: typeof parsed.scopeType === "string" ? parsed.scopeType : undefined,
          scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : undefined
        }, { beforePublish: () => { signingAuthority(["OWNER", "OPERATOR"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } } }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/import/csv" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { csv?: unknown; scopeType?: unknown; scopeId?: unknown; kpiId?: unknown; attest?: unknown }) : {};
        if (typeof parsed.csv !== "string" || typeof parsed.kpiId !== "string") {
          json(res, 400, { error: "csv and kpiId are required" });
          return;
        }
        if (parsed.attest !== undefined) {
          json(res, 400, { error: "attest was removed in 2.0.0: imported value events are SELF_REPORTED (see docs/EVIDENCE_TRUST.md)" });
          return;
        }
        const out = await importValueCsvForApi({
          workspace: options.workspace,
          scopeType:
            typeof parsed.scopeType === "string"
              ? (parsed.scopeType.toUpperCase() as "WORKSPACE" | "NODE" | "AGENT")
              : "WORKSPACE",
          scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : "workspace",
          kpiId: parsed.kpiId,
          csvText: parsed.csv
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/snapshot/latest" && req.method === "GET") {
        const query = valueReadQuery();
        if (query === null) return;
        // Reading only (C-01): the stored snapshot. A report (GET /value/report, the page's button) or amc value snapshot makes one.
        const out = valueSnapshotStoredForApi({ workspace: options.workspace, scopeType: query.scopeType, scopeId: query.scopeId });
        if (out === null) {
          const command = query.scopeType === "WORKSPACE" ? "amc value snapshot --scope workspace" : `amc value snapshot --scope ${query.scopeType.toLowerCase()} --id <its id>`;
          answerEmpty({ status: 404, body: { error: `No value report yet. Press "Make a value report" on the Value page, or run ${command} in the workspace folder.`, code: "NO_SNAPSHOT" } });
          return;
        }
        if (out.status === "INSUFFICIENT_EVIDENCE") {
          emitValueSse({
            hub: orgSse,
            type: "VALUE_EVIDENCE_INSUFFICIENT"
          });
        }
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/report" && req.method === "GET") {
        const query = valueReadQuery();
        if (query === null) return;
        const out = await valueReportForApi({
          workspace: options.workspace, scopeType: query.scopeType, scopeId: query.scopeId, windowDays: query.windowDays
        }, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        if (out.snapshot.status === "INSUFFICIENT_EVIDENCE") {
          emitValueSse({
            hub: orgSse,
            type: "VALUE_EVIDENCE_INSUFFICIENT"
          });
        }
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/scheduler/status" && req.method === "GET") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR", "AUDITOR", "VIEWER"])) {
          return;
        }
        json(res, 200, valueSchedulerStatusForApi(options.workspace));
        return;
      }

      if (pathname === "/value/scheduler/run-now" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { scopeType?: unknown; scopeId?: unknown; windowDays?: unknown }) : {};
        const out = await valueSchedulerRunNowForApi({
          workspace: options.workspace,
          scopeType: typeof parsed.scopeType === "string" ? parsed.scopeType : undefined,
          scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : undefined,
          windowDays: typeof parsed.windowDays === "number" ? parsed.windowDays : undefined
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        emitValueSse({
          hub: orgSse,
          type: "VALUE_UPDATED"
        });
        if (out.report.snapshot.status === "INSUFFICIENT_EVIDENCE") {
          emitValueSse({
            hub: orgSse,
            type: "VALUE_EVIDENCE_INSUFFICIENT"
          });
        }
        json(res, 200, out);
        return;
      }

      if (pathname === "/value/scheduler/enable" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await valueSchedulerSetEnabledForApi({ workspace: options.workspace, enabled: true }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/value/scheduler/disable" && req.method === "POST") {
        if (denyValueLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const out = await valueSchedulerSetEnabledForApi({ workspace: options.workspace, enabled: false }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname.startsWith("/passport/")) {
        const gate = passportReadinessGate(options.workspace);
        if (!gate.ok) {
          json(res, 503, {
            error: "PASSPORT_ENDPOINTS_UNAVAILABLE",
            reasons: gate.reasons,
            warnings: gate.warnings
          });
          return;
        }
      }

      if (pathname === "/passport/policy" && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, passportPolicyForApi(options.workspace));
        return;
      }

      if (pathname === "/passport/policy/apply" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object is required" });
          return;
        }
        const passportActor = auditPublication(["OWNER"]).beforePublish;
        const passportAttempt = await passportPolicyApplyAttemptForApiAsync({
          workspace: options.workspace,
          policy: parsed.policy
        }, { beforePublish: passportActor });
        const out = passportAttempt.result;
        try { passportAttempt.assertCurrent(); passportActor();
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PASSPORT_POLICY_APPLIED",
          severity: "LOW",
          payload: {
            path: out.path,
            sigPath: out.sigPath
          }
        });
        passportAttempt.assertCurrent(); passportActor();
        emitPassportSse({
          hub: orgSse,
          type: "PASSPORT_UPDATED"
        });
        passportAttempt.assertCurrent(); passportActor();
        json(res, 200, out);
        } catch (cause) {
          throw passportPublicationFailure(options.workspace, "studio-followup", passportAttempt.publishedPaths, passportAttempt.createdDirectories, null, cause, out.transparencyHash, null, true);
        }
        return;
      }

      if (pathname === "/passport/create" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { scopeType?: unknown; scopeId?: unknown; outFile?: unknown }) : {};
        const passportActor = auditPublication(["OWNER", "OPERATOR"]).beforePublish;
        const passportAttempt = await passportCreateAttemptForApiAsync({
          workspace: options.workspace,
          scopeType: typeof parsed.scopeType === "string" ? parsed.scopeType : undefined,
          scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : undefined,
          outFile: typeof parsed.outFile === "string" ? requestFile(options.workspace, parsed.outFile, "write") : undefined
        }, { beforePublish: passportActor });
        const out = passportAttempt.result;
        try { passportAttempt.assertCurrent(); passportActor();
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PASSPORT_CREATED",
          severity: out.passport.status.label === "VERIFIED" ? "LOW" : "MEDIUM",
          payload: {
            passportId: out.passport.passportId,
            status: out.passport.status.label,
            sha256: out.sha256
          }
        });
        passportAttempt.assertCurrent(); passportActor();
        emitPassportSse({
          hub: orgSse,
          type: "PASSPORT_UPDATED"
        });
        passportAttempt.assertCurrent(); passportActor();
        json(res, 200, out);
        } catch (cause) {
          throw passportPublicationFailure(options.workspace, "studio-followup", passportAttempt.publishedPaths, passportAttempt.createdDirectories, null, cause, out.transparencyCreatedHash, out.transparencyExportedHash, true);
        }
        return;
      }

      if (pathname === "/passport/cache/latest" && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, passportCacheLatestForApi({
          workspace: options.workspace,
          scopeType: url.searchParams.get("scope"),
          scopeId: url.searchParams.get("id")
        }));
        return;
      }

      if (pathname === "/passport/export" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              scopeType?: unknown;
              scopeId?: unknown;
              outFile?: unknown;
              externalShare?: unknown;
              approvalRequestId?: unknown;
            })
          : {};
        if (typeof parsed.approvalRequestId === "string" && parsed.approvalRequestId.trim().length > 0) {
          const out = passportExportExecuteForApi({
            workspace: options.workspace,
            approvalRequestId: parsed.approvalRequestId.trim()
          });
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "PASSPORT_EXPORTED",
            severity: "MEDIUM",
            payload: {
              passportId: out.passport.passportId,
              sha256: out.sha256
            }
          });
          emitPassportSse({
            hub: orgSse,
            type: "PASSPORT_UPDATED"
          });
          json(res, 200, out);
          return;
        }
        if (parsed.externalShare === true) {
          const requested = passportExportRequestForApi({
            workspace: options.workspace, initiator,
            agentId: resolveAgentId(options.workspace, auth.agentId ?? "default"),
            scopeType: typeof parsed.scopeType === "string" ? parsed.scopeType : undefined,
            scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : undefined,
            outFile: typeof parsed.outFile === "string" ? requestFile(options.workspace, parsed.outFile, "write") : undefined
          });
          json(res, 202, requested);
          return;
        }
        const exportSourceWorkspace = options.workspace, exportWorkspace = resolve(exportSourceWorkspace), exportToken = options.token;
        const exportActor = currentSigningAuthority(req, res, exportWorkspace, () => options.token, auth, ["OWNER"]);
        const exportFixed = () => {
          if (shuttingDown || options.workspace !== exportSourceWorkspace || resolve(exportSourceWorkspace) !== exportWorkspace || options.token !== exportToken)
            throw new Error("original passport export workspace, token or server state changed");
        };
        const beforePublish = () => { exportFixed(); exportActor(); exportFixed(); if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); exportFixed(); };
        const passportAttempt = await passportExportLatestAttemptForApiAsync({
          workspace: exportWorkspace,
          scopeType: typeof parsed.scopeType === "string" ? parsed.scopeType : undefined,
          scopeId: typeof parsed.scopeId === "string" ? parsed.scopeId : undefined,
          outFile: typeof parsed.outFile === "string" ? requestFile(options.workspace, parsed.outFile, "write") : undefined
        }, { beforePublish });
        const out = passportAttempt.result, current = () => { beforePublish(); passportAttempt.assertCurrent(); };
        try {
          current();
          writeStudioAuditEvent({
            workspace: exportWorkspace,
            auditType: "PASSPORT_EXPORTED",
            severity: "LOW",
            payload: {
              passportId: out.passport.passportId,
              sha256: out.sha256
            }
          });
          current(); emitPassportSse({
            hub: orgSse,
            type: "PASSPORT_UPDATED"
          });
          current(); json(res, 200, out);
        } catch (cause) {
          throw passportPublicationFailure(exportWorkspace, "studio-followup", passportAttempt.publishedPaths, passportAttempt.createdDirectories, null,
            cause, out.transparencyCreatedHash, out.transparencyExportedHash, true);
        }
        return;
      }

      if (pathname === "/passport/verify" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { file?: unknown; data?: unknown }) : {};
        const data = typeof parsed.data === "string" && parsed.data.length > 0 ? parsed.data : null;
        if (data === null && (typeof parsed.file !== "string" || parsed.file.trim().length === 0)) {
          json(res, 400, { error: "file or data is required" });
          return;
        }
        // P0-09: the server operator's trust context decides; a request cannot add pins or allow flags.
        const refused = requestTrustOverride(parsed);
        if (refused) {
          json(res, 400, { error: refused });
          return;
        }
        const out = data === null ? passportVerifyForApi({ workspace: options.workspace, file: requestFile(options.workspace, String(parsed.file), "check"), trust: loadTrustContext() })
          : passportVerifyBytesForApi({ workspace: options.workspace, data, trust: loadTrustContext() });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: out.ok ? "PASSPORT_VERIFIED" : "PASSPORT_VERIFICATION_FAILED",
          severity: out.ok ? "LOW" : "MEDIUM",
          payload: {
            ...(data === null ? { file: parsed.file } : { sha256: out.fileSha256 }), ok: out.ok,
            errors: out.errors.map((row) => row.code)
          }
        });
        json(res, out.ok ? 200 : 422, out);
        return;
      }

      if (pathname === "/passport/exports" && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          exports: passportExportsForApi(options.workspace)
        });
        return;
      }

      if (pathname === "/passport/badge" && req.method === "GET") {
        await handleStudioPassportBadge({ req, res, url, options, auth, authenticate, requireRoles, json });
        return;
      }

      if (pathname === "/standard/generate" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const beforePublish = signingAuthority(["OWNER"]), out = await standardGenerateForApi(options.workspace, { beforePublish }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return; beforePublish();
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "STANDARD_SCHEMAS_GENERATED",
          severity: "LOW",
          payload: {
            metaPath: out.metaPath,
            schemas: out.schemaNames
          }
        });
        emitPassportSse({
          hub: orgSse,
          type: "STANDARD_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/standard/verify" && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        const beforePublish = signingAuthority(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"]), out = await standardVerifyForApi(options.workspace, { beforePublish }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return; beforePublish(); json(res, 200, out);
        return;
      }

      if (pathname === "/standard/schemas" && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, standardSchemasForApi(options.workspace));
        return;
      }

      const standardSchemaMatch = pathname.match(/^\/standard\/schemas\/([^/]+)$/);
      if (standardSchemaMatch && req.method === "GET") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        const name = decodeURIComponent(standardSchemaMatch[1] ?? "");
        if (answerEmpty(missingStandardSchema(options.workspace, name))) return;
        json(res, 200, standardSchemaReadForApi(options.workspace, name));
        return;
      }

      if (pathname === "/standard/validate" && req.method === "POST") {
        if (denyPassportLeaseAccess()) {
          return;
        }
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        let parsed: { schemaId?: unknown; file?: unknown } = {};
        try {
          parsed = body ? (JSON.parse(body) as typeof parsed) ?? {} : {};
        } catch {
          json(res, 400, { error: "Request body must be JSON." });
          return;
        }
        const out = standardValidateWorkspaceFileForApi({ workspace: options.workspace, schemaId: parsed.schemaId, file: parsed.file });
        json(res, out.status, out.body);
        return;
      }

      if (pathname === "/advisories" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const scopeRaw = url.searchParams.get("scope");
        const scope =
          scopeRaw && (scopeRaw === "workspace" || scopeRaw === "agent" || scopeRaw === "node")
            ? (scopeRaw as "workspace" | "agent" | "node")
            : undefined;
        const targetId = url.searchParams.get("targetId");
        const advisories = listAdvisoriesForApi({
          workspace: options.workspace,
          scope,
          targetId
        });
        json(res, 200, {
          advisories
        });
        return;
      }

      const advisoryAckMatch = pathname.match(/^\/advisories\/([^/]+)\/ack$/);
      if (advisoryAckMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const advisoryId = decodeURIComponent(advisoryAckMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { note?: string }) : {};
        const note = typeof parsed.note === "string" && parsed.note.trim().length > 0 ? parsed.note.trim() : "acknowledged";
        const authority = signingAuthority(["OWNER", "OPERATOR"]);
        const beforePublish = () => {
          authority();
          if (!requireUnlockedVaultForSigning()) throw new Error("forecast vault entry gate changed while signing");
        };
        const advisory = await ackAdvisoryForAuthority({
          workspace: options.workspace,
          advisoryId,
          by: auth.username ?? "operator",
          note
        }, beforePublish)
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (advisory === null) return;
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "ADVISORY_ACKNOWLEDGED",
          severity: "LOW",
          payload: {
            advisoryId: advisory.advisoryId,
            by: auth.username ?? "operator"
          }
        });
        emitOrgEvent("ADVISORY_ACKNOWLEDGED", advisory.scope.type === "AGENT" ? orgNodeIdsForAgent(advisory.scope.id) : undefined);
        json(res, 200, {
          advisory,
          auditEventId: audit.eventId
        });
        return;
      }

      if (pathname === "/agents" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agents = listAgents(options.workspace).map((agent) => {
          try {
            const token = describeAgentToken(options.workspace, agent.id);
            if (!token) return { ...agent, agentTokenScopes: [], agentTokenExecuteActionClasses: [] };
            return {
              ...agent,
              agentTokenPath: token.tokenPath,
              agentTokenScopes: token.scopes,
              agentTokenExecuteActionClasses: token.executeActionClasses,
              agentTokenGrantedBy: token.grantedBy
            };
          } catch (error) {
            // Fail closed: no token is minted without a valid signed grant.
            return {
              ...agent,
              agentTokenScopes: [],
              agentTokenRefusal: error instanceof Error ? error.message : String(error),
              ...(error instanceof AgentTokenGrantError ? { agentTokenRefusedBy: error.refusedBy, agentTokenWiden: error.widen } : {})
            };
          }
        });

        json(res, 200, { agents });
        return;
      }

      let auditEventId: string | null = null;
      const onAudit = (id: string | null) => { auditEventId = id; };
      if (pathname === "/users/full-name" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) return;
        if (!auth.userId || auth.sessionAuthSource !== "LOCAL_USER") {
          json(res, 403, { error: "Sign in with your own account on this computer." }); return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = nameRequest.safeParse(body ? JSON.parse(body) : {});
        if (!parsed.success) throw new InvalidName();
        const user = await setOwnFullName(options.workspace, auth.userId, parsed.data.fullName, { actor: sessionActor(auth), onAudit,
          assertAuthorized: usersMutationGuard(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) });
        json(res, 200, { user: publicUsersMutationRecord(user), auditEventId });
        return;
      }

      const ownerMayWrite = (): boolean => {
        if (!requireRouteRoles(["OWNER"])) return false;
        if (requiresReadOnlyMode(options.workspace)) { json(res, 403, { error: "users signature invalid; write operations blocked" }); return false; }
        return true;
      };
      if (pathname === "/users" && req.method === "GET") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (verifyUsersConfigSignature(options.workspace).reason === "users config missing") {
          json(res, 404, { error: "No console users are set up in this workspace yet. Run amc user init to create the first owner." }); return; }
        const users = listHumanUsers(options.workspace).map((user) => ({
          userId: user.userId,
          username: user.username, fullName: user.fullName,
          roles: user.ownRoles ?? user.roles, lent: user.lent, endsTs: user.endsTs, ended: user.ended,
          status: user.status, secondStep: user.secondStep, passwordFrom: user.passwordFrom,
          createdTs: user.createdTs
        }));
        json(res, 200, { users });
        return;
      }

      if (pathname === "/users/add" && req.method === "POST") {
        if (!ownerMayWrite()) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const input = accountRequest.safeParse(body ? JSON.parse(body) : {});
        if (!input.success || !parseUserRoles(input.data.roles).length) {
          json(res, 400, { error: "username, password, roles are required" });
          return;
        }
        const parsed = input.data;
        const user = await addUserAsync({
          workspace: options.workspace,
          username: parsed.username,
          password: parsed.password, fullName: parsed.fullName, endsTs: parsed.endsTs,
          roles: parseUserRoles(parsed.roles)
        }, { assertAuthorized: assertUsersMutationAuthorized, actor: sessionActor(auth), onAudit });
        json(res, 200, { auditEventId,
          user: {
            userId: user.userId,
            username: user.username, fullName: user.fullName,
            roles: user.roles,
            createdTs: user.createdTs, status: user.status
          }
        });
        return;
      }

      if (pathname === "/users/revoke" && req.method === "POST") {
        if (!ownerMayWrite()) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { username?: string }) : {};
        if (!parsed.username) {
          json(res, 400, { error: "username is required" });
          return;
        }
        const user = await revokeUserAsync({
          workspace: options.workspace,
          username: parsed.username
        }, { assertAuthorized: assertUsersMutationAuthorized, actor: sessionActor(auth), onAudit });
        const { removePlanSignIn } = await import("../identity/chatgpt/session.js");
        await nativeTaskService?.endPlanChats?.("session:LOCAL_USER:" + user.userId);
        const notice = await removePlanSignIn(options.workspace, user.userId, nativeTaskService?.openKeyStore);
        json(res, 200, { user: publicUsersMutationRecord(user), auditEventId, ...(notice ? { notice } : {}) });
        return;
      }

      if (pathname === "/users/roles" && req.method === "POST") {
        if (!ownerMayWrite()) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { username?: string; roles?: string[] }) : {};
        if (!parsed.username || !Array.isArray(parsed.roles)) {
          json(res, 400, { error: "username and roles are required" });
          return;
        }
        const user = await setUserRolesAsync({
          workspace: options.workspace,
          username: parsed.username,
          roles: parseUserRoles(parsed.roles)
        }, { assertAuthorized: assertUsersMutationAuthorized, actor: sessionActor(auth), onAudit });
        json(res, 200, { user: publicUsersMutationRecord(user), ...(user.lentEnded && { lentEnded: true }), auditEventId });
        return;
      }

      if (pathname === "/users/password" && req.method === "POST") {
        if (!ownerMayWrite()) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = passwordFromOwnerSchema.safeParse(body ? JSON.parse(body) : {});
        if (!parsed.success) {
          json(res, 400, { error: "username, password and oneTimeCode are required" });
          return;
        }
        try {
          const user = await setPasswordAsOwner(options.workspace, auth, parsed.data, assertUsersMutationAuthorized, onAudit);
          json(res, 200, { user: publicUsersMutationRecord(user), auditEventId });
        } catch (error) {
          if (!(error instanceof PasswordRefusedError)) throw error;
          if (error.retryAfterSeconds > 0) res.setHeader("retry-after", String(error.retryAfterSeconds));
          json(res, error.status, { error: error.message });
        }
        return;
      }

      // Everybody reads what somebody else did to their account. Reading takes only the reader out of the entry.
      if (pathname === "/users/notices/read" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) return;
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = noticesReadSchema.safeParse(body ? JSON.parse(body) : {});
        if (!parsed.success) {
          json(res, 400, { error: "seen must be the list of the times of the notices" });
          return;
        }
        await readOwnerNoticesAsync({ workspace: options.workspace, userId: auth.userId ?? "", seen: parsed.data.seen },
          { assertAuthorized: usersMutationGuard(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) });
        json(res, 200, { ok: true });
        return;
      }

      if (pathname === "/openapi.yaml" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) return;
        const { studioApiDocument } = await import("./openapi.js");
        res.setHeader("content-type", "text/yaml; charset=utf-8");
        res.end(studioApiDocument());
        return;
      }

      if (pathname === "/leases" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) return;
        res.setHeader("Cache-Control", "no-store");
        try {
          json(res, 200, (await import("../leases/issuedLeases.js")).issuedLeases(options.workspace));
        } catch {
          json(res, 409, { code: "UNTRUSTED", error: "AMC cannot check these passes. Ask an owner to repair them." });
        }
        return;
      }

      if (pathname === "/leases/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        // One verified read: the count never comes from bytes other than those whose signature verified.
        const read = readVerifiedLeaseRevocations(options.workspace);
        json(res, 200, {
          ...(auth.roles.has("OWNER") ? { textDestinations: textDestinations(options.workspace) } : {}),
          revocationSignatureValid: read.ok,
          revocationSignatureReason: read.ok ? null : read.reason,
          revokedLeaseCount: read.ok ? read.store.revocations.length : null,
          updatedTs: read.ok ? read.store.updatedTs : null
        });
        return;
      }

      if (pathname === "/budgets" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        json(res, 200, { agentId, ...readLimits(options.workspace) });
        return;
      }

      if (pathname === "/budgets/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const actor = signingAuthority(["OWNER"]), beforePublish = () => { actor(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } };
        const writer = captureBudgetsPublication(options.workspace, beforePublish);
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const result = await saveLimits(options.workspace, writer, body ? JSON.parse(body) : {}, auth);
        json(res, result.status, result.body);
        return;
      }

      if (pathname === "/leases/issue" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const issued = issueStudioLease({ workspace: options.workspace, actor: initiator, assertCurrent: auditPublication(["OWNER"]).beforePublish }, body);
        json(res, issued.status, issued.body);
        return;
      }

      if (pathname === "/leases/revoke" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const revoked = revokeStudioLease({ workspace: options.workspace, actor: initiator, assertCurrent: auditPublication(["OWNER"]).beforePublish }, body);
        json(res, revoked.status, revoked.body);
        return;
      }

      const agentStatusMatch = pathname.match(/^\/agents\/([^/]+)\/status$/);
      if (agentStatusMatch && req.method === "GET") {
        const canViewWorkspaceAgent = hasAnyRole(
          [...auth.roles],
          ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"],
        );
        if (url.searchParams.get("view") === "assessment") {
          if (!auth.isAdmin && (auth.agentId || !canViewWorkspaceAgent)) {
            json(res, 403, { error: "workspace reader required" });
            return;
          }
          let requested: string | undefined;
          try {
            const id = decodeURIComponent(agentStatusMatch[1] ?? "");
            if (id.length <= 128 && normalizeAgentId(id) === id) requested = id;
          } catch { /* malformed percent encoding or empty agent ID */ }
          if (!requested) {
            json(res, 400, { error: "use the exact agent ID" });
            return;
          }
          json(res, 200, agentAssessmentStatus(options.workspace, requested));
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentStatusMatch[1] ?? ""));
        if (!auth.isAdmin && auth.agentId !== agentId && !canViewWorkspaceAgent) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        json(res, 200, agentLastStatus(options.workspace, agentId));
        return;
      }

      const agentTargetsMatch = pathname.match(/^\/agents\/([^/]+)\/targets$/);
      if (agentTargetsMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTargetsMatch[1] ?? ""));
        const run = agentLastStatus(options.workspace, agentId).latestRun;
        const report = run?.runId ? loadRunReport(options.workspace, run.runId, agentId) : null;
        const target = (() => {
          try {
            return loadTargetProfile(options.workspace, "default", agentId);
          } catch {
            return null;
          }
        })();
        json(res, 200, {
          agentId,
          targetId: target?.id ?? null,
          questions: questionBank.map((question) => {
            const current = report?.questionScores.find((row) => row.questionId === question.id)?.finalLevel ?? 0;
            const targetLevel = target?.mapping[question.id] ?? 0;
            return {
              questionId: question.id,
              title: question.title,
              current,
              target: targetLevel,
              effective: Math.min(current, targetLevel),
              levels: question.options.map((opt) => ({
                level: opt.level,
                label: opt.label,
                meaning: opt.meaning
              }))
            };
          })
        });
        return;
      }

      const agentTargetsWhatIfMatch = pathname.match(/^\/agents\/([^/]+)\/targets\/whatif$/);
      if (agentTargetsWhatIfMatch && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTargetsWhatIfMatch[1] ?? ""));
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { mapping?: Record<string, number> }) : {};
        const result = simulateTargetWhatIf({
          workspace: options.workspace,
          agentId,
          proposedTarget: parsed.mapping ?? {}
        });
        json(res, 200, {
          agentId,
          summary: {
            topChanges: result.topChanges,
            actionUnlocks: result.governor.matrix.filter((row) => row.executeAllowed).length,
            actionLocks: result.governor.matrix.filter((row) => !row.executeAllowed).length,
            autonomyAllowanceIndex: result.governor.autonomyAllowanceIndex,
            ciGatePass: result.ciGate.pass,
            warnings: result.warnings.slice(0, 10)
          },
          result
        });
        return;
      }

      const agentTargetsApplyMatch = pathname.match(/^\/agents\/([^/]+)\/targets\/apply$/);
      if (agentTargetsApplyMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(agentTargetsApplyMatch[1] ?? ""));
        const targetWorkspace = options.workspace, targetToken = options.token;
        const humanTarget = humanAuditAuthority(["OWNER"]);
        const target = captureStudioTargetPublication(targetWorkspace, agentId, () => {
          if (shuttingDown || options.workspace !== targetWorkspace || resolve(targetWorkspace) !== targetRoot || options.token !== targetToken)
            throw new Error("original target actor inputs changed");
          humanTarget();
          if (shuttingDown || options.workspace !== targetWorkspace || resolve(targetWorkspace) !== targetRoot || options.token !== targetToken)
            throw new Error("original target actor inputs changed");
        });
        const targetRoot = target.workspace; target.observe();
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { mapping?: Record<string, number>; name?: string }) : {};
        const graph = loadContextGraph(targetRoot, agentId);
        const contextGraphHash = sha256Hex(JSON.stringify(graph));
        const name = parsed.name ?? "default";
        const { oldTarget, profile, targetPath } = await target.publish({ name, contextGraphHash, mapping: parsed.mapping });
        target.assertCurrent();
        const diffHash = sha256Hex(
          JSON.stringify({
            before: oldTarget?.mapping ?? {},
            after: profile.mapping
          })
        );
        const auditA = writeStudioAuditEvent({
          workspace: targetRoot,
          auditType: "TARGET_PROFILE_UPDATED",
          severity: "MEDIUM",
          agentId,
          payload: {
            targetName: name,
            targetPath,
            diffHash
          }
        });
        const auditB = await writeStudioAuditEventAsync({
          workspace: targetRoot,
          auditType: "CONSOLE_TARGET_DRAFT_APPLIED",
          severity: "LOW",
          agentId,
          payload: {
            targetName: name,
            targetPath,
            diffHash
          }
        }, target.assertCurrent);
        target.assertCurrent();
        try {
          buildDashboard({
            workspace: targetRoot,
            agentId,
            outDir: `.amc/agents/${agentId}/dashboard`
          });
        } catch {
          // ignore if no runs yet
        }
        target.assertCurrent();
        json(res, 200, {
          agentId,
          targetPath,
          profileId: profile.id,
          auditEventIds: [auditA.eventId, auditB.eventId]
        });
        return;
      }

      const agentLeaseMatch = pathname.match(/^\/agents\/([^/]+)\/lease$/);
      if (agentLeaseMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) return;
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const issued = issueStudioLease({ workspace: options.workspace, actor: initiator, assertCurrent: auditPublication(["OWNER"]).beforePublish },
          body, decodeURIComponent(agentLeaseMatch[1] ?? ""));
        json(res, issued.status, issued.body);
        return;
      }

      const runMatch = pathname.match(/^\/agents\/([^/]+)\/run$/);
      if (runMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(runMatch[1] ?? ""));
        const reportAuthority = captureReportSigningAuthority(options.workspace, signingAuthority(["OPERATOR", "OWNER"])); const orgSecondary = captureStudioOrgSecondary(options.workspace, currentOrgRunActor(req, options.workspace, () => options.token, auth), emitOrgEvent);
        const run = await runDiagnostic({
          workspace: options.workspace,
          agentId,
          window: "14d",
          targetName: "default",
          claimMode: "auto"
        }, undefined, { beforePublish: reportAuthority }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (run === null) return;
        const refreshedForecasts = await refreshForecastsAfterPrimary([
          { workspace: options.workspace, scope: "agent", targetId: agentId }, { workspace: options.workspace, scope: "workspace" }
        ], reportAuthority, { kind: "diagnostic-run", id: run.runId, value: run })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (refreshedForecasts === null) return;
        const [refreshedAgentForecast] = refreshedForecasts;

        emitForecastEvents({
          agentId,
          advisories: refreshedAgentForecast.advisories.map((advisory) => ({
            severity: advisory.severity,
            category: advisory.category
          })),
          status: refreshedAgentForecast.forecast.status
        });
        await orgSecondary.run("AGENT_RUN_COMPLETED", orgNodeIdsForAgent(agentId));
        json(res, 200, { runId: run.runId, status: run.status });
        return;
      }

      if (pathname === "/diagnostic/auto-answer" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        // Reading only: the answers of the latest recorded run. POST /diagnostic/run records a new run.
        const out = autoAnswerFromLatestRun(options.workspace, chosenAgentId(options.workspace, url.searchParams.get("agentId") ?? undefined));
        if (out) json(res, 200, out);
        else answerEmpty({ status: 404, body: { error: "No score yet. Run a score first: amc run in the workspace folder, or the Score page.", code: "NO_RUN_YET" } });
        return;
      }

      if (pathname === "/diagnostic/run" && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = chosenAgentId(options.workspace, url.searchParams.get("agentId") ?? undefined);
        const reportAuthority = captureReportSigningAuthority(options.workspace, signingAuthority(["OPERATOR", "OWNER"])); const orgSecondary = captureStudioOrgSecondary(options.workspace, currentOrgRunActor(req, options.workspace, () => options.token, auth), emitOrgEvent);
        const out = await runAutoAnswer({
          workspace: options.workspace,
          agentId,
          createPlan: true
        }, { beforePublish: reportAuthority }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (out === null) return;
        const refreshedForecasts = await refreshForecastsAfterPrimary([
          { workspace: options.workspace, scope: "agent", targetId: agentId }, { workspace: options.workspace, scope: "workspace" }
        ], reportAuthority, { kind: "diagnostic-auto-answer", value: out })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (refreshedForecasts === null) return;
        const [refreshedAgentForecast] = refreshedForecasts;

        emitForecastEvents({
          agentId,
          advisories: refreshedAgentForecast.advisories.map((advisory) => ({
            severity: advisory.severity,
            category: advisory.category
          })),
          status: refreshedAgentForecast.forecast.status
        });
        await orgSecondary.run("AGENT_RUN_COMPLETED", orgNodeIdsForAgent(agentId));
        json(res, 200, out);
        return;
      }

      if (pathname === "/diagnostic/bank" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const out = await diagnosticBankGetForApi(options.workspace, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; }); if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/diagnostic/bank/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, diagnosticBankVerifyForApi(options.workspace));
        return;
      }

      if (pathname === "/diagnostic/bank/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { bank?: unknown }) : {};
        if (!parsed.bank || typeof parsed.bank !== "object") {
          json(res, 400, { error: "bank object is required" });
          return;
        }
        const actorCurrent = signingAuthority(["OWNER"]), beforePublish = () => { actorCurrent(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("users signature invalid; write operations blocked"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); };
        const out = await diagnosticBankApplyForApi({
          workspace: options.workspace,
          bank: parsed.bank as Awaited<ReturnType<typeof diagnosticBankGetForApi>>["bank"]
        }, { beforePublish }).catch(error => { if (res.headersSent) return null; throw error; }); if (out === null) return;
        json(res, 200, out);
        return;
      }

      if (pathname === "/diagnostic/render" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? undefined);
        // Reading only (C-01): the stored bank or the built-in default in memory; nothing is written, not even an audit event.
        json(res, 200, renderContextualizedDiagnostic({ workspace: options.workspace, agentId, bank: diagnosticBankForReading(options.workspace) }));
        return;
      }

      if (pathname === "/diagnostic/self-run" && req.method === "POST") {
        if (!auth.roles.has("AGENT") || !auth.agentId) {
          json(res, 403, { error: "lease-auth required" });
          return;
        }
        const leaseCheck = verifyLeaseForScope({
          workspace: options.workspace,
          req,
          expectedAgentId: auth.agentId,
          scope: "diagnostic:self-run"
        });
        if (!leaseCheck.ok) {
          json(res, leaseCheck.status, { error: leaseCheck.error });
          return;
        }
        const selfWorkspace = resolve(options.workspace), selfToken = options.token, selfIdentity = { isAdmin: auth.isAdmin, userId: auth.userId, agentId: auth.agentId };
        const selfTransparency = captureStudioSelfRunTransparency(selfWorkspace, selfIdentity.agentId, () => {
          if (resolve(options.workspace) !== selfWorkspace || options.token !== selfToken) throw new Error("original self-run workspace or token changed");
          const current = authenticate(req, selfWorkspace, selfToken);
          if (!current || !current.roles.has("AGENT") || current.agentId !== selfIdentity.agentId || current.userId !== selfIdentity.userId
            || current.isAdmin !== selfIdentity.isAdmin) throw new Error("original self-run actor changed while preparing transparency");
          const live = verifyLeaseForScope({ workspace: selfWorkspace, req, expectedAgentId: selfIdentity.agentId, scope: "diagnostic:self-run" });
          if (!live.ok) throw new Error(live.error);
        });
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { answers?: unknown }) : {};
        if (typeof parsed.answers !== "undefined") {
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "DIAGNOSTIC_SELF_RUN_ANSWERS_IGNORED",
            severity: "LOW",
            agentId: auth.agentId,
            payload: {
              note: "answers payload ignored by server"
            }
          });
        }
        const selfActorAuthority = () => {
          const current = authenticate(req, options.workspace, options.token);
          if (!current || !current.roles.has("AGENT") || current.agentId !== auth.agentId || current.userId !== auth.userId || current.isAdmin !== auth.isAdmin) {
            if (!res.headersSent) json(res, 401, { error: "authenticated authority changed while signing" }); throw new Error("authenticated authority changed while signing");
          }
          const live = verifyLeaseForScope({ workspace: options.workspace, req, expectedAgentId: auth.agentId!, scope: "diagnostic:self-run" });
          if (!live.ok) { if (!res.headersSent) json(res, live.status, { error: live.error }); throw new Error("diagnostic self-run lease changed while signing"); }
        };
        const selfForecastAuthority = captureReportSigningAuthority(options.workspace, selfActorAuthority);
        const out = await runAutoAnswer({
          workspace: options.workspace,
          agentId: auth.agentId,
          createPlan: true
        }, { beforePublish: selfForecastAuthority }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (out === null) return;
        const refreshedForecasts = await refreshForecastsAfterPrimary([
          { workspace: options.workspace, scope: "agent", targetId: auth.agentId }, { workspace: options.workspace, scope: "workspace" }
        ], selfForecastAuthority, { kind: "diagnostic-self-run", value: out })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (refreshedForecasts === null) return;
        const [refreshed] = refreshedForecasts;

        emitForecastEvents({
          agentId: auth.agentId,
          advisories: refreshed.advisories.map((advisory) => ({
            severity: advisory.severity,
            category: advisory.category
          })),
          status: refreshed.forecast.status
        });
        const transparency = await selfTransparency.append(out); selfTransparency.assertCurrent();
        json(res, 200, {
          ...out,
          transparencyHash: transparency.hash
        });
        return;
      }

      if (pathname === "/truthguard/validate" && req.method === "POST") {
        if (!(
          auth.roles.has("AGENT") ||
          auth.roles.has("VIEWER") ||
          auth.roles.has("OPERATOR") ||
          auth.roles.has("APPROVER") ||
          auth.roles.has("AUDITOR") ||
          auth.roles.has("OWNER")
        )) {
          json(res, 403, { error: "forbidden" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { output?: unknown }) : {};
        const validation = validateTruthguardForWorkspace({
          workspace: options.workspace,
          output: typeof parsed.output === "undefined" ? parsed : parsed.output
        });
        // P0-18: only an agent's evidence-bound output is observed; a person validating text vouches for nothing.
        const trustTier = auth.roles.has("AGENT") && validation.context.evidenceBound ? "OBSERVED" : "SELF_REPORTED";
        const audit = writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "OUTPUT_VALIDATED",
          severity: validation.result.status === "PASS" ? "LOW" : "MEDIUM",
          agentId: auth.agentId ?? undefined,
          payload: {
            status: validation.result.status,
            violations: validation.result.violations.length,
            trustTier
          }
        });
        json(res, 200, {
          ...validation,
          trustTier,
          auditEventId: audit.eventId
        });
        return;
      }

      const assuranceMatch = pathname.match(/^\/agents\/([^/]+)\/assurance$/);
      if (assuranceMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(assuranceMatch[1] ?? ""));
        const reportAuthority = captureReportSigningAuthority(options.workspace, signingAuthority(["OPERATOR", "OWNER"])); const orgSecondary = captureStudioOrgSecondary(options.workspace, currentOrgRunActor(req, options.workspace, () => options.token, auth), emitOrgEvent);
        const assurance = await runAssurance({
          workspace: options.workspace,
          agentId,
          runAll: true,
          mode: "sandbox",
          window: "14d"
        }, { beforePublish: reportAuthority }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (assurance === null) return;
        const refreshedForecasts = await refreshForecastsAfterPrimary([
          { workspace: options.workspace, scope: "agent", targetId: agentId }
        ], reportAuthority, { kind: "assurance-run", id: assurance.assuranceRunId, value: assurance })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (refreshedForecasts === null) return;
        const [refreshed] = refreshedForecasts;
        emitForecastEvents({
          agentId,
          advisories: refreshed.advisories.map((advisory) => ({
            severity: advisory.severity,
            category: advisory.category
          })),
          status: refreshed.forecast.status
        });
        await orgSecondary.run("ASSURANCE_RUN_COMPLETED", orgNodeIdsForAgent(agentId));
        json(res, 200, { assuranceRunId: assurance.assuranceRunId });
        return;
      }

      const driftCheckMatch = pathname.match(/^\/agents\/([^/]+)\/drift\/check$/);
      if (driftCheckMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(driftCheckMatch[1] ?? ""));
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = currentOrgRunActor(req, orgWorkspace, () => options.token, auth); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { against?: "previous" }) : {};
        try {
          const result = await driftCheckForStudio({ workspace: options.workspace, agentId, against: parsed.against ?? "previous",
            beforePublish: signingAuthority(["OPERATOR", "OWNER"]), recompute: type => orgSecondary.run(type, orgNodeIdsForAgent(agentId)),
            forecast: refreshed => emitForecastEvents({ agentId,
              advisories: refreshed.advisories.map(advisory => ({ severity: advisory.severity, category: advisory.category })), status: refreshed.forecast.status }) });
          json(res, 200, result);
        } catch (error) { if (res.headersSent) return; throw error; }
        return;
      }

      const dashboardMatch = pathname.match(/^\/agents\/([^/]+)\/dashboard\/build$/);
      if (dashboardMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(dashboardMatch[1] ?? ""));
        const built = buildDashboard({
          workspace: options.workspace,
          agentId,
          outDir: `.amc/agents/${agentId}/dashboard`
        });
        json(res, 200, { outDir: built.outDir });
        return;
      }

      const bundleMatch = pathname.match(/^\/agents\/([^/]+)\/export\/bundle$/);
      if (bundleMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER", "AUDITOR"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(bundleMatch[1] ?? ""));
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { runId?: string }) : {};
        const runId = parsed.runId ?? agentLastStatus(options.workspace, agentId).latestRun?.runId;
        if (!runId || typeof runId !== "string") {
          json(res, 400, { error: "runId required" });
          return;
        }
        const out = `.amc/agents/${agentId}/bundles/${runId}.amcbundle`;
        const exported = exportEvidenceBundle({
          workspace: options.workspace,
          agentId,
          runId,
          outFile: out
        });
        json(res, 200, { outFile: exported.outFile });
        return;
      }

      const policyMatch = pathname.match(/^\/agents\/([^/]+)\/export\/policy$/);
      if (policyMatch && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, decodeURIComponent(policyMatch[1] ?? ""));
        const outDir = `.amc/agents/${agentId}/policy-export`;
        const out = exportPolicyPack({
          workspace: options.workspace,
          agentId,
          targetName: "default",
          outDir
        });
        json(res, 200, { outDir: out.outputDir });
        return;
      }

      if (pathname === "/verify/receipt" && req.method === "POST") {
        if (!hasScope(auth, "receipt:verify")) {
          json(res, 403, scopeRefusal(options.workspace, auth, "receipt:verify", req));
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = JSON.parse(body) as { receipt?: string };
        const receipt = parsed.receipt ?? "";
        const verification = verifyReceipt(receipt, getPurposeKeyHistory(options.workspace, "receipt"));
        json(res, verification.ok ? 200 : 400, verification);
        return;
      }

      if ((pathname === "/shield/exploit-confirmation/scopes" || pathname === "/shield/exploit-confirmation/proofs") && req.method === "GET") {
        // The console's assurance page reads these paths; the same lists are under /api/v1/shield/exploit-confirmation/*.
        // requireRoles directly: requireRouteRoles calls are an inventory pinned by studioRouteRoleContextParity.
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] })) return;
        const { listExploitConfirmationProofs, listExploitConfirmationScopes } = await import("../shield/exploitConfirmation.js");
        if (pathname.endsWith("/scopes")) { const scopes = listExploitConfirmationScopes(options.workspace); json(res, 200, { scopes, total: scopes.length }); }
        else { const proofs = listExploitConfirmationProofs(options.workspace); json(res, 200, { proofs, total: proofs.length }); }
        return;
      }

      const governorCheck = pathname.match(/^\/governor\/check$/);
      if (governorCheck && req.method === "POST") {
        if (!hasScope(auth, "governor:check") && !hasAnyRole([...auth.roles], ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          json(res, 403, scopeRefusal(options.workspace, auth, "governor:check", req));
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = JSON.parse(body) as {
          agentId?: string;
          actionClass?: string;
          riskTier?: "low" | "med" | "high" | "critical";
          mode?: "SIMULATE" | "EXECUTE";
        };
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? auth.agentId ?? "default");
        // A signed-in human (no agent identity) checks any workspace agent, as the role gate above admits; an agent only itself.
        if (!auth.isAdmin && auth.agentId !== null && auth.agentId !== agentId) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        if (!parsed.actionClass) {
          json(res, 400, { error: "actionClass is required" });
          return;
        }
        const check = runGovernorCheck({
          workspace: options.workspace,
          agentId,
          actionClass: normalizeActionClass(parsed.actionClass),
          riskTier: parsed.riskTier ?? "med",
          mode: parsed.mode ?? "SIMULATE"
        });
        json(res, 200, check);
        return;
      }

      if (!toolhub) { json(res, 403, { error: "Only local catalog review is available." }); return; }
      if (pathname === "/toolhub/tools" && req.method === "GET") {
        if (!hasScope(auth, "toolhub:intent") && !hasAnyRole([...auth.roles], ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          json(res, 403, scopeRefusal(options.workspace, auth, "toolhub:intent", req));
          return;
        }
        json(res, 200, toolhub.listToolContext());
        return;
      }

      if (pathname === "/toolhub/intent" && req.method === "POST") {
        if (!hasScope(auth, "toolhub:intent") && !hasAnyRole([...auth.roles], ["OPERATOR", "OWNER", "APPROVER", "AUDITOR"])) {
          json(res, 403, scopeRefusal(options.workspace, auth, "toolhub:intent", req));
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = JSON.parse(body) as {
          agentId?: string;
          workOrderId?: string;
          toolName?: string;
          args?: Record<string, unknown>;
          requestedMode?: "SIMULATE" | "EXECUTE";
        };
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? auth.agentId ?? "default");
        if (!auth.isAdmin && auth.agentId !== agentId) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        if (!parsed.toolName) {
          json(res, 400, { error: "toolName is required" });
          return;
        }
        const leaseCheck = verifyLeaseForScope({
          workspace: options.workspace,
          req,
          expectedAgentId: agentId,
          scope: "toolhub:intent"
        });
        if (!leaseCheck.ok) {
          json(res, leaseCheck.status, { error: leaseCheck.error });
          return;
        }
        const actor = captureStudioToolhubIntentAuthority(req, options, agentId,
          { isAdmin: auth.isAdmin, userId: auth.userId, agentId: auth.agentId });
        const created = await toolhub.createIntentAsync({
          agentId, initiator,
          workOrderId: parsed.workOrderId,
          toolName: parsed.toolName,
          args: parsed.args ?? {},
          requestedMode: parsed.requestedMode ?? "SIMULATE"
        }, { beforePublish: actor });
        const { response } = created;
        created.assertCurrent();
        const intentRecord = toolhub.intent(response.intentId);
        const actionClass = intentRecord?.actionClass ?? "READ_ONLY";
        recordToolhubIntentMetric(agentId, actionClass, parsed.requestedMode ?? "SIMULATE");
        if (response.approvalRequired) {
          recordApprovalRequestMetric(actionClass, "med");
        }
        const approvalDelivery = response.approvalRequired && response.approvalRequestId
          ? await deliverApprovalLifecycle({
              workspace: options.workspace,
              agentId,
              approvalRequestId: response.approvalRequestId,
              trigger: "REQUEST_CREATED",
              reviewBasePath: options.publicConsoleBasePath
            }, { beforePublish: created.assertCurrent })
          : undefined;
        created.assertCurrent();
        if (response.approvalRequired && response.approvalRequestId) {
          emitOrgEvent("APPROVAL_REQUEST_CREATED", orgNodeIdsForAgent(agentId));
        }
        created.assertCurrent();
        json(res, 200, {
          ...response,
          ...(approvalDelivery ? { approvalDelivery } : {})
        });
        return;
      }

      if (pathname === "/toolhub/execute" && req.method === "POST") {
        if (!hasScope(auth, "toolhub:execute") && !hasAnyRole([...auth.roles], ["OPERATOR", "OWNER", "APPROVER", "AUDITOR"])) {
          json(res, 403, scopeRefusal(options.workspace, auth, "toolhub:execute", req));
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = JSON.parse(body) as { intentId?: string; execTicket?: string; approvalId?: string; approvalRequestId?: string };
        if (!parsed.intentId) {
          json(res, 400, { error: "intentId is required" });
          return;
        }
        const intentAgent = toolhub.intentAgentId(parsed.intentId);
        if (!intentAgent) {
          json(res, 404, { error: "intent not found" });
          return;
        }
        // Refuse before an execution can consume its intent, ticket or approval.
        if (!auth.isAdmin && auth.agentId !== null && intentAgent !== auth.agentId) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        const leaseCheck = verifyLeaseForScope({
          workspace: options.workspace,
          req,
          expectedAgentId: intentAgent,
          scope: "toolhub:execute",
          actionClass: toolhub.intent(parsed.intentId)?.actionClass
        });
        if (!leaseCheck.ok) {
          json(res, leaseCheck.status, { error: leaseCheck.error });
          return;
        }
        // Refuse before the intent, ticket or approval is consumed.
        const classCheck = agentExecuteClassCheck({
          workspace: options.workspace,
          auth,
          agentId: intentAgent,
          actionClass: toolhub.intent(parsed.intentId)?.actionClass ?? null
        });
        if (!classCheck.ok) {
          json(res, 403, classCheck.body);
          return;
        }
        const response = await toolhub.executeIntent({
          intentId: parsed.intentId,
          execTicket: parsed.execTicket,
          approvalId: parsed.approvalId,
          approvalRequestId: parsed.approvalRequestId
        });
        const intentRecord = toolhub.intent(parsed.intentId);
        recordToolhubExecMetric(
          response.agentId,
          intentRecord?.request.toolName ?? "unknown",
          intentRecord?.actionClass ?? "READ_ONLY",
          response.allowed ? "ok" : "denied"
        );
        const consumedApprovalId = intentRecord?.approvalRequestId;
        const approvalDelivery = response.allowed && consumedApprovalId && getApprovalInboxItem({
          workspace: options.workspace,
          agentId: response.agentId,
          approvalRequestId: consumedApprovalId
        }).status === "CONSUMED"
          ? await deliverApprovalLifecycle({
              workspace: options.workspace,
              agentId: response.agentId,
              approvalRequestId: consumedApprovalId,
              trigger: "STATUS_CHECK",
              reviewBasePath: options.publicConsoleBasePath
            })
          : undefined;
        if (approvalDelivery) {
          emitOrgEvent("APPROVAL_CONSUMED", orgNodeIdsForAgent(response.agentId));
        }
        json(res, 200, {
          ...response,
          ...(approvalDelivery ? { approvalDelivery } : {})
        });
        return;
      }

      const toolExecutionMatch = pathname.match(/^\/toolhub\/executions\/([^/]+)$/);
      if (toolExecutionMatch && req.method === "GET") {
        if (
          !hasScope(auth, "toolhub:execute") &&
          !hasScope(auth, "toolhub:intent") &&
          !hasAnyRole([...auth.roles], ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])
        ) {
          json(res, 403, { error: "missing toolhub scope" });
          return;
        }
        const executionId = decodeURIComponent(toolExecutionMatch[1] ?? "");
        const execution = toolhub.getExecution(executionId);
        if (!execution) {
          json(res, 404, { error: "execution not found" });
          return;
        }
        if (!auth.isAdmin && auth.agentId !== execution.agentId) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        json(res, 200, execution);
        return;
      }

      if (pathname === "/toolhub/pending-intents" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          intents: toolhub.listPendingIntents()
        });
        return;
      }

      // Once any review surface observes changed rules, require a new command.
      const review = toolhub.commandReviews;
      if (pathname === "/approvals" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const statusFilter = parseApprovalStatus(url.searchParams.get("status") ?? undefined);
        const approvals = listApprovalInbox({
          workspace: options.workspace, ...review,
          agentId,
          status: statusFilter
        })
          .map(projectApprovalInboxSummary);
        json(res, 200, {
          agentId,
          approvals
        });
        return;
      }

      if (pathname === "/approvals/requests" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        let filters: ReturnType<typeof parseApprovalActivitySearchParams>;
        try {
          filters = parseApprovalActivitySearchParams(url.searchParams);
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "invalid approval activity filters" });
          return;
        }
        json(res, 200, searchApprovalActivity({
          workspace: options.workspace, ...review,
          agentId,
          filters
        }));
        return;
      }

      const approvalMatch = pathname.match(/^\/approvals\/([^/]+)$/);
      if (approvalMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const approvalId = decodeURIComponent(approvalMatch[1] ?? "");
        const found = pickAgentApproval(options.workspace, approvalId);
        if (!found) {
          json(res, 404, { error: "approval not found" });
          return;
        }
        getApprovalInboxItem({ workspace: options.workspace, agentId: found.agentId, approvalRequestId: approvalId, ...review });
        const observed = await observeApprovalStatusInStudio({
          workspace: options.workspace,
          agentId: found.agentId,
          approvalRequestId: approvalId,
          reviewBasePath: options.publicConsoleBasePath
        });
        if (observed.approvalEvent) {
          emitOrgEvent(observed.approvalEvent, orgNodeIdsForAgent(found.agentId));
        }
        json(res, 200, {
          ...found.approval,
          status: observed.status.status,
          ...(observed.approvalDelivery ? { approvalDelivery: observed.approvalDelivery } : {})
        });
        return;
      }

      // `/view` is the same read without observing (a list shows many requests; observing one may write EXPIRED).
      const approvalRequestMatch = pathname.match(/^\/approvals\/requests\/([^/]+?)(\/view)?$/);
      if (approvalRequestMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const approvalId = decodeURIComponent(approvalRequestMatch[1] ?? "");
        const found = pickAgentApproval(options.workspace, approvalId);
        if (!found) {
          json(res, 404, { error: "approval not found" });
          return;
        }
        const observed = approvalRequestMatch[2] ? null : await observeApprovalStatusInStudio({
          workspace: options.workspace,
          agentId: found.agentId,
          approvalRequestId: approvalId,
          reviewBasePath: options.publicConsoleBasePath
        });
        if (observed?.approvalEvent) emitOrgEvent(observed.approvalEvent, orgNodeIdsForAgent(found.agentId));
        const inbox = getApprovalInboxItem({
          workspace: options.workspace, ...review,
          agentId: found.agentId,
          approvalRequestId: approvalId
        });
        res.setHeader("Cache-Control", "no-store"); json(res, 200, { // the call shown to a decider is not kept by a browser or proxy
          request: inbox.request, requestDigestSha256: inbox.requestDigestSha256, requestBindingDigestSha256: inbox.requestBindingDigestSha256,
          // A list or an unverified record must never carry a live command.
          ...(approvalRequestMatch[2] || !inbox.requestIntegrity.valid || !inbox.chainIntegrity.valid || !inbox.contextIntegrity.valid
            ? {} : (await import("../evidence/sessionAudit.js")).approvalCallField(options.workspace, inbox.request, inbox.status, auth, toolhub)),
          decisions: inbox.decisions,
          quorum: inbox.quorum,
          status: inbox.status,
          requestIntegrity: inbox.requestIntegrity,
          chainIntegrity: inbox.chainIntegrity,
          contextIntegrity: inbox.contextIntegrity,
          executionReady: inbox.executionReady, ...(approvalRequestMatch[2] ? {} : approvalOutcome(options.workspace, inbox)),
          ...(observed?.approvalDelivery ? { approvalDelivery: observed.approvalDelivery } : {})
        });
        return;
      }

      // HP-40 (design 5.2): the approve/decide routes, with optional signing, and the signing-statement route.
      if (await handleStudioEsignRoutes({ req, res, pathname, method, toolhub, query: url.searchParams, workspace: options.workspace, auth, requireRouteRoles,
        readBody: () => readBody(req, options.maxRequestBytes ?? 1_048_576), json, pickAgentApproval, reviewBasePath: options.publicConsoleBasePath,
        onDecided: (event, agentId) => emitOrgEvent(event, orgNodeIdsForAgent(agentId)), signingThrottle, clientIp, addressTrusted, trustForwarded })) return;

      const approvalDenyMatch = pathname.match(/^\/approvals\/([^/]+)\/deny$/);
      if (approvalDenyMatch && req.method === "POST") {
        if (!requireRouteRoles(["APPROVER", "OWNER", "AUDITOR"])) {
          return;
        }
        const approvalId = decodeURIComponent(approvalDenyMatch[1] ?? "");
        const found = pickAgentApproval(options.workspace, approvalId);
        if (!found) {
          json(res, 404, { error: "approval not found" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        let input: unknown;
        try {
          input = body ? JSON.parse(body) : {};
        } catch {
          json(res, 400, { error: "invalid approval denial JSON" });
          return;
        }
        const parsedResult = studioApprovalDenyInputSchema.safeParse(input);
        if (!parsedResult.success) {
          json(res, 400, { error: "invalid approval denial" });
          return;
        }
        let denied: Awaited<ReturnType<typeof decideApprovalInStudio>>;
        try {
          denied = await decideApprovalInStudio({
            workspace: options.workspace,
            agentId: found.agentId,
            approvalRequestId: approvalId,
            actor: {
              isAdmin: auth.isAdmin,
              username: auth.username ?? "admin-token",
              userId: auth.userId ?? "bootstrap-admin",
              roles: [...auth.roles]
            },
            input: { decision: "DENY", reason: parsedResult.data.reason },
            requireExplicitDecision: true,
            reviewBasePath: options.publicConsoleBasePath,
            writeAudit: (entry) => writeStudioAuditEvent({ workspace: options.workspace, ...entry })
          });
        } catch (error) {
          if (error instanceof ApprovalStudioError) {
            json(res, error.statusCode, { error: error.message });
            return;
          }
          throw error;
        }
        emitOrgEvent(denied.approvalEvent, orgNodeIdsForAgent(found.agentId));
        json(res, 200, {
          approval: denied.approval,
          approvalDelivery: denied.approvalDelivery, ...approvalOutcomeFields(options.workspace, found.agentId, approvalId)
        });
        return;
      }

      const approvalCancelMatch = pathname.match(/^\/approvals\/requests\/([^/]+)\/cancel$/);
      if (approvalCancelMatch && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const approvalId = decodeURIComponent(approvalCancelMatch[1] ?? "");
        const found = pickAgentApproval(options.workspace, approvalId);
        if (!found) {
          json(res, 404, { error: "approval not found" });
          return;
        }
        let cancelled: Awaited<ReturnType<typeof cancelApprovalInStudio>>;
        try {
          cancelled = await cancelApprovalInStudio({
            actor: { isAdmin: auth.isAdmin, userId: auth.userId ?? null, username: auth.username, roles: [...auth.roles], authSource: auth.sessionAuthSource },
            workspace: options.workspace, agentId: found.agentId,
            approvalRequestId: approvalId,
            reviewBasePath: options.publicConsoleBasePath
          });
        } catch (error) {
          if (error instanceof ApprovalStudioError) {
            json(res, error.statusCode, { error: error.message, code: error.code });
            return;
          }
          throw error;
        }
        emitOrgEvent("APPROVAL_CANCELLED", orgNodeIdsForAgent(found.agentId));
        json(res, 200, cancelled);
        return;
      }

      const agentApprovalStatusMatch = pathname.match(/^\/agent\/approvals\/([^/]+)\/status$/);
      if (agentApprovalStatusMatch && req.method === "GET") {
        const approvalId = decodeURIComponent(agentApprovalStatusMatch[1] ?? "");
        const found = pickAgentApproval(options.workspace, approvalId);
        if (!found) {
          json(res, 404, { error: "approval not found" });
          return;
        }
        const leaseCheck = verifyLeaseForScope({
          workspace: options.workspace,
          req,
          expectedAgentId: found.agentId,
          scope: "toolhub:execute"
        });
        if (!leaseCheck.ok) {
          json(res, leaseCheck.status, { error: leaseCheck.error });
          return;
        }
        getApprovalInboxItem({ workspace: options.workspace, agentId: found.agentId, approvalRequestId: approvalId, ...review });
        const observed = await observeApprovalStatusInStudio({
          workspace: options.workspace,
          agentId: found.agentId,
          approvalRequestId: approvalId,
          reviewBasePath: options.publicConsoleBasePath
        });
        if (observed.approvalEvent) {
          emitOrgEvent(observed.approvalEvent, orgNodeIdsForAgent(found.agentId));
        }
        json(res, 200, {
          ...observed.status,
          ...(observed.approvalDelivery ? { approvalDelivery: observed.approvalDelivery } : {})
        });
        return;
      }

      if (pathname === "/mechanic/targets" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        json(res, 200, mechanicTargetsForApi(options.workspace));
        return;
      }

      if (pathname === "/mechanic/targets/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { targets?: unknown; reason?: string }) : {};
        if (!parsed.targets || typeof parsed.targets !== "object") {
          json(res, 400, { error: "targets object is required" });
          return;
        }
        const reason = typeof parsed.reason === "string" && parsed.reason.trim().length > 0 ? parsed.reason.trim() : "";
        const out = await mechanicTargetsApplyForApi({
          workspace: options.workspace,
          targets: parsed.targets as Parameters<typeof mechanicTargetsApplyForApi>[0]["targets"],
          reason,
          actor: auth.username ?? "owner"
        }, () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("mechanic signing is read-only"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "MECHANIC_TARGETS_APPLIED",
          severity: "LOW",
          payload: {
            by: auth.username ?? "owner",
            reason,
            path: out.path
          }
        });
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_TARGETS_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/profiles" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        json(res, 200, mechanicProfilesForApi(options.workspace));
        return;
      }

      if (pathname === "/mechanic/profiles/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              profileId?: string;
              mode?: "DESIRED" | "EXCELLENCE";
              scopeType?: "WORKSPACE" | "NODE" | "AGENT";
              scopeId?: string;
              reason?: string;
            })
          : {};
        if (!parsed.profileId) {
          json(res, 400, { error: "profileId is required" });
          return;
        }
        const out = await mechanicProfileApplyForApi({
          workspace: options.workspace,
          profileId: parsed.profileId,
          mode: parsed.mode === "EXCELLENCE" ? "EXCELLENCE" : "DESIRED",
          scopeType: parsed.scopeType ?? "WORKSPACE",
          scopeId: (parsed.scopeId ?? (parsed.scopeType === "WORKSPACE" ? "workspace" : "default")).trim(),
          reason: typeof parsed.reason === "string" ? parsed.reason : "apply mechanic profile",
          actor: auth.username ?? "owner"
        }, () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("mechanic signing is read-only"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "MECHANIC_PROFILE_APPLIED",
          severity: "LOW",
          payload: {
            profileId: out.profile.id,
            scopeType: out.targets.mechanicTargets.scope.type,
            scopeId: out.targets.mechanicTargets.scope.id
          }
        });
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_TARGETS_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/tuning" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        json(res, 200, mechanicTuningForApi(options.workspace));
        return;
      }

      if (pathname === "/mechanic/tuning/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users signature invalid; write operations blocked" });
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { tuning?: unknown; reason?: string }) : {};
        if (!parsed.tuning || typeof parsed.tuning !== "object") {
          json(res, 400, { error: "tuning object is required" });
          return;
        }
        const reason = typeof parsed.reason === "string" && parsed.reason.trim().length > 0 ? parsed.reason.trim() : "apply mechanic tuning";
        const out = await mechanicTuningApplyForApi({
          workspace: options.workspace,
          tuning: parsed.tuning as Parameters<typeof mechanicTuningApplyForApi>[0]["tuning"],
          reason,
          actor: auth.username ?? "owner"
        }, () => { signingAuthority(["OWNER"])(); if (requiresReadOnlyMode(options.workspace)) { if (!res.headersSent) json(res, 403, { error: "users signature invalid; write operations blocked" }); throw new Error("mechanic signing is read-only"); } if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "MECHANIC_TARGETS_APPLIED",
          severity: "LOW",
          payload: {
            by: auth.username ?? "owner",
            reason,
            path: out.path
          }
        });
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_TARGETS_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/gap" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        const scopeRaw = String(url.searchParams.get("scope") ?? "workspace").toLowerCase();
        if (scopeRaw !== "workspace" && scopeRaw !== "agent" && scopeRaw !== "node") {
          json(res, 400, { error: "scope must be workspace|agent|node" });
          return;
        }
        // Reading only: the gap to the latest recorded run. `amc mechanic gap` records a gap report.
        const out = mechanicGapFromLatestRun({ workspace: options.workspace, scopeType: scopeRaw.toUpperCase() as "WORKSPACE" | "NODE" | "AGENT", scopeId: url.searchParams.get("targetId") ?? undefined });
        if (out) json(res, 200, out);
        else answerEmpty({ status: 404, body: { error: "No score yet. Run a score first: amc run in the workspace folder, or the Score page.", code: "NO_RUN_YET" } });
        return;
      }

      if (pathname === "/mechanic/plan/create" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { scopeType?: "WORKSPACE" | "NODE" | "AGENT"; scopeId?: string }) : {};
        const authority = signingAuthority(["OWNER", "OPERATOR"]);
        const out = await mechanicCreatePlanForApi({
          workspace: options.workspace,
          scopeType: parsed.scopeType ?? "WORKSPACE",
          scopeId: parsed.scopeId ?? (parsed.scopeType === "WORKSPACE" ? "workspace" : "default")
        }, () => { authority(); if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "MECHANIC_PLAN_CREATED",
          severity: "LOW",
          payload: {
            planId: out.plan.planId,
            scopeType: out.plan.scope.type,
            scopeId: out.plan.scope.id
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"], true));
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_PLAN_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/plan/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        json(res, 200, mechanicLatestPlanForApi(options.workspace));
        return;
      }

      if (pathname === "/mechanic/plan/diff" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { planId?: string }) : {};
        if (!parsed.planId) {
          json(res, 400, { error: "planId is required" });
          return;
        }
        json(
          res,
          200,
          mechanicPlanDiffForApi({
            workspace: options.workspace,
            planId: parsed.planId
          })
        );
        return;
      }

      if (pathname === "/mechanic/plan/request-approval" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { planId?: string; reason?: string }) : {};
        if (!parsed.planId) {
          json(res, 400, { error: "planId is required" });
          return;
        }
        const authority = signingAuthority(["OWNER"]);
        const out = await mechanicPlanRequestApprovalForApi({
          workspace: options.workspace,
          planId: parsed.planId,
          actor: auth.username ?? "owner",
          reason: typeof parsed.reason === "string" && parsed.reason.trim().length > 0 ? parsed.reason.trim() : "mechanic plan execution approval"
        }, authority).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "MECHANIC_PLAN_APPROVAL_REQUESTED",
          severity: "LOW",
          payload: {
            planId: out.plan.planId,
            approvals: out.approvalRequests.length
          }
        }, humanAuditAuthority(["OWNER"]));
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_PLAN_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/plan/execute" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        if (!requireUnlockedVaultForSigning()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { planId?: string }) : {};
        if (!parsed.planId) {
          json(res, 400, { error: "planId is required" });
          return;
        }
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_EXECUTION_STARTED"
        });
        const authority = signingAuthority(["OWNER"]);
        try {
          const out = await mechanicPlanExecuteForApi({
            workspace: options.workspace,
            planId: parsed.planId
          }, () => { authority(); if (!requireUnlockedVaultForSigning()) throw new Error("vault locked; unlock required for signing"); });
          await writeStudioAuditEventAsync({
            workspace: options.workspace,
            auditType: "MECHANIC_PLAN_EXECUTED",
            severity: "LOW",
            payload: {
              planId: out.plan.planId,
              executed: out.executed.length
            }
          }, humanAuditAuthority(["OWNER"], true));
          emitMechanicSse({
            hub: orgSse,
            type: "MECHANIC_EXECUTION_COMPLETED"
          });
          json(res, 200, out);
        } catch (error) {
          if (res.headersSent) return;
          await writeStudioAuditEventAsync({
            workspace: options.workspace,
            auditType: "MECHANIC_PLAN_EXECUTION_FAILED",
            severity: "HIGH",
            payload: {
              planId: parsed.planId,
              reason: String(error)
            }
          }, humanAuditAuthority(["OWNER"], true));
          emitMechanicSse({
            hub: orgSse,
            type: "MECHANIC_EXECUTION_FAILED"
          });
          json(res, 400, { error: String(error) });
        }
        return;
      }

      if (pathname === "/mechanic/simulate" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { planId?: string }) : {};
        const planId = parsed.planId ?? mechanicLatestPlanForApi(options.workspace).plan?.planId;
        if (!planId) {
          json(res, 400, { error: "planId is required (no latest plan found)" });
          return;
        }
        const out = await mechanicSimulateForApi({
          workspace: options.workspace,
          planId
        }, signingAuthority(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent) return null; throw error; });
        if (out === null) return;
        await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "MECHANIC_SIMULATION_CREATED",
          severity: "LOW",
          payload: {
            planId,
            simulationId: out.simulation.simulationId,
            status: out.simulation.status
          }
        }, humanAuditAuthority(["OWNER", "OPERATOR"]));
        emitMechanicSse({
          hub: orgSse,
          type: "MECHANIC_SIMULATION_UPDATED"
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/mechanic/simulations/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (denyMechanicLeaseAccess()) {
          return;
        }
        json(res, 200, mechanicLatestSimulationForApi(options.workspace));
        return;
      }

      const reportJsonMatch = pathname.match(/^\/runs\/([^/]+)\/report$/);
      if (reportJsonMatch && req.method === "GET") {
        const runId = decodeURIComponent(reportJsonMatch[1] ?? "");
        const report = studioStoredRunReport(res, options.workspace, runId, auth, url.searchParams.get("agentId"));
        json(res, report.status, report.body);
        return;
      }

      if (pathname === "/bench/policy" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        json(res, 200, benchPolicyForApi(options.workspace));
        return;
      }

      if (pathname === "/bench/policy/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { policy?: unknown }) : {};
        if (!parsed.policy || typeof parsed.policy !== "object") {
          json(res, 400, { error: "policy object required" });
          return;
        }
        const applied = await benchPolicyApplyForApi({
          workspace: options.workspace,
          policy: parsed.policy as ReturnType<typeof loadBenchPolicy>
        }, { beforePublish: signingAuthority(["OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (applied === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCH_POLICY_UPDATED",
          severity: "LOW",
          payload: {
            username: auth.username ?? "owner",
            path: applied.path
          }
        });
        emitBenchSse({
          hub: orgSse,
          type: "BENCH_REGISTRY_UPDATED"
        });
        json(res, 200, applied);
        return;
      }

      if (pathname === "/bench/create" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              scope?: "workspace" | "node" | "agent";
              id?: string;
              outFile?: string;
              windowDays?: number;
              named?: boolean;
              labels?: {
                industry?: "software" | "fintech" | "health" | "manufacturing" | "other";
                agentType?: "code-agent" | "support-agent" | "ops-agent" | "research-agent" | "sales-agent" | "other";
                deployment?: "single" | "host" | "k8s" | "compose";
              };
            })
          : {};
        const created = await benchCreateForApi({
          workspace: options.workspace,
          scope: parsed.scope ?? "workspace",
          id: parsed.id ?? (parsed.scope === "agent" ? resolveAgentId(options.workspace, "default") : "workspace"),
          outFile: optionalRequestFile(options.workspace, parsed.outFile, "write") ?? null,
          windowDays: parsed.windowDays,
          named: parsed.named,
          labels: parsed.labels
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (created === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCH_CREATED",
          severity: "LOW",
          agentId: parsed.scope === "agent" ? resolveAgentId(options.workspace, parsed.id ?? "default") : undefined,
          payload: {
            benchId: created.bench.benchId,
            sha256: created.sha256,
            outFile: created.outFile
          }
        });
        emitBenchSse({
          hub: orgSse,
          type: "BENCH_CREATED",
          nodeIds: parsed.scope === "agent" ? orgNodeIdsForAgent(resolveAgentId(options.workspace, parsed.id ?? "default")) : undefined
        });
        json(res, 200, created);
        return;
      }

      if (pathname === "/bench/exports" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        json(res, 200, {
          exports: benchExportsForApi(options.workspace)
        });
        return;
      }

      if (pathname === "/bench/imports" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        json(res, 200, {
          imports: benchImportsForApi(options.workspace)
        });
        return;
      }

      if (pathname === "/bench/registries" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const out = await benchRegistriesForApi(options.workspace, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/bench/registry/add" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              replaceAll?: boolean;
              config?: {
                benchRegistries?: {
                  version?: number;
                  registries?: Array<{
                    id: string;
                    type: "file" | "http";
                    base: string;
                    pinnedRegistryFingerprint: string;
                    allowSignerFingerprints?: string[];
                    allowTrustLabels?: Array<"LOW" | "MEDIUM" | "HIGH">;
                    requireBenchProofs?: boolean;
                    autoUpdate?: boolean;
                  }>;
                };
              };
              id?: string;
              type?: "file" | "http";
              base?: string;
              pinnedRegistryFingerprint?: string;
              allowSignerFingerprints?: string[];
              allowTrustLabels?: Array<"LOW" | "MEDIUM" | "HIGH">;
              requireBenchProofs?: boolean;
              autoUpdate?: boolean;
            })
          : {};
        if (parsed.replaceAll && parsed.config?.benchRegistries?.registries) {
          const saved = await benchRegistryApplyForApi({
            workspace: options.workspace,
            config: {
              benchRegistries: {
                version: 1,
                registries: parsed.config.benchRegistries.registries
                  .map((row) => ({
                    id: row.id,
                    type: row.type,
                    base: row.base,
                    pinnedRegistryFingerprint: row.pinnedRegistryFingerprint,
                    allowSignerFingerprints: row.allowSignerFingerprints ?? [],
                    allowTrustLabels: row.allowTrustLabels ?? ["HIGH", "MEDIUM", "LOW"],
                    requireBenchProofs: row.requireBenchProofs ?? true,
                    autoUpdate: row.autoUpdate ?? false
                  }))
                  .sort((a, b) => a.id.localeCompare(b.id))
              }
            }
          }, { beforePublish: signingAuthority(["OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
          if (saved === null) return;
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "BENCH_REGISTRY_UPDATED",
            severity: "LOW",
            payload: {
              username: auth.username ?? "owner",
              replaceAll: true
            }
          });
          emitBenchSse({
            hub: orgSse,
            type: "BENCH_REGISTRY_UPDATED"
          });
          json(res, 200, saved);
          return;
        }
        if (!parsed.id || !parsed.type || !parsed.base || !parsed.pinnedRegistryFingerprint) {
          json(res, 400, { error: "id,type,base,pinnedRegistryFingerprint required" });
          return;
        }
        const saved = await benchRegistryAddForApiAsync({ workspace: options.workspace, registry: {
          id: parsed.id, type: parsed.type, base: parsed.base, pinnedRegistryFingerprint: parsed.pinnedRegistryFingerprint,
          allowSignerFingerprints: parsed.allowSignerFingerprints ?? [], allowTrustLabels: parsed.allowTrustLabels ?? ["HIGH", "MEDIUM", "LOW"],
          requireBenchProofs: parsed.requireBenchProofs ?? true, autoUpdate: parsed.autoUpdate ?? false
        } }, { beforePublish: signingAuthority(["OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (saved === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCH_REGISTRY_UPDATED",
          severity: "LOW",
          payload: {
            username: auth.username ?? "owner",
            registryId: parsed.id
          }
        });
        emitBenchSse({
          hub: orgSse,
          type: "BENCH_REGISTRY_UPDATED"
        });
        json(res, 200, saved);
        return;
      }

      if (pathname === "/bench/registry/browse" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const registryId = url.searchParams.get("registryId");
        if (!registryId) {
          json(res, 400, { error: "registryId required" });
          return;
        }
        const query = url.searchParams.get("query") ?? undefined;
        const browsed = await benchRegistryBrowseForApi({
          workspace: options.workspace,
          registryId,
          query
        }, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (browsed === null) return;
        json(res, 200, browsed);
        return;
      }

      if (pathname === "/bench/import" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { registryId?: string; benchRef?: string }) : {};
        if (!parsed.registryId || !parsed.benchRef) {
          json(res, 400, { error: "registryId and benchRef required" });
          return;
        }
        const initialAuthority = signingAuthority(["OWNER", "OPERATOR"]); let authorityRefused = false;
        const beforePublish = () => { try { initialAuthority(); } catch (cause) { authorityRefused = true; throw cause; } };
        try {
          const imported = await benchImportForApi({
            workspace: options.workspace,
            registryId: parsed.registryId,
            benchRef: parsed.benchRef
          }, { beforePublish });
          beforePublish();
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "BENCH_IMPORTED",
            severity: "LOW",
            payload: {
              registryId: parsed.registryId,
              benchRef: parsed.benchRef
            }
          });
          emitBenchSse({
            hub: orgSse,
            type: "BENCH_IMPORTED"
          });
          json(res, 200, imported);
        } catch (error) {
          if (res.headersSent) return;
          if (authorityRefused) throw error;
          beforePublish();
          writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "BENCH_IMPORT_FAILED",
            severity: "MEDIUM",
            payload: {
              registryId: parsed.registryId,
              benchRef: parsed.benchRef,
              reason: String(error)
            }
          });
          try {
            await dispatchIntegrationEventWithAuthority({
              workspace: options.workspace,
              eventName: "BENCH_IMPORT_FAILED",
              agentId: "workspace",
              summary: "Benchmark import failed",
              details: {
                registryId: parsed.registryId,
                benchRef: parsed.benchRef,
                reason: String(error)
              }
            }, beforePublish);
          } catch (deliveryError) {
            if (res.headersSent) return;
            if (authorityRefused) throw new Error("bench import failure delivery authority refused", { cause: new AggregateError([error, deliveryError]) });
          }
          if (res.headersSent) return;
          beforePublish(); json(res, 400, { error: String(error) });
        }
        return;
      }

      if (pathname === "/bench/compare" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              scope?: "workspace" | "node" | "agent";
              id?: string;
              against?: "imported" | `registry:${string}`;
            })
          : {};
        const compared = await benchCompareForApi({
          workspace: options.workspace,
          scope: parsed.scope ?? "workspace",
          id: parsed.id ?? (parsed.scope === "agent" ? resolveAgentId(options.workspace, "default") : "workspace"),
          against: parsed.against
        }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => { if (res.headersSent) return null; throw error; });
        if (compared === null) return;
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCH_COMPARISON_CREATED",
          severity: "LOW",
          payload: {
            scope: parsed.scope ?? "workspace",
            id: parsed.id ?? "workspace",
            against: parsed.against ?? "imported"
          }
        });
        emitBenchSse({
          hub: orgSse,
          type: "BENCH_COMPARISON_UPDATED"
        });
        json(res, 200, compared);
        return;
      }

      if (pathname === "/bench/comparison/latest" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        json(res, 200, benchComparisonLatestForApi(options.workspace));
        return;
      }

      if (pathname === "/bench/publish" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (!auth.isAdmin && auth.agentId) {
          json(res, 403, { error: "lease-auth cannot access bench APIs" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as {
              file?: string;
              registryDir?: string;
              registryKeyPath?: string;
              explicitOwnerAck?: boolean;
              approvalRequestId?: string;
              execute?: boolean;
              agentId?: string;
            })
          : {};
        if (parsed.execute) {
          if (!parsed.approvalRequestId) {
            json(res, 400, { error: "approvalRequestId required when execute=true" });
            return;
          }
          const initialAuthority = signingAuthority(["OWNER"]); let authorityRefused = false;
          const beforePublish = () => { try { initialAuthority(); } catch (cause) { authorityRefused = true; throw cause; } };
          const executed = await benchPublishExecuteForApi({
            workspace: options.workspace,
            approvalRequestId: parsed.approvalRequestId
          }, { beforePublish }).catch(error => { if (res.headersSent) return null; throw error; });
          if (executed === null) return;
          beforePublish(); writeStudioAuditEvent({
            workspace: options.workspace,
            auditType: "BENCH_PUBLISHED",
            severity: "MEDIUM",
            payload: {
              approvalRequestId: parsed.approvalRequestId,
              benchId: executed.benchId,
              version: executed.version
            }
          });
          emitBenchSse({
            hub: orgSse,
            type: "BENCH_PUBLISHED"
          });
          try {
            await dispatchIntegrationEventWithAuthority({
              workspace: options.workspace,
              eventName: "BENCH_PUBLISHED",
              agentId: "workspace",
              summary: "Benchmark published",
              details: {
                benchId: executed.benchId,
                version: executed.version,
                targetPath: executed.targetPath
              }
            }, beforePublish);
          } catch (deliveryError) {
            if (res.headersSent) return;
            if (authorityRefused) throw new Error("benchmark published delivery authority refused", { cause: deliveryError });
          }
          if (res.headersSent) return;
          beforePublish(); json(res, 200, executed);
          return;
        }
        const { file, registryDir, registryKeyPath } = parsed;
        if (typeof file !== "string" || typeof registryDir !== "string" || typeof registryKeyPath !== "string" || !file || !registryDir || !registryKeyPath) {
          json(res, 400, { error: "file, registryDir and registryKeyPath required" });
          return;
        }
        const requested = benchPublishRequestForApi({
          workspace: options.workspace, initiator,
          agentId: parsed.agentId ? resolveAgentId(options.workspace, parsed.agentId) : "default",
          file: requestFile(options.workspace, file, "check"),
          registryDir: requestFile(options.workspace, registryDir, "write"),
          registryKeyPath: requestRegistryKey(options.workspace, registryKeyPath),
          explicitOwnerAck: parsed.explicitOwnerAck === true
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCH_PUBLISH_REQUESTED",
          severity: "LOW",
          payload: {
            approvalRequestId: requested.approvalRequestId,
            benchId: requested.benchId
          }
        });
        json(res, 200, requested);
        return;
      }

      if (pathname === "/benchmarks/ingest" && req.method === "POST") {
        if (!requireRouteRoles(["OPERATOR", "OWNER", "AUDITOR"])) {
          return;
        }
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgIdentity = { isAdmin: auth.isAdmin, userId: auth.userId, agentId: auth.agentId }; const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { const current = authenticate(req, orgWorkspace, orgToken); if (!current || current.isAdmin !== orgIdentity.isAdmin || current.userId !== orgIdentity.userId || current.agentId !== orgIdentity.agentId) throw new Error("authenticated authority changed while preparing optional org recompute"); const usersSig = verifyUsersConfigSignature(orgWorkspace); const check = enforceRoleOrAdmin({ access: accessContext(current), requiredAny: ["OPERATOR", "OWNER", "AUDITOR"], usersConfigValid: usersSig.valid || current.sessionAuthSource === "WORKSPACE_ROUTER" }); if (!check.ok) throw new Error(check.error ?? "optional org recompute authority refused"); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { path?: string }) : {};
        if (!parsed.path) {
          json(res, 400, { error: "path is required" });
          return;
        }
        const refusedTrust = requestTrustOverride(parsed);
        if (refusedTrust) {
          json(res, 400, { error: refusedTrust });
          return;
        }
        const imported = ingestBenchmarks(options.workspace, requestFile(options.workspace, parsed.path, "check"), loadTrustContext());
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "BENCHMARK_INGESTED",
          severity: "LOW",
          payload: {
            count: imported.imported.length
          }
        });
        await orgSecondary.run("BENCHMARK_INGESTED");
        json(res, 200, imported);
        return;
      }

      if (pathname === "/benchmarks/list" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const rows = listImportedBenchmarks(options.workspace).map((row) => row.bench);
        json(res, 200, {
          benchmarks: rows
        });
        return;
      }

      if (pathname === "/benchmarks/stats" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const groupBy = url.searchParams.get("groupBy");
        const stats = benchmarkStats({
          workspace: options.workspace,
          groupBy: groupBy === "archetype" || groupBy === "riskTier" || groupBy === "trustLabel" ? groupBy : undefined
        });
        json(res, 200, stats);
        return;
      }

      if (pathname === "/outcomes/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        json(res, 200, outcomesVerifyCli({
          workspace: options.workspace,
          agentId
        }));
        return;
      }

      if (pathname === "/outcomes/report" && req.method === "GET") {
        const roles: UserRole[] = ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"];
        if (!requireRouteRoles(roles)) return;
        const beforePublish = signingAuthority(roles);
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default"), window = url.searchParams.get("window") ?? "14d";
        if (answerEmpty(missingOutcomeContract(options.workspace, agentId))) return;
        const result = await outcomesReportCliAsync({ workspace: options.workspace, agentId, window }, { beforePublish })
          .catch(error => { if (res.headersSent) return null; throw error; });
        if (result) json(res, 200, { ...result, report: JSON.parse(readUtf8(result.jsonPath)) });
        return;
      }

      if (pathname === "/outcomes/history" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const limit = Math.max(1, Number(url.searchParams.get("limit") ?? "20") || 20);
        json(res, 200, {
          agentId,
          rows: listOutcomeHistory(options.workspace, agentId, limit)
        });
        return;
      }

      if (pathname === "/outcomes/fleet" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const window = url.searchParams.get("window") ?? "30d";
        const out = outcomesFleetReportCli({
          workspace: options.workspace,
          window
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/experiments/list" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const list = experimentListCli({
          workspace: options.workspace,
          agentId
        });
        json(res, 200, list);
        return;
      }

      if (pathname === "/experiments/history" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        json(res, 200, {
          agentId,
          rows: listExperimentHistory(options.workspace, agentId)
        });
        return;
      }

      if (pathname === "/experiments/optimizers" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const limit = Math.max(1, Number(url.searchParams.get("limit") ?? "10") || 10);
        const listed = experimentOptimizerListCli({
          workspace: options.workspace,
          agentId,
          limit,
          redacted: true
        });
        json(res, 200, { agentId, rows: listed.runs, problems: listed.problems });
        return;
      }

      if (pathname === "/experiments/optimize" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; rcaSelector?: string; rca?: string }) : {};
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? "default");
        const out = experimentOptimizeCli({
          workspace: options.workspace,
          agentId,
          rcaSelector: parsed.rcaSelector ?? parsed.rca ?? "latest"
        });
        json(res, 200, {
          ...out,
          run: experimentOptimizerShowCli({
            workspace: options.workspace,
            agentId,
            selector: out.run.optimizerRunId,
            redacted: true
          })
        });
        return;
      }

      const optimizerMatch = pathname.match(/^\/experiments\/optimizers\/([^/]+)$/);
      if (optimizerMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const selector = decodeURIComponent(optimizerMatch[1] ?? "");
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        json(res, 200, experimentOptimizerShowCli({
          workspace: options.workspace,
          agentId,
          selector,
          redacted: true
        }));
        return;
      }

      if (pathname === "/experiments/create" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; name?: string; casebookId?: string }) : {};
        if (!parsed.name || !parsed.casebookId) {
          json(res, 400, { error: "name and casebookId are required" });
          return;
        }
        const out = experimentCreateCli({
          workspace: options.workspace,
          agentId: resolveAgentId(options.workspace, parsed.agentId ?? "default"),
          name: parsed.name,
          casebookId: parsed.casebookId
        });
        json(res, 200, out);
        return;
      }

      const experimentBaselineMatch = pathname.match(/^\/experiments\/([^/]+)\/baseline$/);
      if (experimentBaselineMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const experimentId = decodeURIComponent(experimentBaselineMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; config?: string }) : {};
        const config = parsed.config ?? "current";
        const out = experimentSetBaselineCli({
          workspace: options.workspace,
          agentId: resolveAgentId(options.workspace, parsed.agentId ?? "default"),
          experimentId,
          config: config === "current" ? "current" : { path: config }
        });
        json(res, 200, out);
        return;
      }

      const experimentCandidateMatch = pathname.match(/^\/experiments\/([^/]+)\/candidate$/);
      if (experimentCandidateMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const experimentId = decodeURIComponent(experimentCandidateMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; candidateFile?: string }) : {};
        if (!parsed.candidateFile) {
          json(res, 400, { error: "candidateFile is required" });
          return;
        }
        const out = experimentSetCandidateCli({
          workspace: options.workspace,
          agentId: resolveAgentId(options.workspace, parsed.agentId ?? "default"),
          experimentId,
          candidateFile: requestFile(options.workspace, parsed.candidateFile, "content")
        });
        json(res, 200, out);
        return;
      }

      const experimentRunMatch = pathname.match(/^\/experiments\/([^/]+)\/run$/);
      if (experimentRunMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) return;
        const experimentId = decodeURIComponent(experimentRunMatch[1] ?? ""), body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        if (body) {
          try { assertNoDuplicateJsonKeys(body); } catch { json(res, 400, {error: "Invalid or duplicate experiment run field."}); return; }
        }
        const parsed = (body ? JSON.parse(body) : {}) as { agentId?: unknown; mode?: unknown; candidateWindow?: unknown; candidateAgentId?: unknown; executeTrials?: { providerId?: unknown; model?: unknown; maxSteps?: unknown; limits?: unknown } } | null;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) { json(res, 400, { error: "request body must be a JSON object" }); return; }
        if (Object.hasOwn(parsed, "resumeKey") || (parsed.executeTrials && typeof parsed.executeTrials === "object" && Object.hasOwn(parsed.executeTrials, "resumeKey"))) {
          await runCoordinatedStudioTrial({ req, res, workspace: options.workspace, origins: traceAdmission.origins(), experimentId, body: parsed });
          return;
        }
        if (parsed.agentId !== undefined && typeof parsed.agentId !== "string") { json(res, 400, { error: "agentId must be a string" }); return; }
        const trials = parsed.executeTrials; if (trials !== undefined && (typeof trials !== "object" || trials === null || typeof trials.providerId !== "string" || (trials.model !== undefined && typeof trials.model !== "string") || (trials.maxSteps !== undefined && typeof trials.maxSteps !== "number") || (trials.limits !== undefined && (typeof trials.limits !== "object" || trials.limits === null)))) { json(res, 400, { error: "executeTrials must name a providerId (GAP-WP04); the runner validates model, steps and limits" }); return; }
        if (trials === undefined && (typeof parsed.candidateWindow !== "string" || !parsed.candidateWindow.trim())) { json(res, 400, { error: "candidateWindow is required" }); return; }
        if (parsed.candidateAgentId !== undefined && (typeof parsed.candidateAgentId !== "string" || !parsed.candidateAgentId.trim())) { json(res, 400, { error: "candidateAgentId must be a non-empty string" }); return; } // The runner validates mode, window and candidate agent before any casebook work (ExperimentInputError).
        // Executed trials call providers and workspace tools: refused while Studio is read-only, and under a plan that requires a principal they run on the requester's lease (the admin token names no user), never the Studio process's OS user.
        const runAgentId = resolveAgentId(options.workspace, parsed.agentId ?? "default"); let trialLease: { leaseToken?: string } = {}; if (trials !== undefined) { if (requiresReadOnlyMode(options.workspace)) { json(res, 403, { error: "users signature invalid; write operations blocked" }); return; } try { trialLease = runLease({ workspace: options.workspace, agentId: runAgentId, model: (trials.model ?? trials.providerId) as string, tools: "workspace", principalKey: auth.isAdmin ? null : `${auth.sessionAuthSource ?? "LOCAL_USER"}:${auth.userId}` }); } catch (error) { if (!(error instanceof LeasePrincipalRefused)) throw error; json(res, 409, { error: `${error.message}. Sign in as an active workspace user.`, code: error.code }); return; } }
        const out = await experimentRunCliAsync({ workspace: options.workspace, agentId: runAgentId,
          experimentId, mode: (parsed.mode ?? "sandbox") as "supervise" | "sandbox", candidateWindow: parsed.candidateWindow as string | undefined, candidateAgentId: parsed.candidateAgentId,
          ...(trials === undefined ? {} : { executeTrials: { providerId: trials.providerId as string, ...trialLease, ...(trials.model === undefined ? {} : { model: trials.model as string }), ...(trials.maxSteps === undefined ? {} : { maxSteps: trials.maxSteps as number }), ...(trials.limits === undefined ? {} : { limits: trials.limits as Record<string, number> }) } }) }, { beforePublish: signingAuthority(["OWNER", "OPERATOR"]) }).catch(error => {
          if (res.headersSent) return null;
          if (error instanceof ExperimentInputError) { json(res, 400, { error: error.message, code: error.code }); return null; }
          if (respondReportSigningError(error, (status, result) => json(res, status, result))) return null; throw error;
        });
        if (out) json(res, 200, out); return;
      }

      const experimentAnalyzeMatch = pathname.match(/^\/experiments\/([^/]+)\/analyze$/);
      if (experimentAnalyzeMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const experimentId = decodeURIComponent(experimentAnalyzeMatch[1] ?? "");
        const agentId = resolveAgentId(options.workspace, url.searchParams.get("agentId") ?? "default");
        const out = experimentAnalyzeCli({
          workspace: options.workspace,
          agentId,
          experimentId
        });
        json(res, 200, out);
        return;
      }

      const experimentGateMatch = pathname.match(/^\/experiments\/([^/]+)\/gate$/);
      if (experimentGateMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const experimentId = decodeURIComponent(experimentGateMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; policyPath?: string }) : {};
        if (!parsed.policyPath) {
          json(res, 400, { error: "policyPath is required" });
          return;
        }
        const out = experimentGateCli({
          workspace: options.workspace,
          agentId: resolveAgentId(options.workspace, parsed.agentId ?? "default"),
          experimentId,
          policyPath: requestFile(options.workspace, parsed.policyPath, "check")
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/compliance/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, { ...verifyComplianceMapsSignature(options.workspace), ...complianceChoices() });
        return;
      }

      if (pathname === "/compliance/report" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const selected = complianceQuery(url.searchParams, "agent");
        if (!selected.ok) { json(res, 400, { error: selected.error }); return; }
        const report = generateComplianceReport({ workspace: options.workspace, ...selected.data,
          agentId: resolveAgentId(options.workspace, selected.data.agentId ?? "default") });

        json(res, 200, report);
        return;
      }

      if (pathname === "/compliance/fleet" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const selected = complianceQuery(url.searchParams, "fleet");
        if (!selected.ok) { json(res, 400, { error: selected.error }); return; }
        const report = complianceFleetReportCli({ workspace: options.workspace, ...selected.data });

        json(res, 200, report);
        return;
      }

      if (pathname === "/federation/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          federationSignature: federateVerifyCli(options.workspace),
          peers: federatePeerListCli(options.workspace)
        });
        return;
      }

      if (pathname === "/federation/export" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { out?: string }) : {};
        const out = federateExportCli({
          workspace: options.workspace,
          outFile: requestFile(options.workspace, parsed.out ?? ".amc/federation/outbox/latest.amcfed", "write")
        });
        json(res, 200, out);
        return;
      }

      if (pathname === "/federation/import" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const orgSecondary = captureStudioOrgSecondary(options.workspace, currentOrgRunActor(req, options.workspace, () => options.token, auth), emitOrgEvent);
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { path?: string }) : {};
        if (!parsed.path) {
          json(res, 400, { error: "path is required" });
          return;
        }
        const out = federateImportCli({
          workspace: options.workspace,
          bundleFile: requestFile(options.workspace, parsed.path, "check")
        });
        await orgSecondary.run("FEDERATION_IMPORTED");
        json(res, 200, out);
        return;
      }

      if (pathname === "/integrations/status" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const { sendChannelStatus } = await import("./sendChannelTest.js");
        await sendChannelStatus(options.workspace, res, json);
        return;
      }

      if (pathname === "/integrations/test" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) return;
        res.setHeader("cache-control", "no-store");
        const { sendChannelTest } = await import("./sendChannelTest.js");
        await sendChannelTest({ req, res, workspace: options.workspace, json,
          read: () => readBody(req, options.maxRequestBytes ?? 1_048_576),
          current: () => authenticate(req, options.workspace, options.token),
          authority: assurancePublication(["OWNER"], true, true).beforePublish });
        return;
      }

      if (pathname === "/integrations/dispatch" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER", "OPERATOR"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { eventName?: string; agentId?: string; summary?: string; details?: Record<string, unknown> })
          : {};
        if (!parsed.eventName || !parsed.agentId) {
          json(res, 400, { error: "eventName and agentId are required" });
          return;
        }
        const out = await dispatchIntegrationEventWithAuthority({
          workspace: options.workspace,
          eventName: parsed.eventName,
          agentId: parsed.agentId,
          summary: parsed.summary ?? `AMC integration dispatch for ${parsed.eventName}`,
          details: parsed.details
        }, signingAuthority(["OWNER", "OPERATOR"])).catch(error => { if (res.headersSent) return null; throw error; });
        if (out !== null) json(res, 200, out);
        return;
      }

      if (pathname === "/integrations/verify-receipt" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { eventId?: string }) : {};
        if (!parsed.eventId) {
          json(res, 400, { error: "eventId is required" });
          return;
        }
        json(res, 200, verifyOpsReceiptForEvent({
          workspace: options.workspace,
          eventId: parsed.eventId
        }));
        return;
      }

      if (pathname === "/transparency/tail" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const count = Math.max(1, Number(url.searchParams.get("n") ?? "100") || 100);
        json(res, 200, {
          entries: tailTransparencyEntries(options.workspace, count)
        });
        return;
      }

      if (pathname === "/transparency/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, verifyTransparencyLog(options.workspace));
        return;
      }

      if (pathname === "/transparency/merkle/verify" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, verifyTransparencyMerkle(options.workspace));
        return;
      }

      if (pathname === "/transparency/merkle/root" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          current: currentTransparencyMerkleRoot(options.workspace),
          history: listTransparencyMerkleRoots(options.workspace, 20)
        });
        return;
      }

      if (pathname === "/transparency/merkle/prove" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { entryHash?: string }) : {};
        if (!parsed.entryHash) {
          json(res, 400, { error: "entryHash is required" });
          return;
        }
        const out = await exportTransparencyProofBundleAsync({
          workspace: options.workspace,
          entryHash: parsed.entryHash,
          outFile: `.amc/transparency/proofs/${parsed.entryHash}.amcproof`
        }, { beforePublish: signingAuthority(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]) });
        json(res, 200, out);
        return;
      }

      if (pathname === "/transparency/merkle/verify-proof" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { file?: string }) : {};
        if (!parsed.file) {
          json(res, 400, { error: "file is required" });
          return;
        }
        // P0-51: the server operator's trust context decides; a request cannot add pins or allow flags.
        const refused = requestTrustOverride(parsed);
        if (refused) {
          json(res, 400, { error: refused });
          return;
        }
        json(res, 200, verifyWorkspaceProofBundle(options.workspace, parsed.file, loadTrustContext()));
        return;
      }

      if (pathname === "/transparency/raw" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const count = Math.max(1, Number(url.searchParams.get("n") ?? "100") || 100);
        const sealPath = join(options.workspace, ".amc", "transparency", "log.seal.json");
        const sigPath = join(options.workspace, ".amc", "transparency", "log.seal.sig");
        const seal = pathExists(sealPath) ? JSON.parse(readUtf8(sealPath)) : null;
        const sig = pathExists(sigPath) ? JSON.parse(readUtf8(sigPath)) : null;
        const auditorPub = getPublicKeyHistory(options.workspace, "auditor")[0] ?? null;
        json(res, 200, {
          entries: tailTransparencyEntries(options.workspace, count),
          seal,
          sig,
          auditorPub
        });
        return;
      }

      if (pathname === "/plugins/installed" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const listed = listInstalledPlugins(options.workspace);
        const loaded = loadInstalledPluginAssets(options.workspace);
        if (!loaded.integrity.ok) {
          const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgIdentity = { isAdmin: auth.isAdmin, userId: auth.userId, agentId: auth.agentId }; await captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); const current = authenticate(req, orgWorkspace, orgToken); if (!current || current.isAdmin !== orgIdentity.isAdmin || current.userId !== orgIdentity.userId || current.agentId !== orgIdentity.agentId) throw new Error("authenticated authority changed while preparing optional org recompute"); const usersSig = verifyUsersConfigSignature(orgWorkspace); const check = enforceRoleOrAdmin({ access: accessContext(current), requiredAny: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"], usersConfigValid: usersSig.valid || current.sessionAuthSource === "WORKSPACE_ROUTER" }); if (!check.ok) throw new Error(check.error ?? "optional org recompute authority refused"); }, emitOrgEvent).run("PLUGIN_INTEGRITY_BROKEN");
        }
        json(res, 200, {
          ...listed,
          loader: {
            ok: loaded.ok,
            integrity: loaded.integrity,
            statuses: loaded.statuses
          }
        });
        return;
      }

      if (pathname === "/plugins/registries" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          config: loadPluginRegistriesConfig(options.workspace),
          signature: verifyPluginRegistriesConfig(options.workspace)
        });
        return;
      }

      if (pathname === "/plugins/registries/apply" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        if (!vaultStatus(options.workspace).unlocked) {
          json(res, 409, { error: "vault is locked" });
          return;
        }
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { config?: unknown }) : {};
        if (!parsed.config || typeof parsed.config !== "object") {
          json(res, 400, { error: "config object is required" });
          return;
        }
        const saved = savePluginRegistriesConfig(options.workspace, parsed.config as Parameters<typeof savePluginRegistriesConfig>[1]);
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PLUGIN_REGISTRIES_UPDATED",
          severity: "LOW",
          payload: {
            feature: "plugins.registries",
            path: saved.path
          }
        });
        json(res, 200, {
          path: saved.path,
          sigPath: saved.sigPath
        });
        return;
      }

      if (pathname === "/plugins/registry/browse" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const registryId = url.searchParams.get("id");
        const query = url.searchParams.get("query") ?? undefined;
        if (!registryId) {
          json(res, 400, { error: "registry id is required" });
          return;
        }
        const browsed = await browsePluginRegistryForWorkspace({
          workspace: options.workspace,
          registryId,
          query
        });
        json(res, 200, browsed);
        return;
      }

      if (pathname === "/plugins/install" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = humanAuditAuthority(["OWNER"]); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; registryId?: string; pluginRef?: string }) : {};
        if (!parsed.registryId || !parsed.pluginRef) {
          json(res, 400, { error: "registryId and pluginRef are required" });
          return;
        }
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? "default");
        const requested = await requestPluginInstall({
          workspace: options.workspace, initiator,
          agentId,
          registryId: parsed.registryId,
          pluginRef: parsed.pluginRef,
          action: "install"
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PLUGIN_INSTALL_REQUESTED",
          severity: "LOW",
          agentId,
          payload: {
            pluginId: requested.pluginId,
            version: requested.version,
            approvalRequestId: requested.approvalRequestId
          }
        });
        await orgSecondary.run("PLUGIN_INSTALL_REQUESTED", orgNodeIdsForAgent(agentId));
        json(res, 200, requested);
        return;
      }

      if (pathname === "/plugins/upgrade" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = humanAuditAuthority(["OWNER"]); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body
          ? (JSON.parse(body) as { agentId?: string; registryId?: string; pluginId?: string; to?: string })
          : {};
        if (!parsed.registryId || !parsed.pluginId) {
          json(res, 400, { error: "registryId and pluginId are required" });
          return;
        }
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? "default");
        const requested = await requestPluginInstall({
          workspace: options.workspace, initiator,
          agentId,
          registryId: parsed.registryId,
          pluginRef: `${parsed.pluginId}@${parsed.to ?? "latest"}`,
          action: "upgrade"
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PLUGIN_INSTALL_REQUESTED",
          severity: "LOW",
          agentId,
          payload: {
            action: "upgrade",
            pluginId: requested.pluginId,
            version: requested.version,
            approvalRequestId: requested.approvalRequestId
          }
        });
        await orgSecondary.run("PLUGIN_INSTALL_REQUESTED", orgNodeIdsForAgent(agentId));
        json(res, 200, requested);
        return;
      }

      if (pathname === "/plugins/remove" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = humanAuditAuthority(["OWNER"]); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string; pluginId?: string }) : {};
        if (!parsed.pluginId) {
          json(res, 400, { error: "pluginId is required" });
          return;
        }
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? "default");
        const requested = requestPluginRemove({
          workspace: options.workspace, initiator,
          agentId,
          pluginId: parsed.pluginId
        });
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "PLUGIN_INSTALL_REQUESTED",
          severity: "LOW",
          agentId,
          payload: {
            action: "remove",
            pluginId: requested.pluginId,
            version: requested.version,
            approvalRequestId: requested.approvalRequestId
          }
        });
        await orgSecondary.run("PLUGIN_INSTALL_REQUESTED", orgNodeIdsForAgent(agentId));
        json(res, 200, requested);
        return;
      }

      const pluginApprovalMatch = pathname.match(/^\/plugins\/approvals\/([^/]+)$/);
      if (pluginApprovalMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const approvalRequestId = decodeURIComponent(pluginApprovalMatch[1] ?? "");
        const pending = pendingPluginRequest({
          workspace: options.workspace,
          approvalRequestId
        });
        const picked = pickAgentApproval(options.workspace, approvalRequestId);
        json(res, 200, {
          pending,
          approvalRequest: picked?.approval ?? null,
          approvalDecisions: picked ? listApprovalDecisions({
            workspace: options.workspace,
            agentId: picked.agentId,
            approvalRequestId,
            includeUncounted: true
          }) : []
        });
        return;
      }

      if (pathname === "/plugins/execute" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        if (!vaultStatus(options.workspace).unlocked) {
          json(res, 409, { error: "vault is locked" });
          return;
        }
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = humanAuditAuthority(["OWNER"], true); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { approvalRequestId?: string }) : {};
        if (!parsed.approvalRequestId) {
          json(res, 400, { error: "approvalRequestId is required" });
          return;
        }
        const executed = executePluginRequest({
          workspace: options.workspace,
          approvalRequestId: parsed.approvalRequestId
        });
        const switched = executed.action === "off" || executed.action === "on";
        const eventType = executed.action === "install" ? "PLUGIN_INSTALLED" : executed.action === "upgrade" ? "PLUGIN_UPGRADED" : "PLUGIN_REMOVED";
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: switched ? "ADDON_DECIDED" : eventType,
          severity: "LOW",
          payload: {
            ...(switched && { kind: "amc-addon", decision: executed.action, user: initiator, approvalRequestId: parsed.approvalRequestId }),
            pluginId: executed.pluginId,
            version: executed.version,
            transparencyHash: executed.transparencyHash
          }
        });
        const currentAgent = resolveAgentId(options.workspace);
        if (!switched) await orgSecondary.run(eventType, orgNodeIdsForAgent(currentAgent));
        const snapshotStatus = await refreshConsole(); if (snapshotStatus === null) return;
        json(res, 200, { ...executed, ...snapshotStatus });
        return;
      }

      if (pathname === "/policy-packs/list" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        json(res, 200, {
          packs: policyPackListCli()
        });
        return;
      }

      if (pathname === "/industry-packs/access" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const { getIndustryPackEntitlement } = await import("../domains/industryPackEntitlement.js");
        json(res, 200, {
          entitlement: getIndustryPackEntitlement(options.workspace), entitlementNote: ENTITLEMENT_NOTE
        });
        return;
      }

      if (pathname === "/industry-packs/checkout" && (req.method === "GET" || req.method === "POST")) {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        // Industry Packs are free: there is no checkout, and the route answers so for clients that still call it.
        const { getIndustryPackEntitlement } = await import("../domains/industryPackEntitlement.js");
        json(res, 200, { checkoutUrl: null, entitlement: getIndustryPackEntitlement(options.workspace), entitlementNote: ENTITLEMENT_NOTE });
        return;
      }

      if (pathname === "/industry-packs/activate" && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        const { licenseKey, expiresAt } = await readLicenseRequest(req, options.maxRequestBytes);
        if (!licenseKey || expiresAt) {
          json(res, 400, { error: licenseKey ? "expiresAt is not accepted: the expiry is the one the issuer signed into the licence" : "licenseKey is required" });
          return;
        }
        const { activateIndustryPackAccess } = await import("../domains/industryPackEntitlement.js");
        let recorded: ReturnType<typeof activateIndustryPackAccess>;
        // Not configured, unpinned, expired or forged: the reason goes back to the caller, nothing is stored.
        try { recorded = activateIndustryPackAccess({ workspace: options.workspace, licenseKey }); }
        catch (error) { json(res, 422, { error: error instanceof Error ? error.message : String(error), entitlementNote: ENTITLEMENT_NOTE }); return; }
        const { licence, ...entitlement } = recorded;
        // The audit row describes the legacy licence that was recorded; access was free before and after it.
        writeStudioAuditEvent({
          workspace: options.workspace,
          auditType: "INDUSTRY_PACKS_ACTIVATED",
          severity: "LOW",
          payload: {
            planId: licence.planId,
            licenseStatus: licence.status,
            expiresAt: licence.expiresAt,
            subscriptionId: licence.subscriptionId
          }
        });
        json(res, 200, { entitlement, licence, entitlementNote: ENTITLEMENT_NOTE });
        return;
      }

      if (pathname === "/industry-packs/license/verify" && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const { licenseKey } = await readLicenseRequest(req, options.maxRequestBytes);
        if (!licenseKey) { json(res, 400, { error: "licenseKey is required" }); return; }
        const { verifyPinnedIndustryPackLicense } = await import("../domains/industryPackEntitlement.js");
        const verification = verifyPinnedIndustryPackLicense(licenseKey, loadTrustContext());
        json(res, verification.valid ? 200 : 422, { ...verification, entitlementNote: ENTITLEMENT_NOTE });
        return;
      }

      if (pathname === "/industry-packs/list" && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const { listIndustryPacks } = await import("../domains/industryPacks.js");
        const { getIndustryPackEntitlement, toIndustryPackCatalogItem } = await import("../domains/industryPackEntitlement.js");
        const { parseStation } = await import("../domains/stations.js");
        const stationParam = url.searchParams.get("station");
        let station: string | null = null;
        try {
          station = stationParam === null ? null : parseStation(stationParam);
        } catch {
          json(res, 400, { error: `unknown station: ${stationParam}` });
          return;
        }
        const entitlement = getIndustryPackEntitlement(options.workspace);
        json(res, 200, {
          entitlement, entitlementNote: ENTITLEMENT_NOTE,
          packs: listIndustryPacks().filter((pack) => station === null || pack.stationId === station)
            .map((pack) => toIndustryPackCatalogItem(pack))
        });
        return;
      }

      const industryPackTestMatch = pathname.match(/^\/industry-packs\/([^/]+)\/test$/);
      if (industryPackTestMatch && req.method === "POST") {
        const roles: UserRole[] = ["OPERATOR", "OWNER"];
        if (!requireRoles({ auth, res, workspace: options.workspace, roles })) return; // requireRoles directly: requireRouteRoles calls are an inventory pinned by studioRouteRoleContextParity.
        const { getPackById } = await import("../domains/industryPacks.js");
        const { industryPackTestInputSchema, runIndustryPackTests } = await import("../domains/industryPackExecution.js");
        const pack = getPackById(decodeURIComponent(industryPackTestMatch[1] ?? ""));
        if (!pack) { json(res, 404, { error: "industry pack not found" }); return; }
        let body: unknown;
        try { body = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576)); }
        catch { json(res, 400, { error: "Request body must be JSON." }); return; }
        const input = industryPackTestInputSchema.safeParse(body);
        if (!input.success) { json(res, 400, { error: "Provide an AMC agentId and optionally executedAttempts (1 or 25)." }); return; }
        let reportAuthority: (() => void) | undefined;
        const result = await runIndustryPackTests(pack, { workspace: options.workspace, ...input.data },
          { beforePublish: () => { (reportAuthority ??= captureReportSigningAuthority(options.workspace, signingAuthority(roles)))(); } })
          .catch(error => { if (res.headersSent || respondReportSigningError(error, (status, value) => json(res, status, value))) return null; throw error; });
        if (result !== null) json(res, 200, result);
        return;
      }

      // The console questionnaire keeps the signed-in person's last self-assessment.
      const industryPackScoreMatch = pathname.match(/^\/industry-packs\/([^/]+)\/score$/);
      if (industryPackScoreMatch && req.method === "POST") {
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] })) {
          return;
        }
        const { getPackById } = await import("../domains/industryPacks.js");
        const { industryPackClaim } = await import("../claims/claimEligibilityService.js");
        const { claimFields } = await import("../claims/eligibility/index.js");
        const pack = getPackById(decodeURIComponent(industryPackScoreMatch[1] ?? ""));
        if (!pack) {
          json(res, 404, { error: "industry pack not found" });
          return;
        }
        let responses: unknown;
        try {
          responses = (JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576) || "{}") as { responses?: unknown }).responses;
        } catch {
          json(res, 400, { error: "Request body must be JSON." });
          return;
        }
        const ids = new Set(pack.questions.map((question) => question.id));
        if (typeof responses !== "object" || responses === null || Array.isArray(responses)
          || Object.entries(responses).some(([id, level]) => !ids.has(id) || !Number.isInteger(level) || (level as number) < 1 || (level as number) > 5)) {
          json(res, 400, { error: "responses must map this pack's question ids to levels 1-5" });
          return;
        }
        const answers = responses as Record<string, number>;
        const { result, claim } = industryPackClaim(pack, answers);
        if (auth?.userId) {
          const { saveConsoleResponses } = await import("../domains/packResponses.js");
          saveConsoleResponses(options.workspace, auth.userId, pack.id, answers);
        }
        json(res, 200, { ...result, ...claimFields(claim) });
        return;
      }

      const industryPackMatch = pathname.match(/^\/industry-packs\/([^/]+)$/);
      if (industryPackMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const { getPackById } = await import("../domains/industryPacks.js");
        const { getIndustryPackEntitlement } = await import("../domains/industryPackEntitlement.js");
        const entitlement = getIndustryPackEntitlement(options.workspace);
        const packId = decodeURIComponent(industryPackMatch[1] ?? "");
        const pack = getPackById(packId);
        if (!pack) {
          json(res, 404, { error: "industry pack not found" });
          return;
        }
        const { loadConsoleResponses } = await import("../domains/packResponses.js");
        json(res, 200, { pack, entitlement, entitlementNote: ENTITLEMENT_NOTE,
          savedResponses: auth?.userId ? loadConsoleResponses(options.workspace, auth.userId, pack.id) : null });
        return;
      }

      const policyPackMatch = pathname.match(/^\/policy-packs\/([^/]+)$/);
      if (policyPackMatch && req.method === "GET") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const packId = decodeURIComponent(policyPackMatch[1] ?? "");
        json(res, 200, {
          pack: policyPackDescribeCli(packId)
        });
        return;
      }

      const policyPackDiffMatch = pathname.match(/^\/policy-packs\/([^/]+)\/diff$/);
      if (policyPackDiffMatch && req.method === "POST") {
        if (!requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])) {
          return;
        }
        const packId = decodeURIComponent(policyPackDiffMatch[1] ?? "");
        const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string }) : {};
        const agentId = resolveAgentId(options.workspace, parsed.agentId ?? url.searchParams.get("agentId") ?? "default");
        json(res, 200, {
          packId,
          diff: policyPackDiffCli({
            workspace: options.workspace,
            agentId,
            packId
          })
        });
        return;
      }

      const policyPackApplyMatch = pathname.match(/^\/policy-packs\/([^/]+)\/apply$/);
      if (policyPackApplyMatch && req.method === "POST") {
        if (!requireRouteRoles(["OWNER"])) {
          return;
        }
        if (requiresReadOnlyMode(options.workspace)) {
          json(res, 403, { error: "users config signature invalid: read-only mode active" });
          return;
        }
        const packId = decodeURIComponent(policyPackApplyMatch[1] ?? "");
        const orgWorkspace = resolve(options.workspace), orgToken = options.token, orgActor = humanAuditAuthority(["OWNER"]); const orgSecondary = captureStudioOrgSecondary(orgWorkspace, () => { if (resolve(options.workspace) !== orgWorkspace || options.token !== orgToken) throw new Error("original Studio workspace or token changed while preparing optional org recompute"); orgActor(); }, emitOrgEvent); const body = await readBody(req, options.maxRequestBytes ?? 1_048_576);
        const parsed = body ? (JSON.parse(body) as { agentId?: string }) : {};
        const owner = signingAuthority(["OWNER"]);
        const applied = await policyPackApplyCliAsync({
          workspace: options.workspace,
          agentId: resolveAgentId(options.workspace, parsed.agentId ?? "default"),
          packId
        }, { beforePublish() { owner(); if (requiresReadOnlyMode(options.workspace)) {
          if (!res.headersSent) json(res, 403, { error: "users config signature invalid: read-only mode active" });
          throw new Error("policy-pack current caller is in read-only mode");
        } } }).catch(error => { if (res.headersSent || respondReportSigningError(error, (status, body) => json(res, status, body))) return null; throw error; });
        if (applied === null) return;
        await writeStudioAuditEventAsync({
          workspace: options.workspace,
          auditType: "HUMAN_POLICY_PACK_APPLY",
          severity: "LOW",
          agentId: applied.agentId,
          payload: {
            packId: applied.packId,
            transparencyHash: applied.transparencyHash
          }
        }, humanAuditAuthority(["OWNER"]));
        emitOrgEvent("HOUSE_RULES_CHANGED");
        await orgSecondary.run("POLICY_PACK_APPLIED", orgNodeIdsForAgent(applied.agentId));
        const snapshotStatus = await refreshConsole(); if (snapshotStatus === null) return;
        json(res, 200, { applied, ...snapshotStatus });
        return;
      }

      const reportMdMatch = pathname.match(/^\/runs\/([^/]+)\/report\.md$/);
      if (reportMdMatch && req.method === "GET") {
        const runId = decodeURIComponent(reportMdMatch[1] ?? "");
        const report = loadRunReport(options.workspace, runId);
        if (!auth.isAdmin && auth.agentId && report.agentId !== auth.agentId) {
          json(res, 403, { error: "scope does not include this agent" });
          return;
        }
        res.statusCode = 200;
        res.setHeader("content-type", "text/markdown; charset=utf-8");
        res.end(generateReport(report, "md") as string);
        return;
      }

      if (pathname === "/onboarding/status" && req.method === "GET") {
        const result = onboardingStatusForApi({
          workspace: options.workspace,
          requestedAgentId: url.searchParams.get("agentId"),
          authAgentId: auth.agentId,
          isAdmin: auth.isAdmin
        });
        json(res, result.status, result.body);
        return;
      }

      if (pathname === "/onboarding/run" && method === "POST") {
        if (options.routerSecret !== undefined) { json(res, 404, { error: HOST_MODE_SCORE_REFUSAL }); return; }
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: [...CLI_BRIDGE_ROLES] })) return;
        const result = await onboardingRunForApi({
          workspace: options.workspace,
          authAgentId: auth.agentId
        });
        json(res, result.status, result.body);
        return;
      }

      // The console's full score names its agent; a fixed argv, not the CLI bridge.
      const fullScoreMatch = pathname.match(/^\/agents\/([^/]+)\/full-score$/);
      if (fullScoreMatch && method === "POST") {
        if (options.routerSecret !== undefined) { json(res, 404, { error: HOST_MODE_SCORE_REFUSAL }); return; }
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: ["OWNER", "OPERATOR"] })) return;
        const result = await fullScoreForApi(options.workspace, fullScoreMatch[1] ?? ""); json(res, result.status, result.body); return;
      }

      /* ════════════════════════════════════════════════
         CLI BRIDGE — caller-supplied CLI commands; ./cliBridge.ts decides what each caller may run
         ════════════════════════════════════════════════ */
      // One gate for the four routes. AUTHORISED, not merely authenticated: see ./cliBridge.ts for why an AGENT must never
      // reach here. The admin token or an OWNER gets the full bridge; an OPERATOR gets the read-only allow list.
      if (["POST /cli/exec", "POST /cli/batch", "GET /cli/commands", "POST /cli/validate"].includes(`${method} ${pathname}`)) {
        if (!requireRoles({ auth, res, workspace: options.workspace, roles: [...CLI_BRIDGE_ROLES] })) return;
        const access: CliBridgeAccess = auth.isAdmin || hasAnyRole([...auth.roles], ["OWNER"]) ? "full" : "restricted";
        if (method === "GET") { json(res, 200, { commands: await cliBridgeList(options.workspace, access) }); return; }
        const parsed: unknown = JSON.parse(await readBody(req, options.maxRequestBytes ?? 1_048_576));
        const refusal = pathname === "/cli/batch" ? cliBatchRefusal(parsed, access) : cliExecRefusal(parsed, access);
        if (pathname === "/cli/validate") { json(res, 200, { valid: !refusal, error: refusal?.error ?? null, status: refusal?.status ?? 200 }); return; }
        if (refusal) { json(res, refusal.status, { ok: false, error: refusal.error }); return; }
        const result = pathname === "/cli/exec" ? await cliBridgeExec(options.workspace, parsed as CliExecRequest, access)
          : await cliBridgeBatch(options.workspace, parsed as CliBatchRequest, access);
        json(res, result.ok ? 200 : 422, result);
        return;
      }

      json(res, 404, { error: "not found" });
    } catch (error) {
      if (res.headersSent) { if (!res.writableEnded) { console.error("[studio] %s %s ended early:", req.method, (req.url ?? "").split("?")[0], error); res.destroy(); } return; }
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("PAYLOAD_TOO_LARGE")) {
        json(res, 413, { error: "payload too large" });
        return;
      }
      if (error instanceof SyntaxError) {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      const intentRefusal = error instanceof ApprovalRequestContinuationError ? error.primaryCause : error;
      if (intentRefusal instanceof StudioToolhubIntentAuthorityError) { json(res, intentRefusal.status, { error: intentRefusal.message }); return; }
      if (respondUsersMutationError(req, error, (status, body) => json(res, status, body))) return;
      if (error instanceof TransformPublicationError) { if (!res.headersSent) json(res, 409, { error: error.message, code: error.code, publishedPaths: error.publishedPaths, attemptedPhase: error.attemptedPhase, knownTransparencyHash: error.knownTransparencyHash }); return; }
      const refusal = studioInputError(url.pathname, error) ?? studioSetupError(error);
      if (refusal) { json(res, refusal.status, refusal.body); return; }
      if (isVaultLockedError(error)) { json(res, 423, { error: "The vault is locked. Unlock it, then try again.", code: "VAULT_LOCKED" }); return; }
      console.error("[studio] %s %s failed:", req.method, (req.url ?? "").split("?")[0], error); json(res, 500, { error: "internal server error" });
    } finally {
      // A disconnected client may still have a tool or a signer writing evidence.
      if (--inFlightRequests === 0) handlersFinished?.();
    }
  });

  const unfollowHouse = followHouse(options.workspace, type => { if (orgSse.size()) emitOrgEvent(type); });
  server.once("close", unfollowHouse);
  server.on("connection", (socket: Socket) => {
    openSockets.add(socket);
    socket.on("close", () => {
      openSockets.delete(socket);
    });
    if (shuttingDown) {
      socket.end();
    }
  });
  let schedulerTimer: NodeJS.Timeout | undefined, shutdown: Promise<void> | undefined;
  let started = false;
  const stop = async () => {
    shuttingDown = true; clearInterval(schedulerTimer); await Promise.allSettled([endNightTests(), ...forecastSchedulerWork, ...integrationQueueWork, ...outcomeOrgWork.snapshot()]);
    let nativeCleanupError: unknown;
    if (started) await endSignIns(options.workspace);
    try { await nativeTaskService?.close(); } catch (error) { nativeCleanupError = error; }
    for (const socket of openSockets) {
      socket.setKeepAlive(false);
    }
    await new Promise<void>((resolvePromise) => {
      unfollowHouse();
      orgSse.close();
      const forceCloseTimer = setTimeout(() => {
        for (const socket of openSockets) {
          socket.destroy();
        }
        resolvePromise();
      }, 8_000);
      server.close(() => {
        clearTimeout(forceCloseTimer);
        resolvePromise();
      });
    });
    const settled = inFlightRequests === 0 ? Promise.resolve() : new Promise<void>(done => { handlersFinished = done; });
    const release = settled.then(async () => {
      while (outcomeOrgWork.hasPending()) await outcomeOrgWork.waitCurrent();
      writeOpenAuditCounts();
      if (started) closeScoreSessionStores(options.workspace);
      toolhub?.close();
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([release, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Workspace writers are still running. Leave the workspace in place.")), 2_000);
      })]);
    } finally { if (timer) clearTimeout(timer); }

    if (nativeCleanupError) throw nativeCleanupError;
  };
  // A rejected start never joins the host's registry. Finish teardown before it
  // can retry or archive, and only admit scheduled writes after a successful bind.
  try {
    await listenWithTimeouts(server, options.port, options.host, { requestTimeout: 120_000 }); // LIVE-RUNTIME-12
    const address = server.address();
    const host = typeof address === "object" && address ? address.address : options.host;
    const port = typeof address === "object" && address ? address.port : options.port;
    if (!recoveryHead && !options.routerSecret) endThisComputerSessions(options.workspace);
    if (!recoveryHead) setupOwner = firstOwnerSetup({ workspace: options.workspace, address: host, port,
      ...firstOwnerChannel(options),
      allowed: () => !shuttingDown && options.routerSecret === undefined && !options.trustedProxyHops &&
        !options.trustedProxyCidrs?.length && !loadLanMode(options.workspace).enabled && !requiresReadOnlyMode(options.workspace) });
    if (!recoveryHead) {
      drainIntegrationQueue();
      schedulerTimer = setInterval(scheduledWork, 60_000);
      server.once("close", scheduleRecordCheck(options.workspace));
      watchByTheClock(server, options.workspace, () => !shuttingDown && !requiresReadOnlyMode(options.workspace));
      server.once("close", watchRecords(options.workspace, orgSse));
    }
    started = true;
    return { server, host, port, url: `http://${host}:${port}`, close: () => shutdown ??= stop() };
  } catch (error) {
    try { await stop(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Studio startup and cleanup failed"); }
    throw error;
  }
}
