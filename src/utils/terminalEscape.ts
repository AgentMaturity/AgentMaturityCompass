/** C0 (except tab and newline), DEL and C1: what a terminal reads as cursor and colour control. */
export const TERMINAL_CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

/**
 * Bidi marks, embeddings, overrides and isolates: no cursor control, but they reorder what a person reads (a tool name
 * or a result line from an MCP server can make an approval line read backwards). Escaped with the controls.
 */
const BIDI_CONTROLS = "؜‎‏‪-‮⁦-⁩";

/** Shown, never interpreted: each control or bidi character as a visible `\uXXXX`. */
export function escapeTerminalControls(text: string): string {
  return text.replace(new RegExp(`${TERMINAL_CONTROLS.source.slice(0, -1)}${BIDI_CONTROLS}]`, "g"), (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The same for text that AMC itself coloured: colours stay, every other control character is shown. */
export function escapeExceptColour(text: string): string {
  return text.split(/(\x1b\[[0-9;]*m)/).map((part, at) => at % 2 === 1 ? part : escapeTerminalControls(part)).join("");
}

/** One line of text for a harness note: newlines and every other control shown as escapes, bidi marks too, capped. */
export function oneLineText(text: string, max = 256): string {
  return escapeTerminalControls(JSON.stringify(text.slice(0, max)).slice(1, -1));
}

/**
 * Terminal controls (C0 but tab and newline, DEL, C1), Unicode format characters (bidi overrides and isolates, zero-width
 * characters), line and paragraph separators, spaces other than U+0020, and characters drawn as nothing.
 */
export const HIDDEN_APPROVAL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}\p{Zs}\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

/** Reject hidden characters before binding an export name. */
export function visibleApprovalName(value: string): boolean {
  return !/[\n\t]/.test(value) && value.replace(HIDDEN_APPROVAL_CHARACTERS, char => char === " " ? char : "") === value;
}
