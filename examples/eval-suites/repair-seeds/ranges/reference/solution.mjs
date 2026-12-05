export function normalizeRanges(ranges) {
  if (!Array.isArray(ranges)) throw new TypeError("ranges must be an array");
  const pairs = ranges.map((range) => {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)) throw new TypeError("each range is two safe integers");
    return range[0] <= range[1] ? [range[0], range[1]] : [range[1], range[0]];
  });
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of pairs) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
