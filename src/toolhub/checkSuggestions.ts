/**
 * HL-07: `amc tools checks suggest`. Proposes after-edit checks from which fixed files exist at the workspace root. Every
 * command comes from the fixed table below; no string from a repository file is copied into a command. A `package.json`
 * script is proposed only under one of the fixed names, and its body is shown as data, never used.
 */
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { freezeNativeValidationPlan } from "../agent/nativeValidation.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { commandVerdict, loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, toolsConfigPath } from "./toolhubValidators.js";
import { toolsConfigSchema, type ToolsConfig } from "./toolsSchema.js";

const MAX_FILE_BYTES = 256 * 1024;
const SHOWN_SCRIPT_CHARS = 200;
const MAX_CHECKS = 8;
const CHECK_TIMEOUT_MS = 120_000;
/** In the order in which they run: what tidies the files comes before what looks at them. */
const SCRIPT_NAMES = ["format", "lint:fix", "typecheck", "lint", "test", "build"] as const;
/** These write. So a person ticks them, and no form ticks them beforehand. */
const WRITES: ReadonlySet<string> = new Set(["format", "lint-fix"]);
const WRITES_NOTE = "It can change files that the AI did not touch.";
/** Whether one of these checks can say that work is done. What only tidies the files passes at any time. */
export const tellsWhenDone = (checks: readonly { readonly id: string }[]): boolean => checks.some(({ id }) => !WRITES.has(id));
const FILES = ["package.json", "go.mod", "Cargo.toml", "pyproject.toml", "Makefile"] as const;

export interface CheckSuggestion {
  readonly id: string;
  readonly title: string;
  readonly command: string;
  readonly timeoutMs: number;
  readonly source: string;
  /** The script body, one line, controls escaped, cut at 200 characters with a mark. Shown only. */
  readonly shownScript?: string;
  /** The `pre<name>` and `post<name>` script bodies, shown the same way. */
  readonly shownPre?: string;
  readonly shownPost?: string;
  /** What a person has to know before the yes. A check with a note is never ticked beforehand. */
  readonly note?: string;
  /** What the signed bash entry's command checks say about the command; null when the policy was not read. */
  readonly preflight: { readonly ok: boolean; readonly reason: string } | null;
}
export interface ChecksSuggestReport {
  readonly schemaVersion: "amc.tools-checks-suggest/v1";
  readonly toolsFile: { readonly path: string; readonly status: "verified" | "missing" | "unverified"; readonly reason: string | null };
  readonly currentChecks: readonly string[];
  readonly files: readonly { readonly name: string; readonly status: "read" | "absent" | "symlink-refused" | "too-large" | "not-a-file" | "unreadable" }[];
  readonly suggestions: readonly CheckSuggestion[];
  /** Ids a row of the table proposed that an earlier row or an existing check already uses. */
  readonly skipped: readonly { readonly id: string; readonly source: string; readonly why: "id-taken" }[];
}

type FileStatus = ChecksSuggestReport["files"][number]["status"];
/** A root file read without following a symlink and only up to the cap; anything else is not read. */
function readRootFile(workspace: string, name: string): { status: FileStatus; text: string | null } {
  const path = join(workspace, name);
  let stat;
  try { stat = lstatSync(path); } catch { return { status: "absent", text: null }; }
  if (stat.isSymbolicLink()) return { status: "symlink-refused", text: null };
  if (!stat.isFile()) return { status: "not-a-file", text: null };
  if (stat.size > MAX_FILE_BYTES) return { status: "too-large", text: null };
  try { return { status: "read", text: readFileBounded(path, MAX_FILE_BYTES).toString("utf8") }; } catch { return { status: "unreadable", text: null }; }
}
/** Present at the root as itself (a lock file is never read). */
const presentAtRoot = (workspace: string, name: string): boolean => { try { lstatSync(join(workspace, name)); return true; } catch { return false; } };

/** One line: oneLineText escapes controls and bidi marks; U+2028 and U+2029, which it leaves, are escaped here. */
function shownScript(body: string): string {
  const line = oneLineText(body, SHOWN_SCRIPT_CHARS).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return `${line}${body.length > SHOWN_SCRIPT_CHARS ? " [cut]" : ""}`;
}

