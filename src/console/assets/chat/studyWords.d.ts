/** See studyWords.js. Shared with `/research` in the terminal, so that both ask in the same words and can go on with each other. */
export interface StudyTurn { readonly you: string; readonly say: string }
export interface StudySource { readonly file?: string; readonly url?: string; readonly note?: string }
export interface Study<T extends StudyTurn> {
  readonly question: string;
  /** Null until the person started. Then `offer` holds the lines of the AI, or null when it has not answered. */
  readonly parts: readonly string[] | null;
  readonly offer?: readonly string[] | null;
  /** The turn that holds this plan. */
  readonly offered?: T;
  readonly answers?: readonly (T | undefined)[];
  /** All turns that the answered parts took. */
  readonly read?: readonly T[];
  readonly next?: number;
  readonly report?: T | null;
}
export const MOST_PARTS: number;
export function planAsk(question: string): string;
export function partAsk(parts: readonly string[], at: number, where: "web" | "folder"): string;
export function cleanParts(parts: readonly string[]): string[];
export function reportAsk(sources: readonly StudySource[], most: number): string;
export function sourcesIn(you: string): { readonly n: number; readonly url?: string; readonly file?: string }[];
export function checkSources(say: string, known: ReadonlySet<number>): { readonly all: number; readonly without: readonly string[] };
export function studyIn<T extends StudyTurn>(turns: readonly T[], whole: boolean): Study<T> | null;
