import type { SessionService } from "../session/sessionService.js";
import { describeUntrustedFindings, scanUntrustedText, type UntrustedFinding } from "../shield/injection/untrustedTextScan.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { fenceUntrusted, neutraliseAmcMarkers } from "../utils/untrustedFence.js";
import { withNativeMcpPromptConnection, type NativeMcpServer } from "./nativeMcpClient.js";

const MAX_PROMPTS = 256, MAX_CATALOG_BYTES = 512 * 1024, MAX_PAGES = 32;
const MAX_ARGUMENTS = 32, MAX_ARG_BYTES = 4 * 1024, MAX_ARGS_BYTES = 16 * 1024;
const MAX_MESSAGES = 32, MAX_TEXT_BYTES = 64 * 1024;
const PROMPT_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const ARGUMENT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

type PromptFailure = "catalog" | "arguments" | "content" | "size" | "credential" | "scan" | "fence" | "hook" | "connection";
type PromptRequest = (method: "prompts/list" | "prompts/get", params: Record<string, unknown>) => Promise<Record<string, unknown>>;

export class NativeMcpPromptRefused extends Error {
  constructor(readonly reason: PromptFailure, message: string, readonly sessionId?: string) { super(message); }
}

function refuse(reason: PromptFailure, message: string): never { throw new NativeMcpPromptRefused(reason, message); }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validArgumentName(value: unknown): value is string {
  return typeof value === "string" && ARGUMENT_NAME.test(value) && !RESERVED_KEYS.has(value);
}

export function parseNativeMcpPromptSelection(name: string, args: readonly string[]) {
  const identity = /^mcp:([A-Za-z0-9_-]{1,32})\/(.+)$/.exec(name);
  if (!identity || !PROMPT_NAME.test(identity[2]!)) refuse("catalog", "Use --mcp-prompt mcp:<serverId>/<prompt> with a valid prompt name from the catalog.");
  if (args.length > MAX_ARGUMENTS) refuse("arguments", "An MCP prompt accepts at most 32 arguments.");
  const values: Record<string, string> = Object.create(null);
  let size = 0;
  for (const pair of args) {
    const at = pair.indexOf("="), key = pair.slice(0, at), value = pair.slice(at + 1);
    if (at < 1 || !validArgumentName(key) || Object.hasOwn(values, key)) refuse("arguments", "Give each MCP prompt argument once as --mcp-prompt-arg name=value.");
    size += Buffer.byteLength(pair);
    if (Buffer.byteLength(value) > MAX_ARG_BYTES || size > MAX_ARGS_BYTES) refuse("arguments", "MCP prompt arguments exceed 4 KiB per value or 16 KiB in total.");
    values[key] = value;
  }
  return { serverId: identity[1]!, promptName: identity[2]!, arguments: values as Readonly<Record<string, string>> };
}

interface PromptArgument { readonly name: string; readonly description?: string; readonly required: boolean }
export interface ListedPrompt { readonly name: string; readonly description?: string; readonly arguments: readonly PromptArgument[] }

function description(value: unknown): { description?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string" || Buffer.byteLength(value) > 1024) refuse("catalog", "An MCP prompt or argument description exceeds 1 KiB or is not text.");
  return { description: value };
}

function readPrompt(value: unknown): ListedPrompt {
  if (!object(value) || typeof value.name !== "string" || !PROMPT_NAME.test(value.name)) refuse("catalog", "The MCP catalog has an invalid or oversized prompt name.");
  const declared = value.arguments === undefined ? [] : value.arguments;
  if (!Array.isArray(declared) || declared.length > MAX_ARGUMENTS) refuse("catalog", "The MCP catalog contains an invalid argument list or more than 32 arguments for one prompt.");
  const names = new Set<string>();
  const args = declared.map((arg: unknown) => {
    if (!object(arg) || !validArgumentName(arg.name) || names.has(arg.name) || (arg.required !== undefined && typeof arg.required !== "boolean")) {
      refuse("catalog", "The MCP catalog contains invalid or repeated argument declarations.");
    }
    names.add(arg.name);
    return { name: arg.name, ...description(arg.description), required: arg.required === true };
  });
  return { name: value.name, ...description(value.description), arguments: args };
}

export async function readPrompts(request: PromptRequest, containsSecret: (text: string) => boolean): Promise<readonly ListedPrompt[]> {
  const prompts: ListedPrompt[] = [];
  const cursors = new Set<string>(), names = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  do {
    const page = await request("prompts/list", cursor === undefined ? {} : { cursor });
    if ((page.resultType !== undefined && page.resultType !== "complete") || !Array.isArray(page.prompts)) refuse("catalog", "The MCP prompt catalog response is incomplete or invalid.");
    if (prompts.length + page.prompts.length > MAX_PROMPTS) refuse("catalog", "The server listed more than 256 prompts. No catalog was accepted.");
    for (const value of page.prompts) {
      const prompt = readPrompt(value);
      const fields = [prompt.name, prompt.description, ...prompt.arguments.flatMap(arg => [arg.name, arg.description])];
      if (fields.some(field => field !== undefined && containsSecret(field))) refuse("credential", "The MCP prompt catalog contains credential material.");
      bytes += Buffer.byteLength(JSON.stringify(prompt));
      if (bytes > MAX_CATALOG_BYTES || names.has(prompt.name)) refuse("catalog", "The MCP prompt catalog exceeded 512 KiB or repeated a prompt name.");
      names.add(prompt.name);
      prompts.push(prompt);
    }
    if (page.nextCursor === undefined) return prompts;
    if (typeof page.nextCursor !== "string" || !page.nextCursor || Buffer.byteLength(page.nextCursor) > 1024 || cursors.has(page.nextCursor) || cursors.size === MAX_PAGES - 1) {
      refuse("catalog", "The MCP prompt catalog exceeded 32 pages or returned an invalid pagination cursor.");
    }
    cursor = page.nextCursor;
    cursors.add(cursor);
  } while (true);
}