type Row = { id: string; title: string; command: string; source: string; shownScript?: string; shownPre?: string; shownPost?: string };
function packageRows(workspace: string, text: string): Row[] {
  let scripts: unknown;
  try { scripts = (JSON.parse(text) as { scripts?: unknown } | null)?.scripts; } catch { return []; }
  if (scripts === null || typeof scripts !== "object" || Array.isArray(scripts)) return [];
  const pm = presentAtRoot(workspace, "pnpm-lock.yaml") ? "pnpm" : presentAtRoot(workspace, "yarn.lock") ? "yarn" : "npm";
  const rows: Row[] = [];
  const script = (name: string): string | undefined => {
    const body = Object.hasOwn(scripts, name) ? (scripts as Record<string, unknown>)[name] : undefined;
    return typeof body === "string" ? shownScript(body) : undefined;
  };
  for (const name of SCRIPT_NAMES) {
    const shown = script(name), pre = script(`pre${name}`), post = script(`post${name}`);
    if (shown !== undefined) rows.push({ id: name.replace(":", "-"), title: `${pm} run ${name}`, command: `${pm} run ${name}`, source: `package.json scripts.${name}`, shownScript: shown,
      ...(pre === undefined ? {} : { shownPre: pre }), ...(post === undefined ? {} : { shownPost: post }) });
  }
  return rows;
}
const fixed = (source: string, rows: readonly (readonly [string, string])[]): Row[] => rows.map(([id, command]) => ({ id, title: command, command, source }));
function pythonRows(text: string): Row[] {
  const has = (section: string) => new RegExp(`^\\[tool\\.${section}[\\].]`, "m").test(text);
  return fixed("pyproject.toml", ([["black", "format", "python -m black ."], ["pytest", "test", "python -m pytest"], ["mypy", "typecheck", "python -m mypy ."], ["ruff", "lint", "python -m ruff check ."]] as const)
    .filter(([section]) => has(section)).map(([, id, command]) => [id, command] as const));
}
function makeRows(text: string): Row[] {
  return fixed("Makefile", ([["test", "make test"], ["lint", "make lint"]] as [string, string][]).filter(([id]) => new RegExp(`^${id}[ \\t]*::?(?![:=])`, "m").test(text)));
}

/** The report for `workspace`: which fixed files were read, and the proposals not already among the signed checks. */
export function suggestChecks(workspace: string): ChecksSuggestReport {
  const path = toolsConfigPath(workspace);
  const snapshot = existsSync(path) ? loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true }) : null;
  const config: ToolsConfig | null = snapshot?.config ?? null;
  const current = config?.tools.afterEdits?.checks.map(check => check.id) ?? [];
  const files: { name: string; status: FileStatus }[] = [];
  const rows: Row[] = [];
  for (const name of FILES) {
    const file = readRootFile(workspace, name);
    files.push({ name, status: file.status });
    if (file.text === null) continue;
    if (name === "package.json") rows.push(...packageRows(workspace, file.text));
    else if (name === "go.mod") rows.push(...fixed(name, [["vet", "go vet ./..."], ["test", "go test ./..."], ["build", "go build ./..."]]));
    else if (name === "Cargo.toml") rows.push(...fixed(name, [["check", "cargo check"], ["lint", "cargo clippy"], ["test", "cargo test"]]));
    else if (name === "pyproject.toml") rows.push(...pythonRows(file.text));
    else rows.push(...makeRows(file.text));
  }
  const bash = config?.tools.allowedTools.find(tool => tool.name === "bash");
  const taken = new Set(current);
  const suggestions: CheckSuggestion[] = [];
  const skipped: { id: string; source: string; why: "id-taken" }[] = [];
  // ponytail: first row wins an id (package.json, go.mod, Cargo.toml, pyproject.toml, Makefile); a mixed repo loses the later rows' checks. Prefix ids if that matters.
  for (const row of rows) {
    if (taken.has(row.id)) { skipped.push({ id: row.id, source: row.source, why: "id-taken" }); continue; }
    taken.add(row.id);
    const verdict = config === null ? null : bash === undefined ? { ok: false, reason: "the signed policy has no bash entry" }
      : commandVerdict(bash, { command: row.command, timeoutMs: CHECK_TIMEOUT_MS });
    suggestions.push({ ...row, timeoutMs: CHECK_TIMEOUT_MS, ...(WRITES.has(row.id) ? { note: WRITES_NOTE } : {}),
      preflight: verdict === null ? null : verdict.ok ? { ok: true, reason: "not refused by the bash entry's command checks" } : { ok: false, reason: verdict.reason } });
  }
  const status = snapshot === null ? "missing" : config === null ? "unverified" : "verified";
  return { schemaVersion: "amc.tools-checks-suggest/v1", toolsFile: { path, status, reason: snapshot?.reason ?? (status === "missing" ? "tools config missing" : null) },
    currentChecks: current, files, suggestions, skipped };
}

/** Why `--write` wrote nothing; the message is AMC's own text. */
export class ChecksWriteRefused extends Error { constructor(message: string) { super(message); this.name = "ChecksWriteRefused"; } }

