/**
 * HP-22: what the organisation floor decides. Every function here can only refuse, and each refusal starts with
 * `managed-floor:` and names the setting and the policy (`acme-eng #7`), so a denial in the evidence says where it came
 * from. With no floor installed (`none`) every function returns "no objection", so decisions are the ones AMC took
 * before the floor existed. A `refused` floor (installed but untrustworthy) objects to every action.
 *
 * TOOL IDENTITY. A floor names tools by what they are, never by what a workspace's tools.yaml says about them: a built-in
 * tool by its built-in name and class (src/agent/nativeToolCapabilities.ts), an MCP tool as `mcp:<serverId>/<name>`, and
 * any other declared tool as `toolhub:<name>`. A natively mounted MCP tool is resolved back from its `mcp_<id>_<hash>`
 * label to its server id and remote tool name. A tool that is not built in runs only when `tools.allowOnly` names it in
 * full: naming it is the organisation's grant, and class rules do not look inside it, except that a declared class the
 * floor denies still denies. While the floor lists approval classes, every tool that is not built in needs approval.
 */
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES, type NativeToolCapability } from "../agent/nativeToolCapabilities.js";
import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import type { ManagedPolicy, ManagedState } from "./managedPolicy.js";

const NATIVE: ReadonlyMap<string, NativeToolCapability> = new Map([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES]
  .map(capability => [capability.name, capability]));

export const managedLabel = (policy: ManagedPolicy): string => `${policy.policyId} #${policy.sequence}`;

/** The words every action refused under a refused floor carries. */
export function refusedFloorWords(reason: string): string {
  return `managed-floor: the organisation floor installed on this machine cannot be used (${reason}). Nothing that acts runs until an administrator fixes it; amc managed show explains.`;
}

interface ManagedToolIdentity { readonly key: string; readonly builtInClass: ActionClass | null }

/** Natively mounted MCP tools: registry label -> `mcp:<serverId>/<remote name>`, kept while the mount lives. */
const mountedMcp = new Map<string, string>();

/** Called by a native MCP mount for each tool it registers; the returned function forgets it when the mount closes. */
export function noteMountedMcpTool(label: string, serverId: string, remoteName: string): () => void {
  const key = `mcp:${serverId}/${remoteName}`;
  mountedMcp.set(label, key);
  return () => { if (mountedMcp.get(label) === key) mountedMcp.delete(label); };
}

/** How a floor names this tool: its built-in identity, `mcp:<serverId>/<name>`, or `toolhub:<name>`. */
function managedToolIdentity(name: string, definition: Pick<ToolDefinition, "context"> | null | undefined): ManagedToolIdentity {
  const mounted = mountedMcp.get(name);
  if (mounted !== undefined) return { key: mounted, builtInClass: null };
  if (definition?.context?.kind === "mcp") return { key: `mcp:${definition.context.server.id}/${name}`, builtInClass: null };
  const native = NATIVE.get(name);
  return native === undefined ? { key: `toolhub:${name}`, builtInClass: null } : { key: name, builtInClass: native.actionClass };
}

/** The same for a tool of the signed list, as a person writes it into a rule. */
export const managedToolKey = (tool: Pick<ToolDefinition, "name" | "context">): string => managedToolIdentity(tool.name, tool).key;

interface ManagedCall {
  readonly name: string;
  /** The signed tools.yaml entry for this name, when there is one (for MCP context and shell grants only, never its class). */
  readonly definition: ToolDefinition | null;
  readonly declaredClass: ActionClass;
  readonly requestedMode: "EXECUTE" | "SIMULATE";
}

function toolRuleDenial(policy: ManagedPolicy, call: ManagedCall, id: ManagedToolIdentity): string | undefined {
  const tools = policy.floor.tools, label = managedLabel(policy);
  if (tools?.deny?.includes(id.key)) return `managed-floor: tools.deny names ${id.key} (${label})`;
  if (tools?.allowOnly !== undefined && !tools.allowOnly.includes(id.key)) return `managed-floor: tools.allowOnly does not name ${id.key} (${label})`;
  if (id.builtInClass === null && (tools !== undefined || policy.floor.execute !== undefined) && tools?.allowOnly?.includes(id.key) !== true) {
    return `managed-floor: ${id.key} is not a built-in tool, and only a tool tools.allowOnly names in full may run (${label})`;
  }
  const egress = call.definition?.nativeSandbox?.egress?.allowHosts.length ?? 0;
  if (id.key === "bash" && tools?.shellEgress === false && egress > 0) {
    return `managed-floor: tools.shellEgress is false, and this workspace's signed bash grants ${egress} network host(s) (${label})`;
  }
  return undefined;
}