function assertDeclaredArguments(prompt: ListedPrompt, values: Readonly<Record<string, string>>): void {
  if (Object.keys(values).some(name => !prompt.arguments.some(arg => arg.name === name))) refuse("arguments", "An MCP prompt argument was not declared by the server. Check the prompt catalog.");
  if (prompt.arguments.some(arg => arg.required && !Object.hasOwn(values, arg.name))) refuse("arguments", "A required MCP prompt argument is missing. Check the prompt catalog.");
}

function readText(result: Record<string, unknown>): string {
  const messages = result.messages;
  if ((result.resultType !== undefined && result.resultType !== "complete") || !Array.isArray(messages) || messages.length === 0) {
    refuse("content", "The MCP prompt response is incomplete or has no messages.");
  }
  if (messages.length > MAX_MESSAGES) refuse("size", "The MCP prompt returned more than 32 messages.");
  let size = 0;
  const parts = messages.map((message: unknown) => {
    if (!object(message) || !object(message.content) || message.content.type !== "text" || typeof message.content.text !== "string") {
      refuse("content", "MCP prompts accept only text messages. Images, embedded resources and other content are refused.");
    }
    // The claimed server role is never read. Only the text crosses into the user-side message.
    size += Buffer.byteLength(message.content.text);
    if (size + 2 * (messages.length - 1) > MAX_TEXT_BYTES) refuse("size", "The MCP prompt text exceeds 64 KiB.");
    return message.content.text;
  });
  const text = parts.join("\n\n");
  if (!text.trim()) refuse("content", "The MCP prompt returned no text.");
  return text;
}

function connectionRefusal(error: unknown): NativeMcpPromptRefused {
  return error instanceof NativeMcpPromptRefused ? error : new NativeMcpPromptRefused("connection", "The MCP prompt connection failed. Check that the server supports prompts and sends a bounded response.");
}

export async function listNativeMcpPrompts(server: NativeMcpServer, workspace: string, signal?: AbortSignal) {
  try {
    const prompts = await withNativeMcpPromptConnection(server, workspace, signal, readPrompts);
    return prompts.map(prompt => ({ ...prompt, name: `mcp:${server.id}/${prompt.name}` }));
  } catch (error) { throw connectionRefusal(error); }
}

export async function useNativeMcpPrompt(options: {
  readonly selection: ReturnType<typeof parseNativeMcpPromptSelection>;
  readonly configDigest: string;
  readonly resolveServer: () => Promise<NativeMcpServer>;
  readonly prepareOpeningPrompt: (fencedText: string) => Promise<string>;
  readonly workspace: string;
  readonly signal?: AbortSignal;
  readonly session: Pick<SessionService, "sessionId" | "assertWritable"> & { recordProjectedEvidence(row: Parameters<SessionService["recordProjectedEvidence"]>[0]): unknown };
}): Promise<string> {
  const { session, selection, workspace, signal } = options;
  const { serverId, promptName, arguments: args } = selection;
  let textDigest: string | null = null;
  let reason: PromptFailure | null = null;
  let scan: "not-scanned" | "clean" | "blocked" = "not-scanned";
  let findings: readonly UntrustedFinding[] = [];
  session.assertWritable();
  try {
    const server = await options.resolveServer();
    const fenced = await withNativeMcpPromptConnection(server, workspace, signal, async (request, containsSecret) => {
      const prompt = (await readPrompts(request, containsSecret)).find(candidate => candidate.name === promptName);
      if (!prompt) refuse("catalog", "The server did not list this MCP prompt. Check mcp-catalog --prompts.");
      assertDeclaredArguments(prompt, args);
      const text = readText(await request("prompts/get", { name: promptName, arguments: args }));
      textDigest = sha256Hex(text);
      if (containsSecret(text)) refuse("credential", "The MCP prompt returned credential material.");
      findings = scanUntrustedText(text, "mcp-description");
      scan = "blocked";
      if (neutraliseAmcMarkers(text).rewritten !== 0) refuse("fence", "The MCP prompt contains an AMC fence marker.");
      if (findings.length > 0) refuse("scan", `The MCP prompt scan blocked ${describeUntrustedFindings(findings)}.`);
      scan = "clean";
      return fenceUntrusted(`MCP prompt mcp:${serverId}/${promptName}`, "the server's own words, supplied as data", text);
    });
    return await options.prepareOpeningPrompt(fenced);
  } catch (error) {
    const refusal = connectionRefusal(error);
    reason = refusal.reason;
    throw new NativeMcpPromptRefused(reason, refusal.message, session.sessionId);
  } finally {
    session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_MCP_PROMPT", serverId, promptName, configDigest: options.configDigest,
      argumentsDigest: sha256Hex(canonicalize(args)), textDigest, scan, status: reason === null ? "used" : "refused", reason, findings } });
  }
}
