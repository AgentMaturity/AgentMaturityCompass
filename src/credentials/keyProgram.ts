import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { commandEnv } from "../utils/providerKeys.js";
import { CredentialsError } from "./credentialsErrors.js";

/**
 * A key that AMC does not keep: it asks the person's own password program for it (docs/KEY_PROGRAM.md). In the place of the
 * key, AMC's encrypted key store holds which program to start and its words. Only that store counts, never a variable or a
 * `.env` file, so no folder can name a program. AMC starts it as the person, without a shell, takes the first line of its
 * answer and keeps that in memory until this AMC ends. Nothing that the program writes is repeated anywhere.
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

/** No word of the program stands in it, and no value. */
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

/** What the person chose, checked and with the whole path, so that a folder on the way cannot put another program there later. `words`: one name, or for an own command the program and its words. */
export function keyProgram(from: PasswordProgram, words: readonly string[], workspace: string): KeyProgram {
  const typed = words.map(one => one.trim()).filter(one => one !== "");
  if (from === "keychain" && process.platform !== "darwin") throw new KeyProgramError("The Keychain is on a Mac only.");
  if (from !== "own" && (typed.length !== 1 || !KNOWN[from].form.test(typed[0]!))) throw new KeyProgramError(`Write the one name under which ${KNOWN[from].name} has the key, such as ${KNOWN[from].like}.`);
  if (typed.length === 0) throw new KeyProgramError("Write the program first, and each of its words on a line of its own.");
  const program = from === "own" ? typed[0]! : KNOWN[from].program, path = found(program);
  if (path === null) throw new KeyProgramError(from === "own" ? "AMC did not find this program. Write its whole path, such as /usr/local/bin/my-key." : `AMC did not find ${KNOWN[from].name} on this computer. It looks for the program ${program}.`);
  const real = (one: string): string => { try { return realpathSync(one); } catch { return one; } };
  if (`${path}/`.startsWith(`${normalize(workspace)}/`) || real(path).startsWith(`${real(workspace)}/`)) throw new KeyProgramError("This program stands in the folder where your AIs work, so an AI could change it. Choose one that stands outside.");
  const parsed = kept.safeParse({ from, argv: [path, ...(from === "own" ? typed.slice(1) : KNOWN[from].words(typed[0]!))] });
  if (!parsed.success) throw new KeyProgramError("AMC cannot use these words. Write at most 32, without signs that cannot be seen.");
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
const started = () => ({ env: { ...commandEnv(process.env), ...ownNames(process.env) }, cwd: homedir(), windowsHide: true });

function ask(program: KeyProgram): string {
  const [path, ...words] = program.argv;
  // ponytail: this holds the program of one chat still while the person unlocks, at most half a minute and once in a run. The pages ask beside their work (`warmKey`).
  const { error, status, stdout } = spawnSync(path!, words, { ...started(), stdio: ["ignore", "pipe", "ignore"], timeout: MOST_MS, killSignal: "SIGKILL", maxBuffer: MOST_READ, encoding: "utf8" }), why = error as NodeJS.ErrnoException | undefined;
  return lineOf(programName(program), { error: why, timedOut: why?.code === "ETIMEDOUT", status, stdout: stdout ?? "" });
}
/** The same without holding this AMC still. What came is remembered as in `keyFrom`. */
async function askBeside(program: KeyProgram): Promise<string> {
  const [path, ...words] = program.argv;
  const answered = await new Promise<Answered>(done => {
    let stdout = "", timedOut = false, ended = false;
    const child = spawn(path!, words, { ...started(), stdio: ["ignore", "pipe", "ignore"] }), timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); finish(null); }, MOST_MS);
    const finish = (status: number | null, error?: NodeJS.ErrnoException) => { if (ended) return; ended = true; clearTimeout(timer); child.stdout.destroy(); done({ error, timedOut, status, stdout }); };
    child.stdout.setEncoding("utf8").on("data", (part: string) => { stdout += part; if (stdout.length > MOST_READ) { child.kill("SIGKILL"); finish(null); } });
    child.once("error", error => { finish(null, error); });
    child.once("close", status => { finish(status); });
  });
  return lineOf(programName(program), answered);
}

/** Until this AMC ends, and nowhere but here. A no counts for a few seconds, so that one question does not open several windows. */
const answers = new Map<string, { readonly key: string } | { readonly no: string; readonly until: number }>();
export function keyFrom(program: KeyProgram): string {
  const id = sha256Hex(JSON.stringify(program)), had = answers.get(id);
  if (had !== undefined && "key" in had) return had.key;
  if (had !== undefined && had.until > Date.now()) throw new KeyProgramError(had.no);
  try { return remember(id, ask(program)); } catch (error) { return forget(id, error); }
}
const remember = (id: string, key: string): string => { answers.set(id, { key }); return key; };
function forget(id: string, error: unknown): never {
  if (error instanceof KeyProgramError) answers.set(id, { no: error.message, until: Date.now() + FAILED_FOR_MS });
  throw error;
}
/** Starts the program again, beside the other work of this AMC, and gives back what it says now. */
export async function warmKey(program: KeyProgram): Promise<string> {
  const id = sha256Hex(JSON.stringify(program));
  try { return remember(id, await askBeside(program)); } catch (error) { return forget(id, error); }
}
