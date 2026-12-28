import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { defineTool } from "../toolRegistry.js";
import type { ToolDefinition, ToolExecution } from "../toolTypes.js";
import type { SearchWorkerInput, SearchResult } from "./grepWorker.js";
import { insideWorkspace } from "./fsTools.js";
import { runPinnedSearch } from "../../toolhub/toolhubExecutors/pinnedRead.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import type { PathRules } from "./grepScan.js";
import type { HeldSearchJob } from "./heldSearch.js";
import { confinedRoot } from "./workspacePath.js";
import { lookIn } from "../chatCopy.js";
import { copyPlace } from "../../toolhub/copyPlaces.js";

/**
 * Search tools (P4.3).
 *
 * Search returns capped inline results with explicit truncation notices.
 * Callers can narrow a query without retrieving an unbounded source listing.
 *
 * Reporting is the half that makes capping honest. A truncated result that
 * does not say it was truncated is a claim about the codebase that was never
 * checked — the model concludes "there are three matches" when there were four
 * hundred. Every cap here names what it dropped.
 *
 * INDEPENDENT CAPS, BECAUSE ONE IS NOT ENOUGH. A match limit alone is defeated by a
 * single 50 MB minified line; a byte limit alone lets a million one-character
 * matches through. Files walked, matches returned, and bytes emitted are
 * bounded separately. Grep also bounds input bytes. Both tools run the entire
 * walk and matching in a worker, so regex backtracking cannot block cancellation.
 */

const globArgs = z.object({
  pattern: z.string().min(1),
  path: z.string().min(1).optional(),
  includeIgnored: z.boolean().default(false),
  sortBy: z.enum(["name", "mtime"]).default("name"),
  timeoutMs: z.number().int().positive().max(10_000).default(10_000),
  maxResults: z.number().int().positive().max(5_000).default(200)
});

const grepArgs = z.object({
  pattern: z.string().min(1),
  path: z.string().min(1).optional(),
  /** Optional glob narrowing which files are searched. */
  include: z.string().optional(),
  includeIgnored: z.boolean().default(false),
  caseInsensitive: z.boolean().default(false),
  fixedStrings: z.boolean().default(false),
  multiline: z.boolean().default(false),
  context: z.number().int().min(0).max(10).default(0),
  mode: z.enum(["content", "files", "count"]).default("content"),
  offset: z.number().int().min(0).max(100_000).default(0),
  timeoutMs: z.number().int().positive().max(10_000).default(10_000),
  maxScannedBytes: z.number().int().positive().max(100_000_000).default(20_000_000),
  maxResults: z.number().int().positive().max(2_000).default(100),
  maxBytes: z.number().int().positive().max(2_000_000).default(100_000)
});

/** The deadline covers worker startup, the walk, reads and every regex test. */
/** A confined search: the attempt folder held by its saved identity, paths still shown workspace-relative. */
function confinedSearch(workspace: string, boundary: NonNullable<ToolExecution["fileBoundary"]>, kind: "grep" | "glob", args: { readonly timeoutMs: number; readonly maxBytes?: number }): SearchResult {
  const root = confinedRoot(boundary);
  const maxAnswer = args.maxBytes ?? 1024 * 1024; // glob has no byte cap of its own: its answer is a capped list of paths
  const job: HeldSearchJob = { kind, args: args as unknown as Record<string, unknown>, root, workspace: realpathSync.native(workspace) };
  // A failure is a refusal, never a widened search.
  try { return JSON.parse(runPinnedSearch(root, job, maxAnswer, args.timeoutMs + 2_000).toString("utf8")) as SearchResult; }
  catch (error) { return { ok: false, output: `[amc: the confined search did not complete (${error instanceof Error ? error.message : String(error)}); no results]` }; }
}

/**
 * What the signed tool list closes to a text search: the paths of `fs.read`, because a search shows what a file holds, and
 * those of `grep` itself. Null when the list does not verify. A folder without `.amc` has no list; there only the files that
 * AMC always keeps closed stay closed.
 */
function searchRules(workspace: string): readonly PathRules[] | null {
  if (!existsSync(join(workspace, ".amc"))) return [];
  try {
    const { config } = loadVerifiedToolsConfigSnapshot(workspace); // null unless the signature is valid
    if (config === null) return null;
    const rows = config.tools.allowedTools.filter(({ name }) => name === "fs.read" || name === "grep").map(({ allow, deny }) => ({ allow: allow?.paths ?? [], deny: deny?.paths ?? [] }));
    return [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()]; // every file is asked about each row, so two equal ones count once
  } catch { return null; }
}

/** Every search runs here: in a worker with no environment, under a memory cap and the caller's deadline. */
export function searchInWorker(input: SearchWorkerInput, signal?: AbortSignal): Promise<SearchResult> {
  const cancelled = (): SearchResult => ({ ok: false, output: "[amc: search cancelled; results incomplete]" });
  if (signal?.aborted) return Promise.resolve(cancelled());
  const worker = new Worker(new URL("./grepWorker.js", import.meta.url), {
    workerData: input,
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128 }
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: SearchResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void worker.terminate().then(() => resolve(result), () => resolve(result));
    };
    const abort = (): void => finish(cancelled());
    const timer = setTimeout(() => finish({
      ok: false,
      timedOut: true,
      output: `[amc: search exceeded ${input.args.timeoutMs} ms; results incomplete]`
    }), input.args.timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    worker.once("message", (result: SearchResult) => finish(result));
    worker.once("error", (error: Error) => finish({ ok: false, output: `[amc: search failed: ${error.message}; results incomplete]` }));
    worker.once("exit", () => finish({ ok: false, output: "[amc: search worker exited without a result; results incomplete]" }));
  });
}

