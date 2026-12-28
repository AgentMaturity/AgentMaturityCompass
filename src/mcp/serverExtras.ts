/**
 * What a tool program offers a person beside its tools: prepared requests (MCP prompts) and pages (MCP resources). The person
 * takes one into a message, in the terminal chat and on the page (docs/NATIVE_MCP.md). Its text stands between marks there, as
 * the words of somebody else. The start of the program and each thing that was taken stand in the signed record.
 */
import { loadNativeMcpConfiguration, resolveNativeMcpServer, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { sha256Hex } from "../utils/hash.js";
import { fenceUntrusted, neutraliseAmcMarkers } from "../utils/untrustedFence.js";
import { describeUntrustedFindings, scanUntrustedText } from "../shield/injection/untrustedTextScan.js";
import { shownServerText } from "./mcpAddReview.js";
import { whyMcpFailed } from "./mcpCheck.js";
import type { ScopedMcpConfig } from "./mcpScopes.js";
import { mcpKeptOffAt } from "./mcpUse.js";
import { recordMcpRow, recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { compareNativeMcpCatalogPins } from "./nativeMcpCatalogPin.js";
import { withNativeMcpPromptConnection, type NativeMcpCatalog, type NativeMcpOffers } from "./nativeMcpClient.js";
import { NativeMcpPromptRefused, parseNativeMcpPromptSelection, readPrompts, useNativeMcpPrompt, type ListedPrompt } from "./nativeMcpPrompts.js";
import { admitNativeMcpResource, validateNativeMcpResourceResult, type NativeMcpResource } from "./nativeMcpResources.js";
import { reviewedMcpCatalogPin } from "./nativeMcpReviewPin.js";

const MOST_BYTES = 64 * 1024, UNPRINTABLE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/** Its message is for the person as it stands. */
export class ServerExtraRefused extends Error {}
export interface ServerExtras {
  readonly requests: readonly ListedPrompt[];
  readonly pages: readonly NativeMcpResource[];
  /** It has pages, and nobody allowed them at the look at its tools. */
  readonly pagesClosed: boolean;
}

export const mayReadPages = ({ grants }: NativeMcpConfiguration): boolean => grants?.some(({ name }) => name === "resources/read") === true;

interface Opened { readonly config: NativeMcpConfiguration; readonly server: Awaited<ReturnType<typeof resolveNativeMcpServer>> }
/**
 * The settings of the yes, and a signed row before the program starts. Every start in this file begins here. One of the
 * person's own that is off in all folders, or any of the person's own while that list cannot be read (mcpUse.ts), gets no
 * row and does not start. AMC asks once more when the keys are read, because a password program can wait for the person: the
 * row is there then, and the program does not start. The sentences name no command, because the terminal chat and the page both
 * show them.
 */
async function open(workspace: string, entry: ScopedMcpConfig, home: string | undefined, why: string): Promise<Opened> {
  if (entry.here !== "allowed") throw new ServerExtraRefused(`${entry.id} is not allowed in this folder${entry.here === "changed" ? " any more, because it changed" : " yet"}.`);
  const ask = (): void => {
    const kept = mcpKeptOffAt(entry.path, home);
    if (kept !== null) throw new ServerExtraRefused(kept.code === "mcp-off-everywhere" ? `${entry.id} is off in all folders, so AMC did not start it. Switch it on again first.`
      : `AMC cannot read which tool programs are off in all folders, so it did not start ${entry.id}.`);
  };
  ask();
  const { config } = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true });
  try { recordNativeMcpPinAudit(workspace, { serverId: entry.id, configDigest: entry.sha256, status: "person-asked", reason: why }); }
  catch { throw new ServerExtraRefused(`AMC could not write its record, so it did not start ${entry.id}. Is the vault unlocked?`); }
  const server = await resolveNativeMcpServer(config, { workspace, ...(home === undefined ? {} : { credentialsHome: home }) });
  ask();
  return { config, server };
}

async function sameAsAtTheYes(offers: NativeMcpOffers, config: NativeMcpConfiguration): Promise<NativeMcpCatalog> {
  const catalog = await offers.catalog();
  if (catalog.digest !== config.expectedCatalogDigest || (config.pin && compareNativeMcpCatalogPins(config.pin.catalog, reviewedMcpCatalogPin(catalog)))) {
    throw new ServerExtraRefused(`${config.server.id} changed since your yes. Look at its tools again before you use what it offers.`);
  }
  return catalog;
}

function withoutNotes(message: string): string {
  return message.replace(/ \[[^\]]*(?:\]|$)/g, part => part.endsWith("]") ? "" : part);
}

