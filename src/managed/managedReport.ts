/**
 * HP-22: what `amc managed show` prints and what the console's "Organisation floor" panel will render: the floor's state,
 * and per setting the organisation's value, the workspace's own value where it has one, and whether the floor clamps it.
 * Read-only.
 */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { managedLabel } from "./managedFloor.js";
import { MANAGED_DIR } from "./managedPaths.js";
import { HONEST_WORKSPACE_ONLY, loadManagedState, type ManagedFloor } from "./managedPolicy.js";

interface ManagedSettingRow {
  readonly setting: string;
  /** The organisation's value, or null when the floor does not set it. */
  readonly floor: unknown;
  /** The workspace's own signed value where one exists, else null. */
  readonly workspace: unknown;
  readonly source: "managed" | "workspace" | "default";
  /** True when the floor is stricter than what this workspace signed. */
  readonly clamped: boolean;
  /** "honest-workspace only" when the floor raises a value the workspace signs with its own key (phase 2). */
  readonly limit?: typeof HONEST_WORKSPACE_ONLY;
}

interface ManagedFloorReport {
  readonly state: "none" | "active" | "refused";
  readonly folder: string | null;
  readonly reason: string | null;
  readonly policy: { readonly label: string; readonly policyId: string; readonly sequence: number; readonly issuedAt: string;
    readonly expiresAt: string | null; readonly sha256: string; readonly signerKeyIds: readonly string[] } | null;
  readonly settings: readonly ManagedSettingRow[];
}

interface WorkspaceView { readonly tools: readonly string[]; readonly shellEgressHosts: number }

function workspaceView(workspace: string | undefined): WorkspaceView | null {
  if (workspace === undefined) return null;
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  if (!snapshot.signatureValid || !snapshot.config) return { tools: [], shellEgressHosts: 0 };
  const tools = snapshot.config.tools.allowedTools;
  return { tools: tools.map(tool => tool.context?.kind === "mcp" ? `mcp:${tool.context.server.id}/${tool.name}` : tool.name),
    shellEgressHosts: tools.find(tool => tool.name === "bash")?.nativeSandbox?.egress?.allowHosts.length ?? 0 };
}

const row = (setting: string, floor: unknown, workspace: unknown, clamped: boolean): ManagedSettingRow =>
  ({ setting, floor: floor ?? null, workspace: workspace ?? null, source: floor !== undefined ? "managed" : workspace !== undefined ? "workspace" : "default", clamped });

const honest = (entry: ManagedSettingRow): ManagedSettingRow => ({ ...entry, limit: HONEST_WORKSPACE_ONLY });

export function settingRows(floor: ManagedFloor, view: WorkspaceView | null = null): ManagedSettingRow[] {
  const listed = view?.tools ?? [];
  const allowOnly = floor.tools?.allowOnly;
  return [
    row("message.text", floor.message?.text, undefined, false),
    row("message.contact", floor.message?.contact, undefined, false),
    row("tools.deny", floor.tools?.deny, undefined, (floor.tools?.deny ?? []).some(key => listed.includes(key))),
    row("tools.allowOnly", allowOnly, view?.tools, allowOnly !== undefined && listed.some(key => !allowOnly.includes(key))),
    row("tools.shellEgress", floor.tools?.shellEgress, view === null ? undefined : view.shellEgressHosts > 0, floor.tools?.shellEgress === false && (view?.shellEgressHosts ?? 0) > 0),
    row("execute.denyClasses", floor.execute?.denyClasses, undefined, false),
    row("approvals.requiredClasses", floor.approvals?.requiredClasses, undefined, false),
    row("models.allow", floor.models?.allow, undefined, false),
    row("models.nonModelPaths", floor.models?.nonModelPaths, undefined, false),
    row("models.proxyTraffic", floor.models?.proxyTraffic, undefined, false),
    row("thinking.highest", floor.thinking?.highest, undefined, false),
    row("shell.allowUnconfined", floor.shell?.allowUnconfined, undefined, false),
    row("extensions.workspaceCommandHooks", floor.extensions?.workspaceCommandHooks, undefined, false),
    row("extensions.workspaceMcpServers", floor.extensions?.workspaceMcpServers, undefined, false),
    row("extensions.onlyMcpServers", floor.extensions?.onlyMcpServers?.map(one => "url" in one ? one.url : [one.command, ...one.args ?? []].join(" ")), undefined, false),
    row("extensions.unreviewedSkills", floor.extensions?.unreviewedSkills, undefined, false),
    row("extensions.mcpSampling", floor.extensions?.mcpSampling, undefined, false),
    row("signing.required", floor.signing?.required, undefined, false),
    row("folderTrust.requirePersonConsent", floor.folderTrust?.requirePersonConsent, undefined, false),
    row("esign.requireSelectors", floor.esign?.requireSelectors, undefined, false),
    row("tools.shellEgressHosts", floor.tools?.shellEgressHosts, undefined, false),
    row("residency.rules", floor.residency?.rules.map(rule => rule.ruleId), undefined, false),
    row("firewall.mode", floor.firewall?.mode, undefined, false),
    row("sessions.startAuthentication", floor.sessions?.startAuthentication, undefined, false),
    row("issuance.requireHeadAnchor", floor.issuance?.requireHeadAnchor, undefined, false),
    row("issuance.requireSealCheck", floor.issuance?.requireSealCheck, undefined, false),
    row("person.aboutYou", floor.person?.aboutYou, undefined, false),
    row("person.settings", floor.person?.settings, undefined, false),
    row("person.startSettings", floor.person?.startSettings, undefined, false),
    row("person.textForEveryAi", floor.person?.textForEveryAi, undefined, false),
    row("requiredHooks", floor.requiredHooks === undefined ? undefined : Object.entries(floor.requiredHooks).flatMap(([event, hooks]) => (hooks ?? []).map(hook => `${event}: ${hook.command}`)), undefined, false),
    honest(row("actionPolicy", floor.actionPolicy, undefined, false)),
    honest(row("approvalQuorum", floor.approvalQuorum, undefined, false)),
    honest(row("retention.minimumDays", floor.retention?.minimumDays, undefined, false))
  ];
}