/** The floor's denial of one governed call, or undefined. Used by the `managed-floor` guard on every plane. */
export function managedFloorDenial(state: ManagedState, call: ManagedCall): string | undefined {
  if (state.state === "none") return undefined;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const { policy } = state;
  const id = managedToolIdentity(call.name, call.definition);
  const denied = toolRuleDenial(policy, call, id);
  if (denied !== undefined) return denied;
  const classes = policy.floor.execute?.denyClasses ?? [];
  const hit = [id.builtInClass, call.declaredClass].find(cls => cls !== null && classes.includes(cls));
  return call.requestedMode === "EXECUTE" && hit ? `managed-floor: execute.denyClasses names ${hit} (${managedLabel(policy)})` : undefined;
}

/**
 * Why this call needs a person's signed approval under the floor, or null. A built-in tool needs one when its built-in
 * (or declared) class is listed; any other tool needs one whenever the floor lists a class, because its declared class
 * cannot be trusted to exempt it. A refused floor requires approval of everything (and its guard denies first).
 */
export function managedApprovalRequirement(state: ManagedState, name: string, definition: ToolDefinition | null, declaredClass: ActionClass | null): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const required = state.policy.floor.approvals?.requiredClasses ?? [];
  if (required.length === 0) return null;
  const id = managedToolIdentity(name, definition), label = managedLabel(state.policy);
  if (id.builtInClass === null) return `managed-floor: approvals.requiredClasses applies to ${id.key}, which is not a built-in tool (${label})`;
  const hit = [id.builtInClass, declaredClass].find(cls => cls !== null && required.includes(cls));
  return hit ? `managed-floor: approvals.requiredClasses names ${hit}; a person's signed approval is needed (${label})` : null;
}

/** Why an approval exception (a note that answers for a person) cannot be used: the floor lists approval classes. */
export function managedApprovalExceptionRefusal(state: ManagedState): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const required = state.policy.floor.approvals?.requiredClasses ?? [];
  return required.length === 0 ? null : `managed-floor: approvals.requiredClasses names ${required.join(", ")} (${managedLabel(state.policy)}), so a person answers those questions; --approval-exception cannot be used on this machine.`;
}

/** The refusal of an unconfined shell opt-in, or null. An unconfined shell has the network, so shellEgress false refuses it too. */
export function managedUnconfinedShellRefusal(state: ManagedState): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  if (state.policy.floor.tools?.shellEgress === false || state.policy.floor.tools?.shellEgressHosts !== undefined) {
    const setting = state.policy.floor.tools?.shellEgress === false ? "tools.shellEgress is false" : "tools.shellEgressHosts limits the shell's network hosts";
    return `managed-floor: ${setting} (${managedLabel(state.policy)}), and an unconfined shell has the whole network, so the native shell is not offered.`;
  }
  return state.policy.floor.shell?.allowUnconfined === false
    ? `managed-floor: shell.allowUnconfined is false (${managedLabel(state.policy)}): your organisation does not allow an unconfined shell on this machine, so the native shell is not offered.`
    : null;
}

/** What stops a native session from starting at all: a refused floor, or unsigned evidence the floor forbids. */
export function managedSessionRefusal(state: ManagedState, env: NodeJS.ProcessEnv): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  return state.policy.floor.signing?.required === true && env.AMC_NO_SIGN === "1"
    ? `managed-floor: signing.required is true (${managedLabel(state.policy)}), so a session cannot run with AMC_NO_SIGN=1. Unset it and start again.`
    : null;
}

/**
 * The network hosts the native shell keeps from its signed grant: all of them with no floor, none under a refused floor or
 * `shellEgress: false`, and only those `tools.shellEgressHosts` lists verbatim when the floor has that list (phase 2).
 */
