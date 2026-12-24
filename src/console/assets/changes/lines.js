// The text of a difference as rows, and the rows as two columns. Nothing here knows the page.

/** One row: `kind` is same, new, old, gap (lines in between are left out) or end (no new line at the end). */
export function rowsOf(text) {
  let old = 0, now = 0, parts = 0;
  return String(text ?? "").split("\n").flatMap((line) => {
    const part = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (part) {
      [old, now] = [Number(part[1]), Number(part[2])];
      parts += 1;
      return parts === 1 ? [] : [{ kind: "gap", old: null, now: null, words: "" }];
    }
    const words = line.slice(1).replace(/\r$/, "");
    if (line.startsWith("+")) return [{ kind: "new", old: null, now: now++, words }];
    if (line.startsWith("-")) return [{ kind: "old", old: old++, now: null, words }];
    if (line.startsWith("\\")) return [{ kind: "end", old: null, now: null, words: "No new line at the end of the file." }];
    return [{ kind: "same", old: old++, now: now++, words }];
  });
}

/** [[left, right]]: the lines that went stand beside the lines that came for them. A side without a line is null. */
export function pairsOf(rows) {
  const pairs = [];
  let went = [], came = [];
  const flush = () => {
    for (let at = 0; at < Math.max(went.length, came.length); at++) pairs.push([went[at] ?? null, came[at] ?? null]);
    [went, came] = [[], []];
  };
  for (const row of rows) {
    if (row.kind === "old") {
      if (came.length) flush();
      went.push(row);
    } else if (row.kind === "new") came.push(row);
    else if (row.kind === "end" && (went.length || came.length)) continue; // it belongs to the line before it, and would part the two sides
    else { flush(); pairs.push([row, row]); }
  }
  flush();
  return pairs;
}
