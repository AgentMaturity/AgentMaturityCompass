import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { isWithin } from "../utils/pathSafety.js";
import { commandEnv } from "../utils/providerKeys.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { CredentialsError } from "./credentialsErrors.js";

/**
 * A key that AMC does not keep: it asks the person's own password program for it (docs/KEY_PROGRAM.md). In the place of the
 * key, AMC's encrypted key store holds which program to start and its words. Only that store counts, never a variable or a
 * `.env` file, so no folder can name a program. AMC starts it as the person, without a shell, takes the first line of its
 * answer and keeps that in memory until this AMC ends. Nothing that the program writes is repeated anywhere.
 * Right before each start AMC looks where the written path leads now, and starts that file and no other (`fileToStart`).
 */
export const PASSWORD_PROGRAMS = ["1password", "bitwarden", "pass", "keychain", "own"] as const;
export type PasswordProgram = typeof PASSWORD_PROGRAMS[number];
export interface KeyProgram { readonly from: PasswordProgram; /** The whole path of the program, then its words. */ readonly argv: readonly string[] }

const MARK = "amc-asks-a-program:", MOST_MS = 30_000, MOST_BYTES = 16_384, FAILED_FOR_MS = 15_000, MOST_READ = 64 * 1_024;
const word = z.string().min(1).max(1_024).regex(/^[^\p{Cc}]+$/u);
const kept = z.strictObject({ from: z.enum(PASSWORD_PROGRAMS), argv: z.array(word).min(1).max(33) });

const KNOWN: Readonly<Record<Exclude<PasswordProgram, "own">, { readonly name: string; readonly program: string; readonly words: (item: string) => string[]; readonly form: RegExp; readonly like: string }>> = {
  "1password": { name: "1Password", program: "op", words: item => ["read", item], form: /^op:\/\/[^/]+\/.+/, like: "op://Private/OpenAI/credential" },
  bitwarden: { name: "Bitwarden", program: "bw", words: item => ["get", "password", item, "--nointeraction"], form: /^[^-]/, like: "OpenAI" },
  pass: { name: "pass", program: "pass", words: item => ["show", item], form: /^[^-]/, like: "ai/openai" },
  keychain: { name: "Keychain", program: "/usr/bin/security", words: item => ["find-generic-password", "-w", "-s", item], form: /^[^-]/, like: "OpenAI key" }
};

/**
 * No value stands in it. Of the words of an own command it names one alone, the word that AMC refuses with the place it read
 * it as, and only to a person who sets up or tests a key and reads it at once (`fileToStart`).
 */
export class KeyProgramError extends CredentialsError {
  constructor(message: string) { super("AMC_CREDENTIAL_PROGRAM", message); this.name = "KeyProgramError"; }
}

/** How AMC calls it in a sentence: "1Password", or the file name of the person's own program. */
export const programName = ({ from, argv }: KeyProgram): string => from === "own" ? basename(argv[0]!) : KNOWN[from].name;

const starts = (path: string): boolean => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } };
function found(program: string): string | null {
  if (program.includes("/")) return isAbsolute(program) && normalize(program) === program && starts(program) ? program : null;
  const folders = [...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];
  return folders.map(folder => join(folder, program)).find(starts) ?? null;
}

