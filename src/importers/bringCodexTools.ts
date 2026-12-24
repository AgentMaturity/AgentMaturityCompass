import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { StepRefusal } from "../studio/localOwner.js";
import { stripProviderKeys } from "../utils/providerKeys.js";
import type { BringSource } from "./bringTypes.js";

/**
 * The tool programs that Codex knows. Their list stands in a kind of file that AMC does not read, so the person's own Codex
 * is asked for it, only after a press. Codex prints the values of settings too, and those can be keys: the names alone stay,
 * the values end in `entryOf`. The list lives in memory until AMC stops, so looking again does not ask Codex again.
 */
export const CODEX_ASKS = "AMC starts your own Codex and asks for its list. Codex then asks each address on it whether it wants a sign-in. AMC itself calls nobody.";
const NO_LIST = "Codex did not give a list that AMC can read. Nothing was copied. Add each one with amc mcp add.";
const LIMIT_MS = 30_000, LIST_BYTES = 4 * 1024 * 1024;

type Fields = Readonly<Record<string, unknown>>;
type Tool = Pick<BringSource, "entry" | "notes" | "literal">;
const lists = new Map<string, ReadonlyMap<string, Tool>>();
/** What Codex answered last, or null when nobody asked it yet. */
export const codexTools = (folder: string): ReadonlyMap<string, Tool> | null => lists.get(folder) ?? null;

/** The program `codex`, as a terminal would find it. Never one from the folder that is open: a project could put its own there. */
function findCodex(workspace: string): string | null {
  const open = realpathSync(workspace) + sep, name = process.platform === "win32" ? "codex.exe" : "codex";
  for (const folder of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    try {
      const place = join(folder, name), file = realpathSync(place);
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile() && ![place, file].some(one => one.startsWith(open))) return place;
    } catch { /* Not in this folder. */ }
  }
  return null;
}

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const named = (names: readonly unknown[]): Record<string, string> => Object.fromEntries(names.filter(name => typeof name === "string").map(name => [name, ""]));
const namesOf = (value: unknown): string[] => isFields(value) ? Object.keys(value) : [];
/** The names of the settings that hold something. AMC says that they stay behind, and their values are not kept. */
const set = (fields: Fields): Record<string, true> => Object.fromEntries(Object.entries(fields)
  .filter(([, value]) => value !== null && value !== false && (typeof value !== "object" || Object.keys(value).length > 0)).map(([name]) => [name, true]));

/** One tool program in the form that `planTool` reads, without any value of `env` or a header. */
function entryOf({ name: _name, transport, enabled, disabled_reason: _reason, auth_status: _sign, ...more }: Fields): Tool {
  const { type, command, args, env, env_vars, url, http_headers, env_http_headers, bearer_token_env_var: bearer, http_headers_helper, http_headers_helper_env_vars: _vars, ...rest } = isFields(transport) ? transport : {};
  const others = { ...set(more), ...set(rest), ...(typeof http_headers_helper === "string" ? { headersHelper: true } : {}) };
  const passed = Array.isArray(env_vars) ? env_vars.map((one: unknown) => isFields(one) ? one.name : one) : [];
  const entry = type === "stdio" ? { type, command, args: args ?? [], env: named([...namesOf(env), ...passed]), ...others }
    : { type: type === "streamable_http" ? "http" : type, url, headers: named([...(bearer ? ["Authorization"] : []), ...namesOf(http_headers), ...namesOf(env_http_headers)]), ...others };
  return { entry, literal: true, notes: [
    ...(enabled === false ? ["It is switched off in Codex. In AMC it is off too, until you allow its tools."] : []),
    ...(bearer ? ["Codex puts the word Bearer before its key by itself. In AMC, save the word, a space and then the key."] : [])] };
}

/** Starts the person's Codex once and keeps the names it answers. Throws one fixed sentence for whatever goes wrong: what Codex said can hold a key. */
export async function askCodex(folder: string, workspace: string, limitMs = LIMIT_MS): Promise<number> {
  const refused = new StepRefusal(409, "BRING_NO_LIST", NO_LIST), codex = findCodex(workspace);
  if (codex === null) throw refused;
  try {
    // Not started in the open folder, so nothing of a project is on the list.
    const { stdout } = await promisify(execFile)(codex, ["mcp", "list", "--json"], { cwd: dirname(folder), env: { ...stripProviderKeys(process.env), CODEX_HOME: folder },
      timeout: limitMs, killSignal: "SIGKILL", maxBuffer: LIST_BYTES, windowsHide: true, shell: false });
    const list: unknown = JSON.parse(stdout);
    if (!Array.isArray(list) || !list.every((one): one is Fields => isFields(one) && typeof one.name === "string" && isFields(one.transport))) throw refused;
    lists.set(folder, new Map(list.map(one => [one.name as string, entryOf(one)])));
    return list.length;
  } catch { throw refused; }
}
