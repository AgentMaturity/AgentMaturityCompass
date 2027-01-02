// `/every 10m how far is the build?`: the words of the page and of the terminal, so that both take the same and say the same.
const SIZE = { m: 60_000, h: 3_600_000, d: 86_400_000 }, HOURS = 8, TIMES = 50, MOST_TIMES = 500, LONGEST = 7 * SIZE.d;
export const HOW = "Write it like this: /every 10m how far is the build? It ends after 8 hours or 50 times. Another end: /every 10m for 2h 20 times how far is the build? /every off stops it.";

const span = (text) => { const [, number, unit] = /^(\d{1,5})(m|h|d)$/.exec(text) ?? []; return unit ? Number(number) * SIZE[unit] : NaN; };
/** 10 minutes, 2 hours, 1 day. */
export function lasts(ms) {
  const [size, name] = ms % SIZE.d === 0 ? [SIZE.d, "day"] : ms % SIZE.h === 0 ? [SIZE.h, "hour"] : [SIZE.m, "minute"], count = ms / size;
  return count === 1 ? name : `${count} ${name}s`;
}

/** What stands behind /every: nothing, "off", a mistake in one sentence, or what to ask how often. */
export function readEvery(typed) {
  const text = typed.trim();
  if (text === "") return { show: true };
  if (/^(?:off|stop|end)$/i.test(text)) return { off: true };
  const [, often, forText, timesText, words] = /^(\d+[a-z]+)(?:\s+for\s+(\d+[a-z]+))?(?:\s+(\d+)\s*(?:times|x))?(?:\s+([\s\S]+))?$/i.exec(text) ?? [];
  if (often === undefined) return { no: HOW };
  const every = span(often.toLowerCase()), length = forText === undefined ? HOURS * SIZE.h : span(forText.toLowerCase()), times = timesText === undefined ? TIMES : Number(timesText);
  if (!(every >= SIZE.m && every <= SIZE.d)) return { no: "Choose a time between 1 minute and 24 hours, such as 10m or 2h." };
  if (!(length > 0 && length <= LONGEST)) return { no: "Choose an end within 7 days, such as for 2h or for 3d." };
  if (!(times >= 2 && times <= MOST_TIMES)) return { no: `Choose between 2 and ${MOST_TIMES} times.` };
  if (length < every) return { no: `It would end before the second question. Say how long, for example: /every ${often} for 3d` };
  if (words === undefined) return { no: HOW };
  if (words.startsWith("/")) return { no: "Only a question can come again, not a command." };
  return { every, length, times, words: words.trim() };
}
