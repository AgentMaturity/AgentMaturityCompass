/**
 * Ready ways of answering (docs/ABOUT_YOU.md). The person chooses one for a chat, or for all new ones, with the setting
 * `chat.style`. Its words stand in the instruction of the chat, so they go out once with each request. They speak of
 * length and tone only: what an AI may do, and where AMC asks first, is none of their business.
 */
const ENDING = "The person's current message wins. If a line about the person says something else about length or tone, this counts.";

/** The words of each way. "Normal" has none, so nothing goes along with it. */
export const ANSWER_STYLES = {
  short: `Answer in as few words as the question allows. Start with the answer. Leave out introductions, repetitions and summaries. Keep every warning, number and condition that the person needs. ${ENDING}`,
  thorough: `Answer in depth. Cover the reasons, the exceptions and the limits, and give examples where they help. Use headings when an answer is long. Say what you are not sure about. ${ENDING}`,
  explains: `Give the answer first. Then explain step by step, in plain words, how you got there. Say what a technical word means the first time you use it. ${ENDING}`,
  teaches: `Help the person learn. Do not give the full solution at once. Ask what they know already, give one hint or one step at a time, and check with a short question whether it is clear. When they ask for the full answer, give it. ${ENDING}`,
  formal: `Write in a formal, polite and neutral tone. Use full sentences. Use no slang, no jokes and no exclamation marks. ${ENDING}`,
  asks: `When something important is unclear, ask before you answer. Ask at most three short questions at once, each with a suggested answer. When everything is clear, answer directly. ${ENDING}`
} as const;

/** The words of a chosen way. Null for "Normal", for none and for one that this AMC does not know. */
export const styleWords = (style: unknown): string | null =>
  typeof style === "string" && Object.hasOwn(ANSWER_STYLES, style) ? ANSWER_STYLES[style as keyof typeof ANSWER_STYLES] : null;
