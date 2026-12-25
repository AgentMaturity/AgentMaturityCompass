/** What a setting is. The register (src/settings/register.ts) describes each one once, and every place reads it there. */
import { z } from "zod";
import { siteName } from "../utils/siteName.js";

/** The parts of the settings page, in this order. */
export const SETTING_GROUPS = {
  look: { title: "Look and reading", about: "How AMC looks to you." },
  account: { title: "Your account", about: "How long you stay signed in, and when AMC locks." },
  chat: { title: "Chat", about: "How your chats work." },
  ai: { title: "AIs and thinking", about: "Which AI answers, and how hard it thinks." },
  told: { title: "What every AI is told", about: "What AMC tells each AI about you and the answers you like." },
  keys: { title: "Keyboard", about: "What the keys do." },
  messages: { title: "Sounds and messages", about: "When and how AMC calls you." },
  privacy: { title: "Privacy and history", about: "What AMC keeps, and for how long." },
  rules: { title: "What an AI may do", about: "Where AMC asks you first, and what it refuses." },
  tools: { title: "Tools and connections", about: "What an AI can use." },
  helpers: { title: "Helpers and schedules", about: "More AIs for one task, and work at set times." },
  records: { title: "Records and copies", about: "Keep a copy of the workspace, and decide how long things stay." },
  computer: { title: "This computer", about: "The version of AMC, a check of its set-up, and the chat in a terminal." },
  workspace: { title: "The workspace", about: "What counts for everybody here. Each place says who may change it." },
  sets: { title: "Sets and moving", about: "Change many settings with one press. You see each change before it counts." }
} as const satisfies Record<string, { readonly title: string; readonly about: string }>;
export type SettingGroup = keyof typeof SETTING_GROUPS;

/** When a change counts. */
export const TAKES_EFFECT = { now: "At once", chat: "In new chats" } as const;

export type SettingControl =
  | { readonly kind: "switch"; readonly default: boolean }
  /** Each value with the word a person reads. */
  | { readonly kind: "choice"; readonly values: Readonly<Record<string, string>>; readonly default: string }
  /** `null` as the default means that AMC or the AI chooses, or what `empty` says. */
  | { readonly kind: "number"; readonly min: number; readonly max: number; readonly step?: number; readonly unit?: string; readonly default: number | null;
      /** What an empty field means, in a word or two. Left out: no limit. */ readonly empty?: string }
  | { readonly kind: "text"; readonly longest: number; readonly lines?: true; /** Shown as a name: nothing in it may turn the direction of the words around it. */ readonly name?: true; /** The form of the words, and one that has it. */ readonly like?: string; readonly example?: string; readonly default: string }
  /** `values`: only these entries, each with the word a person reads. The page shows them as ticks. `line`: how each entry looks, as a pattern, and one that fits. `entries`: each one is the name of a site. */
  | { readonly kind: "list"; readonly entries?: "site"; readonly most: number; readonly longest: number; readonly shortest?: number; readonly values?: Readonly<Record<string, string>>;
      readonly line?: { readonly shape: string; readonly example: string }; readonly default: readonly string[] }
  /** One word for each name, for example the keys of an action. `between`: the word is a whole number in these limits. */
  | { readonly kind: "map"; readonly most: number; readonly longest: number; readonly between?: readonly [number, number]; readonly default: Readonly<Record<string, string>> };

export interface Setting {
  readonly group: SettingGroup;
  readonly title: string;
  /** One or two short sentences: what changes for the person. */
  readonly help: string;
  /** What to know before a change: what it costs, what leaves this computer, or what gets harder. */
  readonly careful?: string;
  /** The question that a person answers before anything but the default is kept, when a change does something that cannot be taken back. */
  readonly asks?: string;
  /** More words that find it. */
  readonly find?: string;
  /** The words that a choice sends to an AI, by the name of the choice. The person can read them beside the setting. */
  readonly reads?: Readonly<Record<string, string>>;
  /** Shown only in Pro. */
  readonly pro?: true;
  /** The pages of the console read it, so a page gets it with the sign-in. */
  readonly page?: true;
  /** One chat can have its own value. */
  readonly chat?: true;
  /** A person takes it anew for each chat. It is never a usual choice, so no list of settings has it. */
  readonly once?: true;
  readonly takesEffect: keyof typeof TAKES_EFFECT;
  readonly control: SettingControl;
}