/** The place itself, behind every link. Null when nothing is there, or when AMC cannot look. */
const real = (path: string): string | null => { try { return realpathSync.native(path); } catch { return null; } };
/** True only when AMC sees that nothing stands there. A place that it cannot look at may hold something. */
const nothingAt = (path: string): boolean => {
  try { lstatSync(path); return false; }
  catch (error) { return ["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes((error as NodeJS.ErrnoException).code ?? ""); }
};
/** A place that AMC cannot look at does not count as a folder. */
const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };
/** Where each link on the way of this path stands, with the folder around it behind every other link. */
const linksOn = (path: string): readonly string[] => {
  const folder = dirname(path);
  if (folder === path) return [];
  const stands = join(realpathSync.native(folder), basename(path));
  return [...linksOn(folder), ...(lstatSync(stands).isSymbolicLink() ? [stands, ...linksOn(resolve(dirname(stands), readlinkSync(stands)))] : [])];
};
/**
 * Every place that a written path passes: the path as it is written, each link on its way, and where it leads. `end` is that
 * last place, or null when AMC cannot follow the path to an end. There is no place when nothing stands there.
 */
function places(written: string): { readonly all: readonly string[]; readonly end: string | null } {
  const end = real(written);
  try { if (end !== null) return { all: [written, ...linksOn(written), end], end }; } catch { /* it changed while AMC looked */ }
  return { all: nothingAt(written) ? [] : [written, join(real(dirname(written)) ?? dirname(written), basename(written))], end: null };
}

/** Does this place, or a folder above it, hold `.amc`? A folder that AMC cannot look into counts as holding it. */
function underAmc(place: string): boolean {
  for (let folder = place; ; folder = dirname(folder)) {
    if (!nothingAt(join(folder, ".amc"))) return true;
    if (dirname(folder) === folder) return false;
  }
}

/**
 * Which places an AI could change, and how a refusal names them. With the folder where the AIs work: every place in it, as
 * the folder is written and as it really stands. Without one (null): every place under a folder that holds `.amc`, because
 * AIs may work in each of those.
 */
function reachOfAis(workspace: string | null, name: string): { readonly there: (place: string) => boolean; readonly where: string } {
  if (workspace === null) return { there: underAmc, where: "under a folder that holds .amc, where AIs may work" };
  const folder = real(workspace), written = resolve(workspace);
  if (folder === null) throw new KeyProgramError(`AMC cannot look at the folder where your AIs work, so it does not start ${name}.`);
  return { there: place => isWithin(folder, place) || isWithin(written, place), where: "in the folder where your AIs work" };
}

/** The file that starts, and the PATH that it gets. */
interface Start { readonly file: string; readonly folders: string }
/**
 * AMC's own PATH for the program that starts. A script finds its interpreter (`#!/usr/bin/env node`) and its helpers there by
 * their bare names, so each folder in which `fileToStart` would refuse a program is left out, such as the `node_modules/.bin`
 * of the project that npx puts first. The others keep their order and stand there by their real names. A folder that is no
 * whole path is left out too, because the program starts in the home folder, and so is one whose name PATH would read as two.
 */
const foldersWithout = (there: (place: string) => boolean): string => (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).flatMap(folder => {
  const { all, end } = places(folder);
  return end === null || end.includes(delimiter) || all.some(there) ? [] : [end];
}).join(delimiter) || "/usr/bin:/bin"; // An empty PATH would mean the folder in which the program starts.

/**
 * The file that AMC starts for this program now: what the written path leads to at this moment, behind every link. AMC asks
 * this when the person chooses and again right before every start, because a link can lead somewhere else by then. It
 * refuses a program that an AI could change (`reachOfAis`): one whose path passes such a place, also when a link there leads
 * out again, and an own command with a word that is such a path. `workspace` is the folder where the AIs work, or null where
 * there is none. The same look gives the PATH for the program (`foldersWithout`).
 * `reader`: a person who sets up or tests a key reads which word it is. What a chat or the gateway is told goes into a
 * signed row or a log, so that sentence names no word and says where a person reads it.
 */
function fileToStart(program: KeyProgram, workspace: string | null, reader: "person" | "record"): Start {
  const [path, ...words] = program.argv, name = programName(program), { all, end } = places(path!);
  if (end === null) throw new KeyProgramError(`AMC cannot start ${name} any more. Look whether it is still on this computer.`);
  const { there, where } = reachOfAis(workspace, name);
  if (all.some(there)) throw new KeyProgramError(`This program, or a link on the way to it, stands ${where}, so an AI could change it. Choose one that stands outside.`);
  if (program.from === "own") for (const word of words) {
    // The program gets its words as they are, in the home folder, and some programs read ~/ as that folder. A word can name its
    // place after an equals sign too, as in --from=/place. A plain name without a slash, such as the one of a project, may be
    // the name of a folder as well: that alone is no path. AMC cannot tell the name of an entry with a slash from a path, so
    // the refusal says which word it read as which place.
    const place = [word, word.slice(word.indexOf("=") + 1)].flatMap(one => {
      const written = resolve(homedir(), one.replace(/^~(?=\/)/, ".")), hit = places(written).all.find(there);
      return hit !== undefined && (/[\\/]/.test(one) || !isFolder(written)) ? [hit] : [];
    })[0];
    if (place !== undefined) throw new KeyProgramError(reader === "record"
      ? `AMC read a word of this command as a place ${where}, so an AI could change it. To see which word it is, test the key under Connections or choose the program again.`
      : `AMC read the word "${cleanLabel(word)}" of this command as ${cleanLabel(place)}, which is ${where}, so an AI could change it. If this word is the name of an entry, write the entry in another way. If it is a file, name one that stands outside.`);
  }
  return { file: end, folders: foldersWithout(there) };
}

/**
 * What the person chose, with the whole written path of its program, so that a folder on the way cannot put another program
 * there later. The look that comes before every start refuses it here already (`fileToStart`). `words`: one name, or for an
 * own command the program and its words.
 */
export function keyProgram(from: PasswordProgram, words: readonly string[], workspace: string): KeyProgram {
  const typed = words.map(one => one.trim()).filter(one => one !== "");
  if (from === "keychain" && process.platform !== "darwin") throw new KeyProgramError("The Keychain is on a Mac only.");
  if (from !== "own" && (typed.length !== 1 || !KNOWN[from].form.test(typed[0]!))) throw new KeyProgramError(`Write the one name under which ${KNOWN[from].name} has the key, such as ${KNOWN[from].like}.`);
  if (typed.length === 0) throw new KeyProgramError("Write the program first, and each of its words on a line of its own.");
  const program = from === "own" ? typed[0]! : KNOWN[from].program, path = found(program);
  if (path === null) throw new KeyProgramError(from === "own" ? "AMC did not find this program. Write its whole path, such as /usr/local/bin/my-key." : `AMC did not find ${KNOWN[from].name} on this computer. It looks for the program ${program}.`);
  const parsed = kept.safeParse({ from, argv: [path, ...(from === "own" ? typed.slice(1) : KNOWN[from].words(typed[0]!))] });
  if (!parsed.success) throw new KeyProgramError("AMC cannot use these words. Write at most 32, without signs that cannot be seen.");
  fileToStart(parsed.data, workspace, "person");
  return parsed.data;
}

export const asStored = (program: KeyProgram): string => MARK + JSON.stringify(program);
/** Is this what stands in the key store in the place of a key? */
export const isProgramText = (raw: string): boolean => raw.startsWith(MARK);
export function programIn(raw: string): KeyProgram | null {
  if (!isProgramText(raw)) return null;
  try { return kept.parse(JSON.parse(raw.slice(MARK.length))); } catch { throw new KeyProgramError("AMC cannot read which password program holds this key. Choose it again."); }
}

/** Names of the person's own settings for these programs. A key of an AI company is not among them, nor a secret of AMC. */
const ITS_OWN = /^(?:OP_|BW_|BITWARDENCLI_|PASSWORD_STORE_|GNUPGHOME$|GPG_|XDG_|DBUS_SESSION_BUS_ADDRESS$|DISPLAY$|WAYLAND_DISPLAY$)/;
const ownNames = (env: NodeJS.ProcessEnv): Record<string, string> => Object.fromEntries(Object.entries(env).flatMap(([name, value]) => value !== undefined && ITS_OWN.test(name) ? [[name, value]] : []));

interface Answered { readonly error?: NodeJS.ErrnoException | undefined; readonly timedOut: boolean; readonly status: number | null; readonly stdout: string }
function lineOf(name: string, { error, timedOut, status, stdout }: Answered): string {
  if (timedOut) throw new KeyProgramError(`${name} did not answer within ${MOST_MS / 1000} seconds. Unlock it, then try again.`);
  if (error?.code === "ENOENT" || error?.code === "EACCES") throw new KeyProgramError(`AMC cannot start ${name} any more. Look whether it is still on this computer.`);
  if (error || status !== 0) throw new KeyProgramError(`${name} gave no key${typeof status === "number" ? ` and ended with code ${status}` : ""}. Unlock it, and look whether the name is right, then try again.`);
  const line = stdout.split(/\r?\n/, 1)[0]!.trim();
  if (line === "" || Buffer.byteLength(line) > MOST_BYTES || /\p{Cc}/u.test(line)) throw new KeyProgramError(`${name} answered, but its first line is not a key.`);
  return line;
}
/**
 * AMC starts the file that the written path leads to, and gives the written path as the program's own name. A program reads
 * that name. A file that begins with `#!` does not: the system starts its interpreter with the path of the started file in
 * that place, so such a script reads the path of the file itself.
 */
const started = (written: string, folders: string) => ({ argv0: written, env: { ...commandEnv(process.env), ...ownNames(process.env), PATH: folders }, cwd: homedir(), windowsHide: true });

/** The start comes from `fileToStart`, asked directly before. */
function ask(program: KeyProgram, { file, folders }: Start): string {
  const [path, ...words] = program.argv;
  // ponytail: this holds the program of one chat still while the person unlocks, at most half a minute and once in a run. The pages ask beside their work (`warmKey`).
  const { error, status, stdout } = spawnSync(file, words, { ...started(path!, folders), stdio: ["ignore", "pipe", "ignore"], timeout: MOST_MS, killSignal: "SIGKILL", maxBuffer: MOST_READ, encoding: "utf8" }), why = error as NodeJS.ErrnoException | undefined;
  return lineOf(programName(program), { error: why, timedOut: why?.code === "ETIMEDOUT", status, stdout: stdout ?? "" });
}
/** The same without holding this AMC still. What came is remembered as in `keyFrom`. */
async function askBeside(program: KeyProgram, { file, folders }: Start): Promise<string> {
  const [path, ...words] = program.argv;
  const answered = await new Promise<Answered>(done => {
    let stdout = "", bytes = 0, timedOut = false, ended = false;
    const child = spawn(file, words, { ...started(path!, folders), stdio: ["ignore", "pipe", "ignore"] }), timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); finish(null); }, MOST_MS);
    const finish = (status: number | null, error?: NodeJS.ErrnoException) => { if (ended) return; ended = true; clearTimeout(timer); child.stdout.destroy(); done({ error, timedOut, status, stdout }); };
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      bytes += Buffer.byteLength(part);
      if (bytes > MOST_READ) { child.kill("SIGKILL"); finish(null); return; }
      stdout += part;
    });
    child.once("error", error => { finish(null, error); });
    child.once("close", status => { finish(status); });
  });
  return lineOf(programName(program), answered);
}

