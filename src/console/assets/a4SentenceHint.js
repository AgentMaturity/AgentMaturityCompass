// A reading aid for explicit whole-reply instructions in the published starters.
// Segmentation can misread abbreviations. It never changes a recorded rule or a decision.
export function sentenceWarning(pack, job, text) {
  if (!pack?.id || job !== pack.task || !text || typeof globalThis.Intl?.Segmenter !== "function") return "";
  const wording = /(?:^|\. )(?:Write (?:only )?|In )(one sentence|two (?:short )?sentences)\b(?! (?:per|for each)\b)/.exec(job)?.[1];
  if (!wording) return "";
  const expected = wording === "one sentence" ? 1 : 2;
  let seen = 0;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)) {
    if (segment.trim() && ++seen > expected) break;
  }
  if (seen === expected || !seen) return "";
  const difference = seen > expected ? "more" : "fewer";
  return `<p class="try-warn">Check the sentence count. This job asks for ${wording}. The reply may have ${difference}. Read it again before using it. This hint is separate from the text checks.</p>`;
}