/** Plain words for the person. What a program wrote about itself has every hidden sign made visible. */
function refusal(error: unknown, id: string): ServerExtraRefused {
  if (error instanceof ServerExtraRefused) return error;
  if (error instanceof NativeMcpPromptRefused && error.reason !== "connection") return new ServerExtraRefused(shownServerText(withoutNotes(error.message), 768));
  return new ServerExtraRefused(error instanceof NativeMcpPromptRefused ? `${id} did not answer with it.` : `${id} did not answer: ${whyMcpFailed(error)}`);
}

/** What stands in the two lists. Pages only when the person allowed them, and only the ones of the yes. */
export async function serverExtras(workspace: string, entry: ScopedMcpConfig, home?: string, signal?: AbortSignal): Promise<ServerExtras> {
  try {
    const { config, server } = await open(workspace, entry, home, "the list of what it offers");
    return await withNativeMcpPromptConnection(server, workspace, signal, async (request, containsSecret, offers) => {
      const catalog = await sameAsAtTheYes(offers, config), may = mayReadPages(config);
      return { requests: offers.prompts ? await readPrompts(request, containsSecret) : [], pages: may ? catalog.resources : [],
        pagesClosed: !may && catalog.resources.length + catalog.resourceTemplates.length > 0 };
    }, true);
  } catch (error) { throw refusal(error, entry.id); }
}

/** The text of a prepared request, between marks. */
export async function takeServerRequest(workspace: string, entry: ScopedMcpConfig, name: string, args: Readonly<Record<string, string>>, home?: string): Promise<string> {
  try {
    const selection = parseNativeMcpPromptSelection(`mcp:${entry.id}/${name}`, Object.entries(args).map(([key, value]) => `${key}=${value}`));
    const { server } = await open(workspace, entry, home, `the prepared request ${name}`);
    const text = await useNativeMcpPrompt({ selection, configDigest: entry.sha256, workspace, resolveServer: async () => server, prepareOpeningPrompt: async fenced => fenced,
      // The row above showed that AMC can write its record.
      session: { sessionId: "mcp-prompt", assertWritable: () => {}, recordProjectedEvidence: ({ meta }) => recordMcpRow(workspace, meta, entry.sha256) } });
    if (UNPRINTABLE.test(text)) throw new ServerExtraRefused("This request holds signs that are no text, so it cannot go into a message.");
    return text;
  } catch (error) { throw refusal(error, entry.id); }
}

/** The text of one page, between marks. */
export async function takeServerPage(workspace: string, entry: ScopedMcpConfig, uri: string, home?: string): Promise<string> {
  try {
    const { config, server } = await open(workspace, entry, home, "one of its pages");
    if (!mayReadPages(config)) throw new ServerExtraRefused(`You did not allow the pages of ${entry.id}.`);
    const text = await withNativeMcpPromptConnection(server, workspace, undefined, async (request, containsSecret, offers) => {
      const catalog = await sameAsAtTheYes(offers, config);
      let page: ReturnType<typeof admitNativeMcpResource>;
      try { page = admitNativeMcpResource(catalog, uri); } catch { throw new ServerExtraRefused("This page is not among the ones you allowed."); }
      const result = await request("resources/read", { uri }) as Parameters<typeof validateNativeMcpResourceResult>[0];
      validateNativeMcpResourceResult(result, uri, page);
      if (result.contents.some(part => part.text === undefined)) throw new ServerExtraRefused("This page is no text, so it cannot go into a message.");
      const words = result.contents.map(part => part.text).join("\n\n"), size = Buffer.byteLength(words), found = scanUntrustedText(words, "mcp-description");
      if (size > MOST_BYTES) throw new ServerExtraRefused(`This page has ${Math.ceil(size / 1024)} KB. A message takes a page of up to ${MOST_BYTES / 1024} KB.`);
      if (!words.trim() || UNPRINTABLE.test(words)) throw new ServerExtraRefused("This page is empty, or it holds signs that are no text.");
      if (containsSecret(words)) throw new ServerExtraRefused("This page holds a key of the program, so it cannot go into a message.");
      if (found.length > 0 || neutraliseAmcMarkers(words).rewritten > 0) {
        throw new ServerExtraRefused(`AMC's scan stopped this page: ${found.length > 0 ? withoutNotes(describeUntrustedFindings(found)) : "it looks like a mark of AMC"}.`);
      }
      return words;
    }, true);
    recordNativeMcpPinAudit(workspace, { serverId: entry.id, configDigest: entry.sha256, status: "page-attached", reason: `${uri} (sha256 ${sha256Hex(text)})` });
    return fenceUntrusted(`page ${uri} of ${entry.id}`, "the program's own words, supplied as data", text);
  } catch (error) { throw refusal(error, entry.id); }
}
