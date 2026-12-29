import { wrapLine } from "./utils/terminalMarkdown.js";
import chalk from "chalk";
import { stripVTControlCharacters } from "node:util";
import { coloursOff } from "./setup/terminalChoices.js";
import { AMC_VISUAL_IDENTITY } from "./brand/visualIdentity.js";

function inColour(): boolean {
  return !!process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb"
    && !process.argv.includes("--no-color") && chalk.level > 0 && !coloursOff();
}

// Use the terminal's own colours on light and unknown backgrounds.
function tone(style: (text: string) => string): (text: string) => string {
  return text => inColour() ? style(text) : stripVTControlCharacters(text);
}

const dark = process.env.COLORFGBG?.split(";").at(-1) === "0";
export const success = tone(dark ? chalk.hex(AMC_VISUAL_IDENTITY.colors.accent) : chalk.green);
export const title = tone(dark ? chalk.bold.hex(AMC_VISUAL_IDENTITY.colors.accent) : chalk.bold.green);
export const warning = tone(dark ? chalk.hex(AMC_VISUAL_IDENTITY.colors.warning) : chalk.yellow);
export const error = tone(dark ? chalk.hex(AMC_VISUAL_IDENTITY.colors.danger) : chalk.red);
export const bold = tone(chalk.bold);
export const dim = tone(text => text);
/** A safety level or a verdict: held, to be looked at, or not. The words stand beside it, so the colour only helps. Another word has none. */
export const safety = (level: string, text: string): string => bold((/^(?:L[345]|CLEAN)$/.test(level) ? success
  : /^(?:L[12]|REVIEW)$/.test(level) ? warning : /^(?:L0|BLOCK)$/.test(level) ? error : dim)(text));
export const colors = { g: success, g2: dim, amber: warning, red: error, dim, muted: dim };

function width(): number {
  return Math.min(76, process.stdout.columns || 76);
}

function length(text: string): number {
  return stripVTControlCharacters(text).length;
}

// Leave paths, fingerprints and other single words intact for copying.
export function fold(text: string, indent = "  "): string {
  return wrapLine(indent + text, width() + 1).join("\n");
}

export function logo(lines: string[] = [AMC_VISUAL_IDENTITY.productName]): string {
  if (!inColour() || process.env.SCREEN_READER || lines.some(line => length(line) + 15 > width())) {
    return lines.map(line => fold(line)).join("\n");
  }
  const needle = [["   /", "\\   "], ["  / ", " \\  "], [" / /", "\\ \\ "], ["/_/ ", " \\_\\"]] as const;
  return needle.map(([left, right], i) =>
    `  ${bold(left)}${success(right)}     ${lines[i] ?? ""}`.trimEnd()).join("\n");
}

export function header(title: string, subtitle?: string): string {
  return bold(fold(title)) + (subtitle ? "\n" + fold(subtitle) : "");
}

export function scoreBox(score: number, max: number, label: string, level?: string): string {
  const pct = max ? Math.round((score / max) * 100) : 0;
  return header(label, `${score.toFixed(1)} / ${max.toFixed(1)} (${pct}%) ${level ?? ""}`);
}

export interface TableColumn {
  header: string;
  width: number;
  align?: "left" | "right" | "center";
}

export function table(columns: TableColumn[], rows: string[][]): string {
  const widths = columns.map((col, i) => rows.reduce((w, row) =>
    Math.max(w, length(row[i] ?? "")), Math.max(col.width, length(col.header))));
  if (widths.reduce((sum, w) => sum + w + 2, 0) > width()) {
    return rows.map(row => row.map((cell, i) => fold(`${columns[i]!.header}: ${cell}`)).join("\n")).join("\n\n");
  }
  return [columns.map(col => col.header), ...rows].map(row => row.map((cell, i) => {
    const gap = widths[i]! - length(cell);
    const align = columns[i]!.align;
    const left = align === "right" ? gap : align === "center" ? Math.floor(gap / 2) : 0;
    return "  " + " ".repeat(left) + cell + " ".repeat(gap - left);
  }).join("").trimEnd()).join("\n");
}

export function dimRow(name: string, score: number, max = 5, target?: number): string {
  return fold(`${name}: ${score.toFixed(1)} / ${max}${target == null ? "" : ` (target: ${target})`}`);
}

export function pass(msg: string): string { return success(fold(msg)); }
export function fail(msg: string): string { return error(fold(`Stopped: ${msg}`)); }
export function warn(msg: string): string { return warning(fold(`Needs you: ${msg}`)); }
export function info(msg: string): string { return fold(msg); }

export function progressBar(current: number, total: number, label?: string): string {
  return fold(`${label ?? ""} ${total ? Math.round(current / total * 100) : 0}% (${current}/${total})`);
}

export function nextSteps(steps: Array<{ cmd: string; desc: string }>): string {
  return ["", ...steps.map(({ cmd, desc }, i) =>
    fold(steps.length > 1 ? `${i + 1}. ${desc}` : desc) + "\n" + success("  " + cmd)), ""].join("\n");
}

export function gap(questionId: string, reason: string): string {
  return fold(`${questionId}: ${reason}`);
}

export function separator(_width = 52): string { return ""; }
export function timestamp(): string { return `  ${new Date().toISOString()}`; }
