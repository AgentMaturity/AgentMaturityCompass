/** The words of a4Plain.js that the server uses too, and the parts that the tests of these words read. */
export const STAGE_PLAIN: Readonly<Record<"aspire" | "assemble" | "adapt" | "activate", string>>;
export const STEP_PLAIN: Readonly<Record<"asked" | "understood" | "explained" | "proposed" | "direction_approved" | "built" | "reviewed" | "completion_approved", string>>;
interface PlainItem { readonly id: string; readonly status?: string; readonly reasonCodes?: readonly string[]; readonly nextAction?: { readonly label?: string; readonly command?: string } | null }
export const PLAIN: Readonly<Record<string, Readonly<Record<string, string>>>>;
export function notReadyWords(item: PlainItem): string | undefined;
export function repairWords(item: PlainItem): string;
export function itemWithRecord(item: PlainItem, id?: string): string;
export function record(inner: string, key?: string): string;
export function when(ts: unknown): string;
export function short(value: unknown): string;
