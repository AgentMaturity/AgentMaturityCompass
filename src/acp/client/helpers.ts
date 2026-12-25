import { codexReadOnlyArgs, codexRequirement, installed } from "../../llm/providers/codexApp.js";
import { reviewMcpExecutable, type McpExecutablePin } from "../../mcp/mcpExecutablePin.js";
import { SIGN_IN_AGENTS } from "../../setup/agentSignIn.js";
import { helperEnv, macInstallation } from "./helperMac.js";

const locations = (name: string) => ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map((dir) => dir + "/" + name);
const codex = SIGN_IN_AGENTS.find((a) => a.id === "codex")!;
const claude = SIGN_IN_AGENTS.find((a) => a.id === "claude")!;
const platforms = ["darwin", "linux"];
const later = "AMC has not checked this program for chat yet.";
export const helpers = [
  {
    id: "codex",
    name: "Codex",
    company: "OpenAI",
    platforms: ["darwin"],
    locations: [installed],
    signer: codexRequirement,
    argv: codexReadOnlyArgs,
    statusArgv: codex.statusArgs,
    loginArgv: codex.loginArgs,
    protocol: "jsonl",
    enabled: true,
    reason: null,
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    company: "GitHub",
    platforms,
    locations: locations("copilot"),
    signer: null,
    argv: ["--acp"],
    statusArgv: null,
    loginArgv: null,
    protocol: "acp",
    enabled: false,
    reason: later,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    company: "Google",
    platforms,
    locations: locations("agy"),
    signer: null,
    argv: ["acp"],
    statusArgv: null,
    loginArgv: ["acp", "--login"],
    protocol: "acp",
    enabled: false,
    reason: later,
  },
  {
    id: "grok",
    name: "Grok",
    company: "xAI",
    platforms,
    locations: locations("grok"),
    signer: null,
    argv: ["agent", "stdio"],
    statusArgv: null,
    loginArgv: ["login"],
    protocol: "acp",
    enabled: false,
    reason: later,
  },
  {
    id: "kimi",
    name: "Kimi Code",
    company: "Moonshot AI",
    platforms,
    locations: locations("kimi"),
    signer: null,
    argv: ["acp"],
    statusArgv: null,
    loginArgv: null,
    protocol: "acp",
    enabled: false,
    reason: later,
  },
  {
    id: "opencode",
    name: "OpenCode",
    company: "OpenCode",
    platforms,
    locations: locations("opencode"),
    signer: null,
    argv: ["acp"],
    statusArgv: null,
    loginArgv: null,
    protocol: "acp",
    enabled: false,
    reason: later,
  },
  {
    id: "claude-code",
    name: "Claude Code",
    company: "Anthropic",
    platforms,
    locations: locations("claude"),
    signer: null,
    argv: ["-p"],
    statusArgv: claude.statusArgs,
    loginArgv: claude.loginArgs,
    protocol: "text",
    enabled: false,
    reason: "Waits for Anthropic's answer.",
  },
] as const;

export const helperWords = {
  group: "Programs that work by themselves",
  scope: "Codex answers here. It cannot open your files from AMC.",
  payer: "Uses your ChatGPT plan or your key, as you set it in Codex.",
  warning:
    "This program runs with your computer rights. It may use files, run commands or go online without asking AMC. Its own account may be charged. Programs that it started may go on after you stop the answer.",
  history:
    "Each question goes to Codex with the questions and finished answers in this chat. AMC gives it an empty folder and access to its own sign-in through your home folder.",
  answer: "Codex answered. AMC recorded the question and the answer, not what Codex did in between.",
  signIn: "Open this program and sign in there. Then try again.",
} as const;
export const limits = {
  questionMs: 600000,
  answer: 262144,
  transcript: 131072,
  messages: 100,
  frame: 1048576,
  wire: 16777216,
} as const;

export class ProgramError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
export function programChanged(): never {
  throw new ProgramError(409, "PROGRAM_CHANGED", "The program changed. Check it again.");
}
export function enabledHelper(id: string): (typeof helpers)[0] {
  const row = helpers.find((h) => h.id === id);
  if (!row?.enabled || row.id !== "codex" || process.platform !== "darwin")
    throw new ProgramError(
      403,
      "HELPER_DISABLED",
      row?.reason ?? (process.platform === "win32" ? "Not on Windows yet." : "Choose an available program on this Mac.")
    );
  return row;
}

export type ProgramPin = Extract<McpExecutablePin, { kind: "files" }>;
export function installation(): ProgramPin | null {
  if (!helpers[0].enabled || process.platform !== "darwin") return null;
  const mac = macInstallation();
  if (!mac) return null;
  try {
    const pin = reviewMcpExecutable({ command: mac.path, args: [], cwd: "/", env: helperEnv(mac.home) }, false);
    return pin.kind === "files" && !pin.script && pin.executable.path === mac.path && mac.current() ? pin : null;
  } catch {
    return null;
  }
}

export function offers(): { helpers: readonly object[]; words: typeof helperWords } {
  const pin = installation();
  return {
    words: helperWords,
    helpers: helpers.map(({ id, name, company, reason }) => {
      const file = id === "codex" ? pin?.executable : null;
      return {
        id,
        name,
        company,
        path: file?.path ?? null,
        version: null,
        digest: file?.sha256 ?? null,
        enabled: !!file,
        reason:
          reason ??
          (file
            ? null
            : process.platform === "win32"
            ? "Not on Windows yet."
            : "AMC could not verify Codex from the ChatGPT app on this Mac."),
        signIn: "unknown",
        payment: "unknown",
      };
    }),
  };
}