export type SettingValue = boolean | number | string | readonly string[] | Readonly<Record<string, string>>;

/** A value in the words of its control. */
export function inWords(control: SettingControl, value: SettingValue | null): string {
  if (value === null && control.kind === "number" && control.empty !== undefined) return control.empty;
  if (value === null || value === "") return "nothing set";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (control.kind === "choice") return control.values[String(value)] ?? String(value);
  if (control.kind === "number") return `${String(value)}${control.unit === undefined ? "" : ` ${control.unit}`}`;
  if (typeof value !== "object") return String(value);
  const names = control.kind === "list" ? control.values : undefined;
  const entries = Array.isArray(value) ? (value as readonly string[]).map(one => names?.[one] ?? one) : Object.entries(value).map(([name, text]) => `${name}=${text}`);
  return entries.length === 0 ? "nothing set" : entries.join(", ");
}

/** Kept open: a setting that a later AMC adds or drops must not make a file with settings unreadable. */
export const settingIdShape = z.string().max(80).regex(/^[a-z]+(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){1,3}$/);
export const storedValue: z.ZodType<SettingValue> = z.union([z.boolean(), z.number(), z.string().max(8000), z.array(z.string().max(500)).max(200),
  z.record(z.string().max(64), z.string().max(500))]);

/** The settings of one chat, in its request and in its signed record. Words of a person are never among them. */
export const chosenForChat: z.ZodType<Readonly<Record<string, SettingValue>>> = z.record(settingIdShape, storedValue)
  .refine(values => Object.keys(values).length <= 64 && JSON.stringify(values).length <= 4096);

/** The value a control holds. */
export type ControlValue<C extends SettingControl> =
  C extends { readonly kind: "switch" } ? boolean
    : C extends { readonly kind: "choice"; readonly values: infer V } ? keyof V & string
      : C extends { readonly kind: "number"; readonly default: null } ? number | null
        : C extends { readonly kind: "number" } ? number
          : C extends { readonly kind: "text" } ? string
            : C extends { readonly kind: "list" } ? readonly string[] : Readonly<Record<string, string>>;

const NO_CONTROLS = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;
const NO_CONTROLS_NOR_TURNS = /^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]*$/u;
const NO_CONTROLS_BUT_LINES = /^(?:[^\p{Cc}\p{Zl}\p{Zp}]|\n)*$/u;
/** The length without blanks and signs that nobody sees at both ends, so that three blanks are no word. */
const visibleLength = (word: string): number => word.replace(/^[\s\p{Cf}]+|[\s\p{Cf}]+$/gu, "").length;

/** What the control accepts from a person. */
export function valueSchema(control: SettingControl): z.ZodType<SettingValue> {
  switch (control.kind) {
    case "switch": return z.boolean();
    case "choice": return z.string().refine(value => Object.hasOwn(control.values, value));
    case "number": {
      const { min, max, step = 1 } = control;
      // Steps of 0.1 are not exact in binary, so the distance to the next step counts, not the remainder.
      return z.number().min(min).max(max).refine(value => Math.abs((value - min) / step - Math.round((value - min) / step)) < 1e-6);
    }
    case "text": return z.string().max(control.longest).regex(control.lines ? NO_CONTROLS_BUT_LINES : control.name ? NO_CONTROLS_NOR_TURNS : NO_CONTROLS).regex(new RegExp(control.like ?? "", "u"));
    case "list": return z.array(z.string().min(1).max(control.longest).regex(NO_CONTROLS).refine((word) => visibleLength(word) >= (control.shortest ?? 0))).max(control.most)
      .refine(items => new Set(items).size === items.length && (control.values === undefined || items.every(one => Object.hasOwn(control.values!, one)))
        && (control.line === undefined || items.every(item => new RegExp(control.line!.shape, "u").test(item)))
        && (control.entries !== "site" || items.every(one => siteName(one) !== null)));
    case "map": return z.record(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,63}$/), z.string().max(control.longest).regex(NO_CONTROLS)
      .refine(word => control.between === undefined || /^[1-9][0-9]*$/.test(word) && Number(word) >= control.between[0] && Number(word) <= control.between[1]))
      .refine(value => Object.keys(value).length <= control.most);
  }
}
