import { z } from "zod";

const id = z.string().min(1).max(1024);
const phase = z.enum(["commentary", "final_answer"]);
const reasoning = z.object({
  type: z.literal("reasoning"), id,
  status: z.literal("completed").optional(),
  encrypted_content: z.string().min(1),
  summary: z.array(z.object({ type: z.literal("summary_text"), text: z.string() }).strict()),
  content: z.array(z.object({ type: z.literal("reasoning_text"), text: z.string() }).strict()).optional()
}).strict();

const recorded = z.union([
  z.object({ version: z.literal(1), phase, headerEventId: id }).strict(),
  z.object({ version: z.literal(1), item: z.string(), headerEventId: id }).strict()
]);

export type OpenAIItemMeta = { readonly version: 1; readonly phase: z.infer<typeof phase> }
  | { readonly version: 1; readonly item: string };
export type RecordedOpenAIItem = OpenAIItemMeta & { readonly headerEventId: string };

export function reasoningItem(item: string): z.infer<typeof reasoning> | null {
  if (Buffer.byteLength(item) > 1024 * 1024) return null;
  try { return reasoning.parse(JSON.parse(item)); } catch { return null; }
}

/** The summary inside the closed item, in the words of OpenAI. The row itself stays empty, or the item could not go back. */
export function summaryOf(value: unknown): string {
  const read = recorded.safeParse(value), item = read.success && "item" in read.data ? reasoningItem(read.data.item) : null;
  return (item?.summary ?? []).map(({ text }) => text.trim()).filter(Boolean).join("\n\n");
}

export function readOpenAIItem(value: unknown, kind: string, empty: boolean): RecordedOpenAIItem | null {
  const result = recorded.safeParse(value);
  if (!result.success) return null;
  const data = result.data;
  if ("phase" in data) return kind === "text" ? data : null;
  return kind === "thinking" && empty && reasoningItem(data.item) ? data : null;
}
