export function normalizeRanges(ranges) {
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges.filter((range, index) => index === 0 || range[0] > ranges[index - 1][1]);
}
