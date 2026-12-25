/** See officeText.js. Shared with the terminal, so that both read an Office file in the same way. */
export const MOST_BYTES: number;
export const MOST_UNPACKED: number;
export function isOffice(name: string): boolean;
export class OfficeProblem extends Error { readonly plain: string; }
export function partsOf(bytes: Uint8Array, fileName: string): { name: string; packed: boolean; data: Uint8Array }[];
export function wordsOf(fileName: string, parts: Map<string, Uint8Array>): string;
export function readOffice(file: File): Promise<string>;
