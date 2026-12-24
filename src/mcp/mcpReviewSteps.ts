/**
 * What a look at a tool program is made of: read its tools, prepare the yes, save the yes. Nothing here prints or asks, so
 * the terminal (mcpAddReviewCli.ts) and a page can put their own words around the same three steps. The tool policy is
 * signed first, so a refusal there (a locked vault, an unsigned tools.yaml) leaves nothing half-allowed.
 */
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { loadNativeMcpConfiguration, mcpSignaturePath, nativeMcpConfigurationBytes, nextProjectMcpReviewGeneration, recordMcpBindingSeen, recordProjectMcpReview,
  resolveNativeMcpServer, type LoadedNativeMcpConfiguration, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { prepareToolsConfigPair } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { allowlistWithMcpGrants, reviewedMcpConfig, type McpAddSelection } from "./mcpAddReview.js";
import { McpExecutableRefused, mcpFullPlaces, reviewMcpExecutable, type McpExecutablePin } from "./mcpExecutablePin.js";
import { scopedMcpText, writeScopedMcpConfig, type McpScope, type McpScopeDirs } from "./mcpScopes.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { discoverNativeMcpCatalog, nativeMcpToolName, type NativeMcpCatalog } from "./nativeMcpClient.js";
import { bindMcpReview, nativeMcpPinLabel, nativeMcpPinState, reviewedMcpCatalogPin } from "./nativeMcpReviewPin.js";
import { nativeMcpLaunchInput } from "./nativeMcpStdioLaunch.js";

export interface McpReviewTarget {
  readonly workspace: string; readonly dirs: McpScopeDirs; readonly scope: McpScope; readonly config: NativeMcpConfiguration;
  readonly allowUnpinned?: boolean; readonly credentialsHome?: string;
}
/** Told while the tools are read, each before the thing itself happens. */
export type McpReviewNews = { readonly kind: "unpinned"; readonly launcher: string; readonly session: string | null }
  | { readonly kind: "starting"; readonly place: string; readonly withKey: boolean };
/** Which step did not go through. `cause` is the first error; only AMC's own fixed sentences may be shown from it. */
export class McpReviewStopped extends Error {
  constructor(readonly step: "record" | "unpinned" | "start" | "sign", cause: unknown) {
    super(cause instanceof Error ? cause.message : "The review stopped.", { cause });
    this.name = "McpReviewStopped";
  }
}
export interface McpToolsRead { readonly catalog: NativeMcpCatalog; readonly launch: McpExecutablePin | undefined }

/** A server that is saved for one person starts in every folder, so its program and start file get their full place. */
export function mcpConfigForEveryFolder(config: NativeMcpConfiguration, workspace: string, earlier?: McpExecutablePin): NativeMcpConfiguration {
  const { server } = config;
  if (server.transport === "streamable-http") return config;
  const { command, args } = mcpFullPlaces({ command: server.command, args: server.args ?? [], cwd: workspace, env: getDefaultEnvironment() }, earlier);
  return { ...config, server: { ...server, command, ...(server.args === undefined ? {} : { args }) } };
}

/** Starts the program once, or calls the address, and reads what it offers. The start stands in the signed record before it happens. */
export async function readMcpTools(target: McpReviewTarget, tell: (news: McpReviewNews) => void): Promise<McpToolsRead> {
  const { workspace } = target, id = target.config.server.id;
  let step: McpReviewStopped["step"] = "start";
  try {
    // Only the way to the server: an earlier yes in the file is no yes for this look.
    const server = await resolveNativeMcpServer({ schemaVersion: target.config.schemaVersion, server: target.config.server },
      { workspace, ...(target.credentialsHome === undefined ? {} : { credentialsHome: target.credentialsHome }) });
    let launch: McpExecutablePin | undefined;
    if (server.transport !== "streamable-http") {
      launch = reviewMcpExecutable(nativeMcpLaunchInput(server, workspace), target.allowUnpinned === true);
      bindMcpReview(server, { launch });
      if (launch.kind === "acknowledged-unpinned") {
        tell({ kind: "unpinned", launcher: launch.launcher, session: recordNativeMcpPinAudit(workspace, { serverId: id, status: "acknowledged-unpinned", reason: launch.launcher }) });
      }
    }
    // The person has not seen the tools yet, so the record says that the server was started and whether it got the saved key.
    const withKey = (server.transport === "streamable-http" ? server.headers : server.env) !== undefined;
    step = "record";
    recordNativeMcpPinAudit(workspace, { serverId: id, status: "tools-read", reason: withKey ? "with the key saved for it" : "without a saved key" });
    step = "start";
    tell({ kind: "starting", withKey, place: server.transport === "streamable-http" ? server.url : [server.command, ...(server.args ?? [])].join(" ") });
    return { catalog: await discoverNativeMcpCatalog(server, workspace), launch };
  } catch (error) {
    throw new McpReviewStopped(error instanceof McpExecutableRefused && error.code === "mcp-executable-unpinned" ? "unpinned" : step, error);
  }
}

export interface McpYes {
  readonly config: NativeMcpConfiguration; readonly selection: McpAddSelection; readonly actionClass: ActionClass;
  /** The file as it stands, when it holds exactly this: then only this folder's yes is added, and no other folder loses its own. */
  readonly standing?: LoadedNativeMcpConfiguration;
}

/** Does the program still offer what the file's pin names, started the same way? Then a second folder can say yes to the same bytes. */
export function sameMcpReview(standing: LoadedNativeMcpConfiguration, config: NativeMcpConfiguration, { catalog, launch }: McpToolsRead): boolean {
  const { pin, server, expectedCatalogDigest } = standing.config, text = (value: unknown) => JSON.stringify(value);
  return pin !== undefined && expectedCatalogDigest === catalog.digest && text(server) === text(config.server) && text(pin.launch) === text(launch)
    && text(pin.catalog) === text(reviewedMcpCatalogPin(catalog));
}
/** The yes that a file holds already. */
export function standingMcpYes(standing: LoadedNativeMcpConfiguration): McpYes {
  const grants = standing.config.grants ?? [];
  return { config: standing.config, standing, actionClass: grants[0]!.actionClass,
    selection: { granted: grants.map(({ name }) => ({ name, amcName: nativeMcpToolName(standing.config.server.id, name) })), skipped: [] } };
}

export function prepareMcpYes(target: McpReviewTarget, { catalog, launch }: McpToolsRead, selection: McpAddSelection, actionClass: ActionClass, allowUnchangedSubset: boolean): McpYes {
  const { schemaVersion, server } = target.config;
  return { selection, actionClass, config: { ...reviewedMcpConfig({ schemaVersion, server }, catalog, selection, actionClass),
    ...(target.scope === "project" ? { reviewGeneration: nextProjectMcpReviewGeneration(target.workspace, server.id) } : {}),
    pin: { catalog: reviewedMcpCatalogPin(catalog), ...(launch ? { launch } : {}), ...(allowUnchangedSubset ? { allowUnchangedSubset: true } : {}) } } };
}

export interface SavedMcpYes {
  readonly path: string; readonly sha256: string; readonly signaturePath: string; readonly pinState: ReturnType<typeof nativeMcpPinState>;
  readonly pinLabel: string; readonly evidenceSession: string | null;
}

/** Signs the tool policy and the file for this folder, and leaves a signed row. Throws `McpReviewStopped` at "sign" while nothing is saved yet. */
export async function saveMcpYes(target: McpReviewTarget, policy: ToolsConfig, yes: McpYes): Promise<SavedMcpYes> {
  const { workspace, dirs, scope } = target, { config, standing } = yes, serverId = config.server.id;
  let signature: Awaited<ReturnType<typeof prepareFileSignatureWithAuditor>>;
  try {
    const checked = standing ?? writeScopedMcpConfig(dirs, scope, config, true, true);
    const bytes = standing === undefined ? Buffer.from(scopedMcpText(config)) : nativeMcpConfigurationBytes(standing)!;
    signature = await prepareFileSignatureWithAuditor(workspace, checked.path, bytes, "BUNDLE");
    const tools = await prepareToolsConfigPair(workspace, Buffer.from(allowlistWithMcpGrants(policy, config, yes.selection, yes.actionClass, checked.sha256)));
    signature.assertCurrent();
    tools.publish();
  } catch (error) { throw new McpReviewStopped("sign", error); }
  const { path, sha256 } = standing ?? writeScopedMcpConfig(dirs, scope, config, true);
  const signaturePath = mcpSignaturePath(workspace, path);
  writeFileAtomic(signaturePath, signature.signatureBytes, 0o600);
  const loaded = loadNativeMcpConfiguration(path, sha256, { noFollow: true });
  recordMcpBindingSeen(loaded);
  if (scope === "project") recordProjectMcpReview(workspace, loaded);
  const pinState = nativeMcpPinState(config), pinLabel = nativeMcpPinLabel(pinState);
  const evidenceSession = recordNativeMcpPinAudit(workspace, { serverId, configDigest: sha256, status: "created", pinLabel });
  if (pinState === "acknowledged-unpinned") recordNativeMcpPinAudit(workspace, { serverId, configDigest: sha256, status: pinState, pinLabel });
  return { path, sha256, signaturePath, pinState, pinLabel, evidenceSession };
}