export function managedShellEgressHosts(state: ManagedState, granted: readonly string[]): readonly string[] {
  if (state.state === "none") return granted;
  if (state.state === "refused" || state.policy.floor.tools?.shellEgress === false) return [];
  const listed = state.policy.floor.tools?.shellEgressHosts;
  return listed === undefined ? granted : granted.filter(host => listed.includes(host));
}

/** A refused floor disables extensions. Sampling also requires an explicit opt-in from an active floor. */
export function managedExtensionRefusal(state: ManagedState, setting: "workspaceCommandHooks" | "workspaceMcpServers" | "unreviewedSkills" | "mcpSampling"): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  if (setting === "mcpSampling") {
    const choice = state.policy.floor.extensions?.mcpSampling;
    if (choice === true) return null;
    return `managed-floor: extensions.mcpSampling is ${choice === false ? "false" : "absent"} (${managedLabel(state.policy)}). Ask your organisation to set extensions.mcpSampling: true to permit MCP sampling.`;
  }
  if (state.policy.floor.extensions?.[setting] !== false) return null;
  return setting === "workspaceCommandHooks"
    ? `managed-floor: extensions.workspaceCommandHooks is false (${managedLabel(state.policy)}), so this folder's command hooks do not run.`
    : setting === "workspaceMcpServers" ? `managed-floor: extensions.workspaceMcpServers is false (${managedLabel(state.policy)}), so no MCP server is started.`
    : `managed-floor: extensions.unreviewedSkills is false (${managedLabel(state.policy)}), so only signed skills load.`;
}

/** A tool server (MCP) as its configuration names it, or as it is about to start. */
export interface ManagedMcpServer { readonly id: string; readonly url?: string; readonly command?: string; readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>; readonly envRefs?: Readonly<Record<string, string>> }

/** Its words are AMC's own, so they reach the person who tried to use the server. */
export class ManagedMcpRefused extends Error {}

const sameAddress = (one: string, other: string): boolean => { try { return new URL(one).href === new URL(other).href; } catch { return false; } };

/**
 * Why this tool server may not start or be called, or null. `extensions.onlyMcpServers` compares the address, or the
 * command with every argument in its order, because the id is a label that the workspace chooses. A value of the environment
 * that the organisation did not name can change what the program does, so it refuses the server too. An empty list allows none.
 */
export function managedMcpServerRefusal(state: ManagedState, server: ManagedMcpServer): string | null {
  const refusal = managedExtensionRefusal(state, "workspaceMcpServers"), only = state.state === "active" ? state.policy.floor.extensions?.onlyMcpServers : undefined;
  if (refusal !== null || state.state !== "active" || only === undefined) return refusal;
  const given = Object.keys(server.env ?? server.envRefs ?? {}), args = JSON.stringify(server.args ?? []);
  const listed = only.filter(one => "url" in one ? server.url !== undefined && sameAddress(one.url, server.url) : one.command === server.command && JSON.stringify(one.args ?? []) === args);
  if (listed.some(one => "url" in one || given.every(name => one.env?.includes(name)))) return null;
  return listed.length > 0 ? `The rules of your organisation (${managedLabel(state.policy)}, extensions.onlyMcpServers) name the program of ${server.id}, but not every value that it would get: ${given.filter(name => !listed.some(one => "env" in one && one.env?.includes(name))).join(", ") || given.join(", ")}. So it is not started.`
    : `The rules of your organisation (${managedLabel(state.policy)}, extensions.onlyMcpServers) do not name ${server.url === undefined ? "the program" : "the address"} of ${server.id}, so AMC does not use this tool server. Ask your organisation to add it.`;
}

/** A foreign child runs another program AMC cannot bind to the floor: refused while any floor is installed. */
export function managedForeignChildRefusal(state: ManagedState): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  return `managed-floor: an organisation floor is installed (${managedLabel(state.policy)}), and a foreign child's own tools are outside it, so it is not started`;
}

export const MANAGED_MODEL_REFUSED = "AMC_MANAGED_MODEL_REFUSED";
/** The audit row a pre-header refusal writes, so `amc session show` can say why the turn ended. */
export const MANAGED_MODEL_REFUSED_AUDIT = "MANAGED_MODEL_REFUSED";

