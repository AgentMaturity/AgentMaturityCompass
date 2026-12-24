/**
 * What a picture counts when a company reports no use. AMC then counts each byte of a request as a token, and a picture of
 * 5 MB would count as 6.7 million. So in a request that AMC wrote for one of these companies, a picture counts as the
 * highest number that their pages name. For any other address each byte counts, because nobody named a number.
 */
const NAMED_BY = new Set(["api.anthropic.com", "api.openai.com", "chatgpt.com", "generativelanguage.googleapis.com"]);
/** Anthropic's number for one picture, read on 2026-12-24. */
export const PICTURE_TOKENS = 4_784;

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];

/** The picture as text, when this part is one of the forms that AMC writes. */
function pictureText(part: unknown): string | null {
  const row = fields(part), source = fields(row.source), inline = fields(row.inlineData);
  if (row.type === "image" && source.type === "base64" && String(source.media_type).startsWith("image/")) return String(source.data);
  if (row.type === "image_url") return dataUrl(fields(row.image_url).url);
  if (row.type === "input_image") return dataUrl(row.image_url);
  return String(inline.mimeType).startsWith("image/") ? String(inline.data) : null;
}
const dataUrl = (url: unknown): string | null => typeof url === "string" && /^data:image\/[a-z]+;base64,/.test(url) ? url : null;

/** The direct parts of a person's messages. What an AI or a tool wrote never counts less than its bytes. */
function personParts(wire: unknown): readonly unknown[] {
  const { messages, input, contents } = fields(wire);
  return [...list(messages), ...list(input), ...list(contents)].map(fields).filter(({ role }) => role === "user")
    .flatMap(({ content, parts }) => [...list(content), ...list(parts)]);
}
export const holdsPicture = (wire: unknown): boolean => personParts(wire).some(part => pictureText(part) !== null);

/** The bytes of a request, with each picture of a person counted as a fixed number. */
export function bytesWithoutPictures(body: Buffer, wire: unknown, url: string | undefined): number {
  if (url === undefined || !URL.canParse(url) || !NAMED_BY.has(new URL(url).hostname)) return body.length;
  return personParts(wire).reduce<number>((sum, part) => {
    const text = pictureText(part);
    return text === null ? sum : sum - text.length + PICTURE_TOKENS;
  }, body.length);
}
