/**
 * What a look at a tool program is made of: read its tools, prepare the yes, save the yes. Nothing here prints or asks, so
 * the terminal (mcpAddReviewCli.ts) and a page can put their own words around the same three steps. The tool policy is
 * signed first, so a refusal there (a locked vault, an unsigned tools.yaml) leaves nothing half-allowed.
 */
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { authorizeNativeMcpCatalog, loadNativeMcpConfiguration, mcpSignaturePath, NativeMcpConfigError, nativeMcpConfigurationBytes, nextProjectMcpReviewGeneration, recordMcpBindingSeen, recordProjectMcpReview,
  resolveNativeMcpServer, type LoadedNativeMcpConfiguration, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { prepareToolsConfigPair } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { allowlistWithMcpGrants, kindsOf, reviewedMcpConfig, shownServerText, type McpAddSelection } from "./mcpAddReview.js";
import { McpExecutableRefused, mcpFullPlaces, reviewMcpExecutable, type McpExecutablePin } from "./mcpExecutablePin.js";
import { scopedMcpText, writeScopedMcpConfig, type McpScope, type McpScopeDirs } from "./mcpScopes.js";
import { keepMcpWords } from "./mcpWords.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { discoverNativeMcpCatalog, nativeMcpToolName, type NativeMcpCatalog } from "./nativeMcpClient.js";
import { NativeMcpHttpRefused } from "./nativeMcpHttpTransport.js";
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

/** A service that wants a person to sign in, however far the call came. A refused key is something else. */
export function wantsSignIn(error: unknown, { server }: NativeMcpConfiguration): boolean {
  return server.transport === "streamable-http" && server.headerRefs === undefined
    && ((error instanceof NativeMcpConfigError && error.wantsSignIn) || (error instanceof NativeMcpHttpRefused && error.code === "AUTH_REQUIRED"));
}

/** What a terminal asks before AMC tells a sign-in service its name. */
export const nameQuestion = (id: string, host: string): string => `${id} wants to know which program asks. AMC sends its name and this computer's return address to ${shownServerText(host)}, and nothing about you. Type yes to allow it: `;
export interface McpSignInPerson {
  /** The page of the service on which the person signs in. AMC waits on this computer until they are back. */
  readonly open: (url: string) => void;
  /** May AMC tell the sign-in service at this host its name and this computer's return address? Asked once for each, and never answered by AMC. */
  readonly mayRegister: (host: string) => Promise<boolean>;
  /** Ends the wait. */
  readonly signal?: AbortSignal;
}
/** Signs a person in to a service and reads its tools with that. `config` holds the sign-in part, which a yes then saves. Never the token. */
export async function signInForMcpTools(target: McpReviewTarget, person: McpSignInPerson): Promise<McpToolsRead & { readonly config: NativeMcpConfiguration }> {
  const { workspace } = target, { schemaVersion, server } = target.config, serverId = server.id;
  if (server.transport !== "streamable-http") throw new McpReviewStopped("start", new Error("A program on this computer has no sign-in."));
  const auth = server.auth ?? { kind: "oauth2" as const }, config: NativeMcpConfiguration = { schemaVersion, server: { ...server, auth } };
  const told = new Set<string>();
  let step: McpReviewStopped["step"] = "record";
  try {
    recordNativeMcpPinAudit(workspace, { serverId, status: "tools-read", reason: "with a sign-in" });
    step = "start";
    const { catalog } = await authorizeNativeMcpCatalog(config, { workspace, ...(target.credentialsHome === undefined ? {} : { credentialsHome: target.credentialsHome }),
      onAuthorizationUrl: person.open, ...(person.signal ? { signal: person.signal } : {}), mayRegister: async host => {
        if (!told.has(host) && await person.mayRegister(host)) told.add(host);
        return told.has(host);
      },
      onSignedIn: ({ scopes }) => { recordNativeMcpPinAudit(workspace, { serverId, status: "signed-in", reason: mcpRightsWords(server.url, scopes) }); } });
    return { catalog, launch: undefined, config: told.size > 0 ? { schemaVersion, server: { ...server, auth: { ...auth, allowDynamicRegistration: true } } } : config };
  } catch (error) { throw new McpReviewStopped(step, error); }
}
export const mcpRightsWords = (url: string, scopes: readonly string[]): string => `${new URL(url).host}, rights: ${scopes.join(" ") || "none named"}`;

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
  return { config: standing.config, standing,
    ...kindsOf({ granted: grants.map(({ name, actionClass }) => ({ name, actionClass, amcName: nativeMcpToolName(standing.config.server.id, name) })), skipped: [] }, grants[0]!.actionClass) };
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

/** Signs the tool policy and the file for this folder, keeps the words of `catalog` that the person read (null when only other settings are new), and leaves a signed row. Throws `McpReviewStopped` at "sign" while nothing is saved yet. */
export async function saveMcpYes(target: McpReviewTarget, policy: ToolsConfig, yes: McpYes, catalog: NativeMcpCatalog | null): Promise<SavedMcpYes> {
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
  if (catalog) keepMcpWords(path, catalog);
  const loaded = loadNativeMcpConfiguration(path, sha256, { noFollow: true });
  recordMcpBindingSeen(loaded);
  if (scope === "project") recordProjectMcpReview(workspace, loaded);
  const pinState = nativeMcpPinState(config), pinLabel = nativeMcpPinLabel(pinState);
  const evidenceSession = recordNativeMcpPinAudit(workspace, { serverId, configDigest: sha256, status: "created", pinLabel });
  if (pinState === "acknowledged-unpinned") recordNativeMcpPinAudit(workspace, { serverId, configDigest: sha256, status: pinState, pinLabel });
  return { path, sha256, signaturePath, pinState, pinLabel, evidenceSession };
}
