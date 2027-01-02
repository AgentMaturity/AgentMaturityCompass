/**
 * Names of the environment that an owner lets commands have, such as DATABASE_URL (`environmentNames` of the signed fence).
 * The list holds names and never a value. A command gets the value that stands where AMC runs, and AMC takes it out of what
 * the command prints (nativeSandboxPolicy.ts). No record, report or page holds it.
 */
import { NON_INTERACTIVE_ENV, isAiKeyName, opensPasswordStore } from "../utils/providerKeys.js";

/** What AMC sets for each command itself, and names that choose the code, the settings, the keys or the way out of every program. */
const EVERY_PROGRAM = new RegExp(`^(?:${["PATH", "HOME", "TMPDIR", "LANG", "PAGER", "IFS", "ENV", "PS4", "SHELLOPTS", "BASHOPTS", "BASH_ENV", "ZDOTDIR", "GCONV_PATH", "NODE_OPTIONS", "PYTHONSTARTUP", "PYTHONHOME",
  "PERL5OPT", "RUBYOPT", "_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "\\w*CA_BUNDLE", "SSL_CERT_\\w+", "(?:HTTPS?|FTP|ALL|NO)_PROXY",
  "(?:LD|DYLD|GIT|SSH|GPG|SUDO|XDG)_\\w+"].join("|")})$`);
/** More names of AI companies than the ones AMC keeps keys under. */
const AI_COMPANY = /(?:^|_)(?:OPENAI|ANTHROPIC|CLAUDE|CODEX|COPILOT|GEMINI|GOOGLE_(?:GENERATIVE_)?AI|VERTEX|BEDROCK|XAI|GROQ|MISTRAL|COHERE|DEEPSEEK|OPENROUTER|TOGETHER|FIREWORKS|PERPLEXITY|QWEN|DASHSCOPE|ZHIPU|MOONSHOT|MINIMAX|CEREBRAS|DEEPINFRA|HF|HUGGING_?FACE|REPLICATE|VOYAGE|ELEVENLABS)_\w*(?:KEY|TOKEN|SECRET|AUTH|PASSWORD)|TOKEN_BEDROCK$/;

/** Why no command gets this name, or null. The text goes into no answer, because somebody may have written the value behind it. */
export function nameRefusal(name: string): string | null {
  const upper = name.toUpperCase();
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return "Write the name alone, such as DATABASE_URL. AMC takes the value from where it runs.";
  if (upper.startsWith("AMC_")) return "AMC keeps the names that begin with AMC_ for itself.";
  if (opensPasswordStore(upper) || isAiKeyName(upper) || AI_COMPANY.test(upper)) return "This name opens a password store or belongs to an AI company. No command gets it.";
  return EVERY_PROGRAM.test(upper) ? "This name changes how programs start, which settings they read or where they connect. No command gets it from you." : null;
}

/** The value often opens something, so the owner reads a warning. */
export const soundsLikeKey = (name: string): boolean => /KEY|TOKEN|SECRET|PASS|PWD|CREDENTIAL|AUTH|DSN|CONNECTION|(?:^|_)UR[IL]$/i.test(name);

/** For the program of a chat of the page, which gets few names of Studio's environment. The word SECRET keeps it from every program that AMC starts for an AI (isAmcSecretEnv). */
const FOR_CHAT = "AMC_SECRET_COMMAND_VALUES";
function handedOver(env: NodeJS.ProcessEnv): Readonly<Record<string, unknown>> {
  try { return Object(JSON.parse(env[FOR_CHAT] ?? "{}")) as Record<string, unknown>; } catch { return {}; }
}

/** The names that have a value here, with it. */
export function commandValues(names: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): Readonly<Record<string, string>> {
  const handed = names.length === 0 ? {} : handedOver(env);
  return Object.fromEntries(names.flatMap((name) => { const value = env[name] ?? handed[name]; return typeof value === "string" ? [[name, value] as const] : []; }));
}
export const valuesForChat = (names: readonly string[] | undefined, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const values = commandValues(names, env);
  return Object.keys(values).length === 0 ? {} : { [FOR_CHAT]: JSON.stringify(values) };
};

/** What a shell sets for itself, and what AMC sets for each command. */
const SET_ANYWAY: ReadonlySet<string> = new Set(["_", "PWD", "OLDPWD", "SHLVL", ...Object.keys(NON_INTERACTIVE_ENV)]);
/** The places where a program or a shell reads its environment: `$NAME`, `process.env.NAME`, `os.environ["NAME"]`, `getenv("NAME")`. */
const READ_THERE = /(?:\$\{?|\benv\.|\benv(?:iron)?\[["'`]|\bgetenv\(["']|\benviron\.get\(["'])(\w+)/g;
/** The names in this text that have a value here and that an owner may let commands have. A word without "_", such as PORT, counts only where something reads it. Never a value. */
export function namesWithValue(text: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const words = new Set(text.match(/\w+/g)), read = new Set([...text.matchAll(READ_THERE)].map(([, name]) => name));
  return Object.keys(env).filter((name) => env[name] && (name.includes("_") ? words : read).has(name) && !SET_ANYWAY.has(name) && nameRefusal(name) === null).sort();
}
