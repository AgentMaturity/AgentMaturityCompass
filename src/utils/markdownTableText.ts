/** Keep literal backslashes and delimiters within a single Markdown table cell. */
export function markdownTableText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ");
}
