import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import type { SkillFolderFile } from "../skills/skillTree.js";

/** The forms that the steps of bringing things from another program hand to each other: find, plan, copy, take back. */
export const PASTED_LIMIT = 200_000;
export const PASTED_MESSAGE = `AMC takes up to ${PASTED_LIMIT.toLocaleString("en-US")} characters at once. Paste the answer in parts.`;
/** `folder` is the open folder itself, with its file .mcp.json. */
export const PROGRAM_IDS = ["claude-code", "codex", "folder"] as const;
export type ProgramId = (typeof PROGRAM_IDS)[number];
export type BringKind = "instructions" | "skill" | "command" | "tool" | "note";
export interface BringItem {
  /** Its kind and its place. The page gives it back, and AMC looks it up again: no path is ever built from it. */
  readonly id: string;
  readonly kind: BringKind;
  readonly name: string;
  /** In bytes. Null when AMC did not measure it: a tool program, a link, or a folder with more in it than AMC takes. */
  readonly size: number | null;
}
/** A thing, and where it stands: a folder and the path below it. */
export interface BringSource {
  readonly item: BringItem; readonly root: string; readonly rel: string;
  /** What the list says about a tool program. */
  readonly entry?: unknown;
  /** It belongs to the open folder, so its copy does too. */
  readonly here?: true;
  /** More that a person reads before they copy it. */
  readonly notes?: readonly string[];
  /** Its program takes `${NAME}` as it stands there and fills in nothing. */
  readonly literal?: true;
  /** The folder of the plugin that brings this tool program. Claude Code puts it where `${CLAUDE_PLUGIN_ROOT}` stands, and so does AMC. */
  readonly plugin?: string;
}
/** Something that does not come along, and why. */
export interface Stays { readonly what: string; readonly why: string }

export type LineKind = "name" | "answers" | "language" | "work" | "tools";
/** One line about the person, cut from a longer text. */
export interface BringLine {
  /** A guess. */
  readonly kind: LineKind;
  /** Null when it holds what looks like a key or a password: AMC does not say it back. */
  readonly text: string | null;
  /** Longer than a line that About you takes. The person shortens it first. */
  readonly tooLong: boolean;
  /** What it holds that points to a person or opens something. About you does not keep such a line. */
  readonly holds: readonly string[];
  /** The other assistant wrote "not sure" beside it. */
  readonly unsure: boolean;
}

/** What a person reads about one thing before they copy it. */
export interface Shown {
  readonly comes: boolean;
  /** Why it does not come along. */
  readonly why: string | null;
  /** The text of a skill or a command, or the start command or address of a tool program: exactly what is saved. Of an instruction, the text a person can keep as one. */
  readonly text: string | null;
  /** The lines of an instruction or a note. The page sends the chosen ones to About you; the copy does not touch them. */
  readonly lines: readonly BringLine[];
  /** Every file that is saved. */
  readonly files: readonly { readonly path: string; readonly bytes: number }[];
  readonly changed: readonly string[];
  readonly leftOut: readonly Stays[];
  readonly warnings: readonly string[];
  /** Names only. The person saves each key again under `saveAs`. */
  readonly needsKey: readonly { readonly name: string; readonly saveAs: string }[];
}

/** What a copy writes into AMC's home, and nothing is read for it again. */
export type Copy =
  | { readonly kind: "skill"; readonly files: readonly SkillFolderFile[]; readonly digest: string }
  | { readonly kind: "command"; readonly bytes: Buffer; readonly digest: string }
  | { readonly kind: "tool"; readonly scope: "user" | "project"; readonly config: NativeMcpConfiguration; readonly digest: string };
export interface Planned { readonly shown: Shown; readonly copy: Copy | null }

const NOTHING: Omit<Shown, "comes" | "why"> = Object.freeze({ text: null, lines: [], files: [], changed: [], leftOut: [], warnings: [], needsKey: [] });
export const staysBehind = (why: string): Planned => ({ shown: { ...NOTHING, comes: false, why }, copy: null });
export const comesAlong = (copy: Copy | null, shown: Partial<Shown>): Planned => ({ shown: { ...NOTHING, ...shown, comes: true, why: null }, copy });

export const LINK = "It is a link, and AMC does not follow links.";
