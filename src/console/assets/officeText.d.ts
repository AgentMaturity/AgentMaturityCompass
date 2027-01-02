/** See officeText.js. Shared with the terminal, so that both read an Office file in the same way. */
export const MOST_BYTES: number;
export const MOST_UNPACKED: number;
export function isOffice(name: string): boolean;
export class OfficeProblem extends Error { constructor(plain: string, options?: ErrorOptions); readonly plain: string; }
export function partsOf(bytes: Uint8Array, fileName: string): { name: string; packed: boolean; data: Uint8Array }[];
export function wordsOf(fileName: string, parts: Map<string, Uint8Array>): string;
export function readOffice(file: File): Promise<string>;
export const END_BYTES: number;
export function endOf(tail: Uint8Array): { count: number; length: number; at: number };
export function entriesOf(list: Uint8Array, count: number, wanted: (name: string) => boolean): { name: string; packed: boolean; size: number; local: number }[];
export function headOf(head: Uint8Array): number;
export function unpack(data: Uint8Array, room: { bytes: number }): Promise<Uint8Array>;