/** Thrown before a model request's signed header when the floor does not list its provider, origin and model. */
export class ManagedModelRefused extends Error {
  readonly code = MANAGED_MODEL_REFUSED;
  constructor(message: string) {
    super(message);
    this.name = "ManagedModelRefused";
  }
}

/** Case-sensitive pattern: `*` matches a run of letters, digits and `. _ : @ -` only (never `/`, `%`, `?`, `#` or a newline). */
function patternMatches(pattern: string, value: string): boolean {
  const body = pattern.split("*").map(part => part.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("[A-Za-z0-9._:@-]*");
  return new RegExp(`^${body}$`).test(value);
}

/** The refusal of a model request to `url` for provider/model, or null. The origin is the request's resolved one. */
export function managedModelRefusal(state: ManagedState, providerId: string, model: string, url: string): string | null {
  return managedDirectModelRefusal(state, { providerId, model, url });
}

/**
 * A model request from a command that calls a provider itself (not through the native runtime). The URL and model must
 * be the very values the request sends. With a provider id the rule must name it; without one (an endpoint a person
 * typed), any rule with that origin may match. A chat or completion request with no model is refused under a models
 * section; only a call that has no model at all (`listing`, a model list request) is checked by origin alone.
 */
interface DirectModelCall { readonly providerId: string | null; readonly model: string | null; readonly url: string; readonly listing?: true }

export function managedDirectModelRefusal(state: ManagedState, call: DirectModelCall): string | null {
  if (state.state === "none") return null;
  if (state.state === "refused") return refusedFloorWords(state.reason);
  const allow = state.policy.floor.models?.allow;
  if (allow === undefined) return null;
  if (call.model === null && call.listing !== true) return `managed-floor: models.allow is set (${managedLabel(state.policy)}), and this request names no model, so it is not sent`;
  let origin: string;
  try { origin = new URL(call.url).origin; } catch { origin = ""; }
  const ok = allow.some(rule => (call.providerId === null || rule.provider === call.providerId) && rule.origins.includes(origin)
    && (call.model === null || rule.models.some(pattern => patternMatches(pattern, call.model!))));
  return ok ? null : `managed-floor: models.allow does not list ${call.providerId ?? "this endpoint"}${call.model === null ? "" : `/${call.model}`} at ${origin || call.url} (${managedLabel(state.policy)})`;
}

/** Throws ManagedModelRefused when the floor refuses a direct model request (see managedDirectModelRefusal). */
export function assertManagedDirectModel(state: ManagedState, call: DirectModelCall): void {
  const refusal = managedDirectModelRefusal(state, call);
  if (refusal !== null) throw new ManagedModelRefused(refusal);
}

/** True when consent to a folder must come from a person (or the floor is refused, which counts as yes). */
export function managedRequiresPersonConsent(state: ManagedState): boolean {
  return state.state === "refused" || (state.state === "active" && state.policy.floor.folderTrust?.requirePersonConsent === true);
}

/** HP-40: the selectors the floor requires an electronic signature for; none without an active floor (see managedEsignRefusal). */
export function managedEsignSelectors(state: ManagedState): string[] {
  return state.state === "active" ? [...state.policy.floor.esign?.requireSelectors ?? []] : [];
}

/**
 * HP-40: strict on a refused floor, as managedRequiresPersonConsent is: AMC cannot tell which approvals the floor makes
 * need a signature, so approval requests and approvals are refused until the floor is repaired. No floor: null.
 */
export function managedEsignRefusal(state: ManagedState): string | null {
  return state.state === "refused"
    ? `${refusedFloorWords(state.reason)} AMC cannot tell which approvals need an electronic signature, so approval requests and approvals are refused until the organisation floor is repaired.`
    : null;
}

export interface ManagedFloorEvidence {
  readonly policyId: string;
  readonly sequence: number;
  readonly sha256: string;
  readonly signerKeyIds: readonly string[];
  readonly path: string;
}

/** What a receipt records about the floor the session claimed; null with no floor (or a refused one, which runs nothing). */
export function managedFloorEvidence(state: ManagedState): ManagedFloorEvidence | null {
  return state.state === "active" ? { policyId: state.policy.policyId, sequence: state.policy.sequence, sha256: state.envelopeSha256,
    signerKeyIds: [...state.signerKeyIds], path: state.path } : null;
}
