/** Words that a maker or a place wrote, in one line and without signs that nobody can see: they stand on a page and in a terminal. */
export const makerWords = (text: string, most: number): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim().slice(0, most);
