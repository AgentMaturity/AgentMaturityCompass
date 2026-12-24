/**
 * The settings file of Claude Code (`settings.json`), pi (`settings.json`) or Codex (`config.toml`) in the words of AMC.
 * Only how things look and work comes over. Nothing here turns into a right: an "allow" rule, a mode that asks nothing, a
 * key, a sign-in or a command never does, and AMC only says that it stays behind. The names of those lines may be shown,
 * their values never.
 */
import { SettingsError } from "./settingsStore.js";
import { join } from "node:path";
import { bringPlaces } from "../importers/bringFinder.js";
import { stateRootHome } from "../utils/machineStateRoots.js";
import { readSettingsFile, whatFits, type Brought, type LeftBehind } from "./transfer.js";

type Found = Readonly<Record<string, unknown>>;
/** The setting of AMC and its value. Null: it says the same as AMC does without a change. */
type Turn = (value: unknown) => readonly (readonly [string, unknown])[] | null;

const to = (id: string, values: Readonly<Record<string, unknown>>): Turn => value => {
  const key = String(value);
  return Object.hasOwn(values, key) ? values[key] === null ? null : [[id, values[key]]] : [];
};
const EFFORT = { off: "off", none: "off", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", ultra: "max" };
const EDITOR: Readonly<Record<string, string>> = { vscode: "code", "vscode-insiders": "code", code: "code", cursor: "cursor", zed: "zed", subl: "sublime", none: "folder" };
/** `code --wait` and `/usr/local/bin/code` are both VS Code. Nothing of the words is ever started. */
const editor: Turn = value => { const name = String(value).trim().split(/\s/)[0]!.split("/").at(-1)!; return Object.hasOwn(EDITOR, name) ? [["code.editor", EDITOR[name]]] : []; };

/** Claude Code and pi. The names of the two do not clash: `theme` means the same in both. */
const JSON_TURNS: Readonly<Record<string, Turn>> = {
  theme: value => {
    const name = String(value), base = /^(?:light|dark)(?=-|$)/.exec(name)?.[0];
    if (["auto", "system"].includes(name) || name.includes("/")) return null;
    return [...base === undefined ? [] : [["look.theme", base]] as const, ...name.endsWith("daltonized") ? [["look.accent", "tell-apart"]] as const : []];
  },
  effortLevel: to("chat.effort", EFFORT), defaultThinkingLevel: to("chat.effort", EFFORT),
  alwaysThinkingEnabled: to("chat.effort", { false: "off", true: null }),
  prefersReducedMotion: to("look.motion", { true: false, false: null }),
  syntaxHighlightingDisabled: to("look.code-colours", { true: false, false: null }),
  showTurnDuration: to("look.line-time", { false: false, true: null }),
  viewMode: to("look.steps", { verbose: "every", focus: "answer", default: null }),
  verbose: to("look.steps", { true: "every", false: null }),
  hideThinkingBlock: to("look.steps", { true: "short", false: null }),
  editorMode: to("terminal.vim", { vim: true, normal: null }),
  axScreenReader: to("terminal.screen-reader", { true: true, false: null }),
  preferredNotifChannel: to("terminal.notice", { auto: null, terminal_bell: null, iterm2: "message", iterm2_with_bell: "message", kitty: "message", ghostty: "message", notifications_disabled: "off" }),
  outputStyle: value => to("chat.style", { default: null, explanatory: "explains", learning: "teaches", concise: "short" })(String(value).toLowerCase()),
  attribution: value => { const line = (value as { commit?: unknown } | null)?.commit; return line === "" ? null : typeof line === "string" ? [["code.commit-line", line]] : []; },
  externalEditor: editor,
  retry: value => { const { enabled, maxRetries } = (value ?? {}) as { enabled?: unknown; maxRetries?: unknown }; return enabled === false ? [["chat.retries", 0]] : maxRetries === undefined ? null : [["chat.retries", maxRetries]]; },
  compaction: value => (value as { enabled?: unknown } | null)?.enabled === false ? [["chat.shorten", "never"]] : null,
  autoCompactEnabled: to("chat.shorten", { false: "never", true: null }),
  spinnerTipsEnabled: to("start.tips", { false: false, true: null })
};
const CODEX_TURNS: Readonly<Record<string, Turn>> = {
  model_reasoning_effort: to("chat.effort", EFFORT),
  model_reasoning_summary: to("chat.summary", { auto: null, concise: "always", detailed: "always", none: "never" }),
  model_verbosity: to("chat.style", { low: "short", medium: null, high: "thorough" }),
  file_opener: editor,
  web_search: to("ai.web", { disabled: null, cached: true, indexed: true, live: true }),
  "tui.animations": to("look.motion", { false: false, true: null }),
  "tui.vim_mode_default": to("terminal.vim", { true: true, false: null }),
  "tui.notifications": to("terminal.notice", { false: "off", true: null }),
  "tui.notification_method": to("terminal.notice", { auto: null, bel: null, osc9: "message" })
};

const ELSEWHERE = {
  bring: "Look at Bring your things on Connections. It has its own check for this.",
  rules: "Rules for agents are signed here. Bring them with: amc rules bring",
  key: "A key or a sign-in never comes along. Connect the AI on Connections.",
  ai: "Choose your AIs on Connections.",
  about: "Write it on About you, so that you see what each AI gets.",
  never: "AMC does not take over a mode that asks less. It asks as its own signed rules say.",
  keep: "AMC deletes a chat only when you do it yourself."
};
const PLACES: Readonly<Record<string, keyof typeof ELSEWHERE>> = {
  hooks: "bring", mcpServers: "bring", mcp_servers: "bring", enabledPlugins: "bring", extensions: "bring", packages: "bring", skills: "bring", plugins: "bring", agents: "bring", prompts: "bring", notify: "bring",
  permissions: "rules", rules: "rules", env: "key", apiKeyHelper: "key", model_providers: "key", awsAuthRefresh: "key", awsCredentialExport: "key", forceLoginMethod: "key",
  model: "ai", model_provider: "ai", defaultProvider: "ai", defaultModel: "ai", enabledModels: "ai", fallbackModel: "ai", availableModels: "ai", review_model: "ai", profile: "ai", profiles: "ai", modelThinkingLevels: "ai",
  language: "about", developer_instructions: "about",
  approval_policy: "never", sandbox_mode: "never", sandbox: "never", sandbox_workspace_write: "never", skipDangerousModePermissionPrompt: "never", defaultProjectTrust: "never", projects: "never", trust_level: "never",
  cleanupPeriodDays: "keep", history: "keep"
};

/** One line of TOML that holds one value: `name = "words"`, a number, or true and false. Lists, tables in a line and long texts are only named. */
const LONGEST_ROW = 2_000;
const SECTION = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/, PAIR = /^\s*("[^"]*"|'[^']*'|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*=\s*(.*)$/;
function tomlValue(words: string): unknown {
  const [, double, single, plain] = /^(?:"((?:[^"\\]|\\["\\])*)"|'([^']*)'|(true|false|[+-]?\d+(?:\.\d+)?))\s*(?:#.*)?$/.exec(words.trim()) ?? [];
  if (double !== undefined) return double.replaceAll(/\\(["\\])/g, "$1");
  return single ?? (plain === undefined ? undefined : plain === "true" ? true : plain === "false" ? false : Number(plain));
}
function readToml(text: string): Found | null {
  const found: Record<string, unknown> = {};
  let section = "", inside: string | null = null, lines = 0;
  for (const row of text.split(/\r?\n/)) {
    if (row.length > LONGEST_ROW) continue;
    if (inside !== null) { if (row.includes(inside)) inside = null; continue; }
    const head = SECTION.exec(row), pair = PAIR.exec(row);
    if (head !== null && pair === null) { section = head[1]!; lines += 1; if (!section.startsWith("tui")) found[firstName(section)] = undefined; continue; }
    if (pair === null) continue;
    lines += 1;
    inside = ["\"\"\"", "'''"].find(mark => pair[2]!.startsWith(mark) && !pair[2]!.slice(3).includes(mark)) ?? null;
    const name = section === "" ? pair[1]! : section === "tui" ? `tui.${pair[1]!}` : null;
    if (name !== null) found[name] = tomlValue(pair[2]!);
  }
  return lines === 0 ? null : found;
}
/** `projects."/Users/me/secret"` is named as `projects`: the rest can be a folder or a word of the person. */
const firstName = (name: string): string => /^[A-Za-z0-9_-]+/.exec(name)?.[0] ?? "a part without a name";

const PI_ONLY = ["defaultThinkingLevel", "defaultProvider", "defaultModel", "hideThinkingBlock", "quietStartup", "tuiMode", "steeringMode", "followUpMode", "externalEditor", "enabledModels", "packages", "extensions", "compaction", "retry", "lastChangelogVersion"];

/** What a file of one of these programs holds for AMC, or null when it is not one of them. */
export function readOtherProgram(text: string): Brought | null {
  const parsed = json(text), found = parsed ?? readToml(text);
  if (found === null) return null;
  if (Object.hasOwn(found, "auth_mode") || Object.hasOwn(found, "claudeAiOauth") || Object.hasOwn(found, "OPENAI_API_KEY")) {
    throw new SettingsError("FILE_REFUSED", 400, "This file holds a sign-in. AMC does not take it. Choose the file with the settings: settings.json of Claude Code or pi, or config.toml of Codex.");
  }
  const turns = parsed === null ? CODEX_TURNS : JSON_TURNS, values: Record<string, unknown> = {}, left: LeftBehind[] = [], other: string[] = [];
  let known = 0;
  for (const [name, value] of Object.entries(found)) {
    const turn = Object.hasOwn(turns, name) ? turns[name] : undefined, place = Object.hasOwn(PLACES, name) ? PLACES[name] : undefined, turned = turn?.(value);
    if (turn !== undefined || place !== undefined) known += 1;
    if (turned === null) continue;
    if (turned !== undefined && turned.length > 0) Object.assign(values, Object.fromEntries(turned));
    else if (place !== undefined) left.push({ what: name, why: ELSEWHERE[place] });
    else other.push(firstName(name));
  }
  if (known === 0) return null;
  // An AMC without the level "Very hard" gets the one below it.
  const { left: refused, values: fitting } = whatFits(values), extra = "chat.effort" in values && !("chat.effort" in fitting) ? whatFits({ "chat.effort": "high" }).values : {};
  const names = [...new Set(other)];
  return {
    title: `Settings from ${parsed === null ? "Codex" : PI_ONLY.some(name => Object.hasOwn(found, name)) ? "pi" : "Claude Code"}`,
    values: { ...fitting, ...extra }, lines: [],
    left: [...left, ...refused.filter(({ why }) => Object.keys(extra).length === 0 || !why.includes("value")),
      ...names.length === 0 ? [] : [{ what: names.slice(0, 12).join(", ") + (names.length > 12 ? ` and ${names.length - 12} more` : ""), why: "AMC has no setting for this." }]]
  };
}
/** A file that AMC saved itself, or one of another program. Nothing changes. */
export const readAnySettings = (text: string): Brought => readOtherProgram(text) ?? readSettingsFile(text);

/** Where each program keeps the person's settings. AMC looks there only when the person names the program. */
export const PROGRAM_FILES: Readonly<Record<string, () => string>> = {
  claude: () => join(bringPlaces().claude, "settings.json"), codex: () => join(bringPlaces().codex, "config.toml"), pi: () => join(stateRootHome(), ".pi", "agent", "settings.json")
};

function json(text: string): Found | null {
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Found : null;
  } catch { return null; }
}