type NewCheck = Pick<CheckSuggestion, "id" | "title" | "command" | "timeoutMs">;
/** What tidies the files runs before every other check, so a test reads the tidy files. The rest goes to the end. */
const placed = <T>(chosen: readonly NewCheck[], there: readonly T[], as: (check: NewCheck) => T): T[] =>
  [...chosen.filter(({ id }) => WRITES.has(id)).map(as), ...there, ...chosen.filter(({ id }) => !WRITES.has(id)).map(as)];

/** The verified bytes with `chosen` added to `tools.afterEdits.checks`; every other node, comment and key is kept. */
function withChecks(verified: Buffer, chosen: readonly NewCheck[]): Buffer {
  const doc = YAML.parseDocument(verified.toString("utf8"));
  if (doc.errors.length > 0) throw new ChecksWriteRefused("The tools policy did not parse as YAML.");
  const at = ["tools", "afterEdits", "checks"];
  // The kind "static" is the first in line. AMC refuses a list in which a later kind comes first.
  const row = ({ id, title, command, timeoutMs }: NewCheck) => ({ id, title, command, timeoutMs, ...(WRITES.has(id) ? { layer: "static" } : {}) });
  try {
    const list = doc.getIn(at);
    if (YAML.isSeq(list)) list.items = placed<unknown>(chosen, list.items, check => doc.createNode(row(check)));
    else doc.setIn(at, doc.createNode(placed(chosen, [], row)));
  } catch (error) { throw new ChecksWriteRefused(`The tools policy could not be edited: ${oneLineText(error instanceof Error ? error.message : String(error), 200)}.`); }
  return Buffer.from(doc.toString(), "utf8");
}

/**
 * HL-07 `--write`: adds `chosen` to the signed checks and signs. Refused when the file is missing, does not verify, an id
 * exists, the list would pass 8, or the merged list fails the freezer the runtime uses.
 */
export async function writeSuggestedChecks(workspace: string, chosen: readonly NewCheck[]): Promise<{ configPath: string; checks: readonly string[] }> {
  const path = toolsConfigPath(workspace);
  if (!existsSync(path)) throw new ChecksWriteRefused("This folder has no AMC tool policy (.amc/tools.yaml); run amc init --coding first.");
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  if (!snapshot.signatureValid || snapshot.config === null || snapshot.digestSha256 === null)
    throw new ChecksWriteRefused(`The tool policy (.amc/tools.yaml) does not verify (${snapshot.reason ?? "unknown reason"}), so AMC does not sign it with new checks. Review it and run amc tools sign first.`);
  const verified = readFileSync(path);
  if (sha256Hex(verified) !== snapshot.digestSha256) throw new ChecksWriteRefused("The tool policy changed while it was read; run the command again.");
  const existing = snapshot.config.tools.afterEdits?.checks ?? [];
  const clash = chosen.find(check => existing.some(row => row.id === check.id));
  if (clash !== undefined) throw new ChecksWriteRefused(`A check with id ${clash.id} exists already.`);
  if (existing.length + chosen.length > MAX_CHECKS) throw new ChecksWriteRefused(`The list would hold ${existing.length + chosen.length} checks; at most ${MAX_CHECKS} are allowed.`);
  const bytes = withChecks(verified, chosen);
  const expected = placed(chosen, existing.map(row => row.id), row => row.id);
  const readBack = (YAML.parse(bytes.toString("utf8")) as { tools?: { afterEdits?: { checks?: { id?: unknown }[] } } } | null)?.tools?.afterEdits?.checks;
  if (!Array.isArray(readBack) || readBack.map(row => row?.id).join("\n") !== expected.join("\n"))
    throw new ChecksWriteRefused("The edited tools policy does not read back with the new checks.");
  let merged;
  try { merged = toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown).tools.afterEdits?.checks ?? []; }
  catch { throw new ChecksWriteRefused("The edited tools policy does not pass the tools schema."); }
  try { freezeNativeValidationPlan({ configSha256: sha256Hex(bytes), checks: merged.map(check => ({ ...check, timeoutMs: check.timeoutMs ?? CHECK_TIMEOUT_MS })) }); }
  catch { throw new ChecksWriteRefused("The merged check list fails the validation AMC runs before it uses a check list."); }
  const unchanged = () => {
    const now = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
    if (!now.signatureValid || now.digestSha256 !== snapshot.digestSha256) throw new Error("tools policy changed before the checks were signed");
  };
  let prepared;
  try { prepared = await prepareToolsConfigPair(workspace, bytes, { assertInputsCurrent: unchanged }); }
  catch (error) { throw new ChecksWriteRefused(`Signing failed before anything was written: ${oneLineText(error instanceof Error ? error.message : String(error), 200)}.`); }
  prepared.publish();
  return { configPath: path, checks: expected };
}
