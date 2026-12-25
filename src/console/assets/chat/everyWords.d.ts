/** See everyWords.js. Shared with `/every` in the terminal. */
export interface Every { readonly every: number; readonly length: number; readonly times: number; readonly words: string }
export const HOW: string;
export function lasts(ms: number): string;
export function readEvery(typed: string): { readonly show: true } | { readonly off: true } | { readonly no: string } | Every;