/** `copy`: the copy of the folder that the chat works in. The search then takes the top of the copy for its folder (../chatCopy.ts). */
export function searchTools(copy?: string): readonly ToolDefinition[] {
  return [
    defineTool({
      name: "glob",
      argumentDrift: {},
      actionClass: "READ_ONLY",
      description: "List workspace files matching a glob pattern (* within a segment, ** across segments), by name or newest first.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "e.g. **/*.ts" },
          path: { type: "string", description: "workspace-relative directory to search (default workspace root); results remain workspace-relative" },
          maxResults: { type: "integer" },
          includeIgnored: { type: "boolean", description: "include files excluded by repository ignore rules" },
          sortBy: { type: "string", enum: ["name", "mtime"], description: "name (default, deterministic walk order) or mtime (newest first)" },
          timeoutMs: { type: "integer", minimum: 1, maximum: 10000, description: "deadline for the entire search, in milliseconds" }
        },
        required: ["pattern"]
      },
      body: (execution) => {
        const args = globArgs.parse(execution.arguments);
        if (args.path === undefined && execution.fileBoundary !== undefined) throw new Error("a confined call names a path inside its folder");
        const place = copy === undefined ? undefined : lookIn(execution.workspace, args.path ?? ".", copy);
        if (args.path !== undefined) args.path = place?.rel ?? insideWorkspace(execution.workspace, args.path, execution.fileBoundary).rel;
        // HP-36 fifth review: a confined search walks inside the held attempt folder, in its own child.
        if (execution.fileBoundary !== undefined) return Promise.resolve(confinedSearch(execution.workspace, execution.fileBoundary, "glob", args));
        return searchInWorker({ kind: "glob", workspace: place?.folder ?? execution.workspace, args: { ...args, times: true } }, execution.signal);
      }
    }),

    defineTool({
      name: "grep",
      argumentDrift: {},
      actionClass: "READ_ONLY",
      description: "Search workspace file contents for a regular expression. Output modes content (path:line:text, with optional " +
        "context lines as path-line-text and -- between groups), files (paths only) or count (path:count). Results are capped, " +
        "paged with offset, and say so. Name path; . is the whole folder. Files that usually hold keys, and files this chat may not read, are left out and counted.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "JavaScript (ECMAScript) regular expression, not ripgrep syntax; a literal string with fixedStrings" },
          path: { type: "string", description: "workspace-relative directory to search, . for the whole folder; results remain workspace-relative" },
          include: { type: "string", description: "glob narrowing which files are searched" },
          includeIgnored: { type: "boolean", description: "include files excluded by repository ignore rules" },
          caseInsensitive: { type: "boolean" },
          fixedStrings: { type: "boolean", description: "match the pattern literally" },
          multiline: { type: "boolean", description: "test the pattern against the whole file (dot matches newlines); each match is reported at its first line" },
          context: { type: "integer", minimum: 0, maximum: 10, description: "lines of context before and after each match" },
          mode: { type: "string", enum: ["content", "files", "count"], description: "content (default), files (unique paths) or count (path:count)" },
          offset: { type: "integer", minimum: 0, description: "skip this many matches (files in files mode) before returning up to maxResults" },
          timeoutMs: { type: "integer", minimum: 1, maximum: 10000, description: "deadline for the entire search, in milliseconds" },
          maxScannedBytes: { type: "integer", minimum: 1, maximum: 100000000, description: "maximum file-content bytes scanned, excluding bounded ignore metadata" },
          maxResults: { type: "integer" },
          maxBytes: { type: "integer" }
        },
        required: ["pattern"]
      },
      body: (execution) => {
        const parsed = grepArgs.parse(execution.arguments), rules = searchRules(execution.workspace);
        if (rules === null) return Promise.resolve({ ok: false, output: "[amc: The rules of this folder could not be checked. Nothing was searched.]" });
        const args = { ...parsed, rules, ...(copy === undefined ? {} : { under: copyPlace(copy) }) };
        if (args.path === undefined && execution.fileBoundary !== undefined) throw new Error("a confined call names a path inside its folder");
        const place = copy === undefined ? undefined : lookIn(execution.workspace, args.path ?? ".", copy);
        if (args.path !== undefined) args.path = place?.rel ?? insideWorkspace(execution.workspace, args.path, execution.fileBoundary).rel;
        // HP-36 fifth review: a confined search walks inside the held attempt folder, in its own child.
        if (execution.fileBoundary !== undefined) return Promise.resolve(confinedSearch(execution.workspace, execution.fileBoundary, "grep", args));
        return searchInWorker({ kind: "grep", workspace: place?.folder ?? execution.workspace, args }, execution.signal);
      }
    })
  ];
}