/** The floor as this machine reads it now; `workspace` adds that workspace's signed values for the clamp column. */
export function managedFloorReport(workspace?: string): ManagedFloorReport {
  const state = loadManagedState();
  if (state.state !== "active") return { state: state.state, folder: MANAGED_DIR, reason: state.state === "refused" ? state.reason : null, policy: null, settings: [] };
  const { policy } = state;
  return { state: "active", folder: MANAGED_DIR, reason: null,
    policy: { label: managedLabel(policy), policyId: policy.policyId, sequence: policy.sequence, issuedAt: policy.issuedAt, expiresAt: policy.expiresAt ?? null,
      sha256: state.envelopeSha256, signerKeyIds: state.signerKeyIds },
    settings: settingRows(policy.floor, workspaceView(workspace)) };
}

function words(value: unknown): string {
  if (value === null) return "not set";
  if (typeof value === "string" && value.includes("\n")) return JSON.stringify(value);
  if (!Array.isArray(value)) return typeof value === "object" ? JSON.stringify(value) : String(value);
  if (value.length === 0) return "none";
  return value.map(entry => typeof entry === "object" && entry !== null && "provider" in entry
    ? `${String((entry as { provider: unknown }).provider)} at ${String((entry as { origins: unknown[] }).origins.join(" or "))}: ${String((entry as { models: unknown[] }).models.join(", "))}`
    : String(entry)).join(", ");
}

/** The report in plain words for a terminal. */
export function renderManagedFloorReport(report: ManagedFloorReport): string {
  if (report.state === "none") {
    return report.folder === null ? "No organisation floor: this platform has no organisation folder in this version of AMC."
      : `No organisation floor is installed (${report.folder} is absent or empty). Workspace settings apply as they are.`;
  }
  if (report.state === "refused") {
    return [`The organisation floor at ${report.folder} cannot be used: ${report.reason}`,
      "Until an administrator fixes it, AMC starts no native session, runs no governed tool call and sends no model request.",
      "The residency check, the runtime firewall and the gateway refuse, and no approval request, retention run or log rotation goes ahead.",
      "Reading still works: amc managed show, amc managed verify, amc session show, verify and export."].join("\n");
  }
  const policy = report.policy!;
  return [`Organisation floor ${policy.label}, issued ${policy.issuedAt}, ${policy.expiresAt === null ? "no expiry" : `expires ${policy.expiresAt}`}.`,
    `File: ${report.folder}; SHA-256 ${policy.sha256}; signed by ${policy.signerKeyIds.join(", ")}.`,
    "What the floor sets, beside this workspace's own signed values:",
    ...report.settings.map(entry => `- ${entry.setting}${entry.limit === undefined ? "" : ` (${entry.limit}: it holds only while this workspace's own signed files are honest)`}: organisation ${words(entry.floor)}; this workspace ${words(entry.workspace)}${entry.clamped ? "; the floor is stricter here" : ""}`)].join("\n");
}
