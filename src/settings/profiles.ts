/**
 * Sets of settings: the ready ones that AMC brings, and the ones a person keeps under a name of their own. A set is only a
 * list of values. Whoever uses one sees every change first and sends the ones they want to `changeSettings`, so a set can do
 * nothing that the person could not do with one setting after the other. It never touches the workspace, an agent or a rule.
 */
import { z } from "zod";
import { PersonalFile, type PersonalFileOptions, type PersonalFileRefusal } from "../you/personalFile.js";
import { isSettingId, settingAt, SETTING_IDS } from "./register.js";
import { USUAL_HERE } from "./startSettings.js";
import { fits, SettingsError, settingsFrom, settingsOf } from "./settingsStore.js";
import { settingIdShape, storedValue, type SettingValue } from "./settingTypes.js";

type Values = Readonly<Record<string, SettingValue | null>>;
export interface SettingsSet {
  /** What a command calls it. For a set of the person this is its name. */
  readonly id: string;
  readonly title: string;
  readonly about: string;
  /** Null: what AMC came with. */
  readonly values: Values;
  /** The person made it. */
  readonly mine?: true;
}

/** A value may be written here before its setting exists in this AMC: `inThisAmc` leaves it out until then. */
const READY: readonly SettingsSet[] = [
  { id: "careful", title: "Careful", about: "Each step stays in view, and nothing goes to the web or to a second AI by itself.",
    values: { "look.steps": "every", "look.line-time": true, "look.line-cost": true, "keys.while-busy": "after", "ai.web": false, "ai.fallback": [], "start.way": "ask-all" } },
  { id: "quick", title: "Quick", about: "Short thinking and short answers. With most AIs this also costs less.",
    values: { "chat.effort": "low", "chat.style": "short", "look.steps": "answer", "keys.while-busy": "now" } },
  { id: "thorough", title: "Thorough", about: "The AI thinks hard before it answers. This takes longer and can cost more.",
    values: { "chat.effort": "high", "chat.style": "thorough", "chat.command-output": "64", "look.steps": "short", "keys.while-busy": "after" } },
  { id: "private", title: "Private", about: "Fewer places get your words, and old chats leave the list.",
    values: { "ai.web": false, "ai.fallback": [], "ai.show-left": false, "chat.about-me": false, "messages.show-names": false, "code.commit-record": false, "privacy.lock-after": "15", "list.put-away-after": "90" } },
  { id: "programming", title: "Programming", about: "Every command and file in view, and your chats by project.",
    values: { "look.depth": "pro", "look.steps": "every", "look.code-colours": true, "look.line-width": "wide", "list.order": "project", "chat.command-output": "64" } },
  { id: "easy", title: "Easy to read", about: "Larger letters, solid panels, and nothing that moves.",
    values: { "look.text-size": "125", "look.contrast": "always", "look.code-size": "large", "look.code-wrap": true, "look.density": "roomy", "look.glass": false, "look.motion": false } }
];
const BALANCED: SettingsSet = { id: "balanced", title: "Balanced", about: "What AMC came with, for everything that these sets change.",
  values: Object.fromEntries(READY.flatMap(({ values }) => Object.keys(values)).map(id => [id, null])) };

const MOST_SETS = 20;
const name = z.string().trim().min(1).max(40).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const fileSchema = z.strictObject({ type: z.literal("amc.settings-sets"), version: z.literal(1),
  sets: z.array(z.strictObject({ name, values: z.record(settingIdShape, storedValue) })).max(MOST_SETS) });
type Kept = Readonly<z.infer<typeof fileSchema>>;
const REFUSED: Readonly<Record<PersonalFileRefusal, readonly [403 | 409 | 503, string]>> = {
  AGENT_PROCESS: [403, "An AI started this AMC, so AMC does not change your sets. Start AMC yourself and try again."],
  BUSY: [503, "Another AMC window is saving your sets. Try again."],
  NO_ACCESS: [409, "AMC could not change the file with your sets. The computer account that runs AMC must be able to read and write in the folder state/settings-sets in the AMC home folder."],
  DAMAGED: [409, "AMC cannot read the file with your sets. It lies in the folder state/settings-sets in the AMC home folder. Move it away to start over."],
  TOO_MUCH_KEPT: [409, "AMC cannot keep a set this large."]
};
const file = new PersonalFile<Kept>({ folder: "settings-sets", maxBytes: 1024 * 1024, schema: fileSchema,
  nothing: Object.freeze({ type: "amc.settings-sets", version: 1, sets: [] }), refused: why => new SettingsError(why, REFUSED[why][0], REFUSED[why][1]) });

/** Only what this AMC has and what the person may change now. */
const inThisAmc = (values: Values): Values => {
  const { source } = settingsFrom({});
  return Object.fromEntries(Object.entries(values).filter(([id, value]) => isSettingId(id) && !settingAt(id).once && source(id) !== "organisation" && (value === null || fits(settingAt(id).control, value))));
};

/** The settings that this person changed. */
export const changedBy = (person: string, options: PersonalFileOptions = {}): Readonly<Record<string, SettingValue>> => {
  const mine = settingsOf(person, options);
  return Object.fromEntries(SETTING_IDS.filter(id => mine.source(id) === "you").map(id => [id, mine.get(id) as SettingValue]));
};

/** The ready sets, then the person's own. One of the person's own is everything they had, so the rest goes back with it. */
export function settingsSets(person: string | null, options: PersonalFileOptions = {}): readonly SettingsSet[] {
  const kept = person === null ? "damaged" : file.read(person, options);
  const others = person === null ? {} : Object.fromEntries(Object.keys(changedBy(person, options)).map(id => [id, null]));
  return [BALANCED, ...READY].map(one => ({ ...one, values: inThisAmc(one.values) })).concat(kept === "damaged" ? []
    : kept.sets.map(({ name: title, values }) => ({ id: title, title, about: "All your settings as they were when you kept them.", values: inThisAmc({ ...others, ...values }), mine: true })));
}

/** Keeps the person's settings as they are now under a name. The same name again replaces that set. */
export function keepSet(person: string, words: string, options: PersonalFileOptions = {}): string {
  const named = name.safeParse(words);
  if (!named.success) throw new SettingsError("NAME_REFUSED", 400, "Give the set a name of at most 40 letters.");
  if ([BALANCED, ...READY, USUAL_HERE].some(({ id, title }) => [id, title.toLowerCase()].includes(named.data.toLowerCase()))) throw new SettingsError("NAME_TAKEN", 409, `AMC has a set called ${named.data} already. Choose another name.`);
  const values = changedBy(person, options);
  if (Object.keys(values).length === 0) throw new SettingsError("NOTHING_CHANGED", 409, "You changed no setting yet, so there is nothing to keep.");
  file.change(person, kept => {
    const others = kept.sets.filter(one => one.name !== named.data);
    if (others.length >= MOST_SETS) throw new SettingsError("TOO_MANY_SETS", 409, `AMC keeps ${MOST_SETS} sets. Remove one first.`);
    return { ...kept, sets: [...others, { name: named.data, values }] };
  }, options);
  return named.data;
}

export function forgetSet(person: string, words: string, options: PersonalFileOptions = {}): void {
  file.change(person, kept => {
    if (!kept.sets.some(one => one.name === words)) throw new SettingsError("SET_UNKNOWN", 404, `You have no set called ${words}.`);
    return { ...kept, sets: kept.sets.filter(one => one.name !== words) };
  }, options);
}