/**
 * Until this AMC ends, and nowhere but here. A no of the program counts for a few seconds, so that one question does not open
 * several windows. What `fileToStart` refuses is not kept: it belongs to one folder, and it is asked again before each start.
 * `workspace`: the folder where the AIs work now, or null where there is none (`reachOfAis`).
 */
const answers = new Map<string, { readonly key: string } | { readonly no: string; readonly until: number }>();
export function keyFrom(program: KeyProgram, workspace: string | null): string {
  const id = sha256Hex(JSON.stringify(program)), had = answers.get(id);
  if (had !== undefined && "key" in had) return had.key;
  if (had !== undefined && had.until > Date.now()) throw new KeyProgramError(had.no);
  const start = fileToStart(program, workspace, "record");
  try { return remember(id, ask(program, start)); } catch (error) { return forget(id, error); }
}
const remember = (id: string, key: string): string => { answers.set(id, { key }); return key; };
function forget(id: string, error: unknown): never {
  if (error instanceof KeyProgramError) answers.set(id, { no: error.message, until: Date.now() + FAILED_FOR_MS });
  throw error;
}
/** Starts the program again, beside the other work of this AMC, and gives back what it says now. `workspace`: the folder where the AIs work now. */
export async function warmKey(program: KeyProgram, workspace: string): Promise<string> {
  const id = sha256Hex(JSON.stringify(program)), start = fileToStart(program, workspace, "person");
  try { return remember(id, await askBeside(program, start)); } catch (error) { return forget(id, error); }
}
