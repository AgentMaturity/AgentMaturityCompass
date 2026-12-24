export type OldChatProgram = "claude-code" | "codex" | "pi" | "chatgpt" | "claude";
export interface OldChatTurn { who: "you" | "ai"; text: string }
export interface OldChat { program: OldChatProgram; source: string; title: string; at: number; folder: string; turns: OldChatTurn[]; cut: boolean }
export const PROGRAMS: Readonly<Record<OldChatProgram, string>>;
export const MOST_BYTES: number;
export function readOldChats(text: string): OldChat[];
export function carryOver(chat: Pick<OldChat, "program" | "title" | "turns">, most?: number): { words: string; all: boolean };
