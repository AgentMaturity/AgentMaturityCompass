/** Whether a line may be kept: plain words on one line, without an address, a number or a key that points to a person. */
import { detectProtectedText } from "../dataflow/detectors.js";
import { foldText, IGNORABLE_SIGN } from "../dataflow/textViews.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";

const FOUND: Readonly<Record<string, string>> = Object.freeze({
  email: "an email address", phone: "a phone number", ssn: "a social security number", credit_card: "a card number",
  iban: "a bank account number", ip_address: "a computer's address", eu_vat: "a tax number", eu_national_id: "an ID number",
  passport_number: "a passport number", health_record_id: "a health record number"
});
const SECRET = "a key or a password";
/** These detectors match a keyword and the next word, so "VAT rules" matches too. A number has a digit. */
const NEEDS_DIGIT: ReadonlySet<string> = new Set(["eu_vat", "eu_national_id", "passport_number", "health_record_id"]);

// The shared detector knows North American phone numbers only. So nine digits or more in one run, with the signs people put
// into a phone number, are not kept either. Dates and opening hours written with dots are taken out first.
const DATE_OR_HOURS = new RegExp([
  String.raw`(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)`,
  String.raw`(?<![\d./])(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:\d{4}|\d{2})(?![./]?\d)`,
  String.raw`(?<!\d)\d{1,2}\.\d{2}\s?[-\u2013]\s?\d{1,2}\.\d{2}(?!\d)`
].join("|"), "g");
const LONG_NUMBER = /\d(?:[ ()./-]{0,3}\d){8}/;
/** A password and a PIN, and "is", in the ten languages a chat offers. The last ones are Arabic, Hindi and Chinese. */
const PASSWORD = String.raw`(?<!\p{L})(?:password|passcode|passphrase|passwort|kennwort|mot de passe|contraseña|senha|palavra-passe|şifrem?|parolam?`
  + String.raw`|\u0643\u0644\u0645\u0629 \u0627\u0644(?:\u0645\u0631\u0648\u0631|\u0633\u0631)|\u092a\u093e\u0938\u0935\u0930\u094d\u0921)|\u5bc6\u7801|\u53e3\u4ee4`;
const PIN = String.raw`(?<!\p{L})(?:pin(?![a-z])|geheimzahl|\u0627\u0644\u0631\u0642\u0645 \u0627\u0644\u0633\u0631\u064a|\u092a\u093f\u0928)`;
const IS = String.raw`(?:(?:is|ist|lautet|est|es|è|é|\u0647\u064a)(?!\p{L})|\u662f|\u4e3a|[:=])`;
/** Up to four words can stand between such a word and what it stands for: "the password for the shop is ...". */
const OF = String.raw`(?:\s+(?:for|of|to|on|at|für|von|vom|zum|zur|pour|du|de|para|da|do|per|di|del|della)(?:\s+[^\s:=]{1,40}){1,4}?)?`;
const KEY = String.raw`(?<!\p{L})(?:key|token|secret|schlüssel|clé|clave|chave|chiave|anahtarı?m?)s?(?!\p{L})`;
/** A word with letters and digits, as keys are. Shortcuts such as Ctrl+F5 are none. */
const mixed = (signs: string, least: number): string => String.raw`(?=${signs}{0,80}\d)(?=${signs}{0,80}\p{L})${signs}{${least},}`;
const MIXED = mixed(String.raw`[^\s+]`, 6);
/**
 * The shared detector reads passwords in code and settings. A person writes "my password is ..." or "my password ...": then
 * the next word counts only with a digit in it, so "password rules" may be kept. A PIN has four digits or more. Beside
 * "key", "token" or "secret" only a word with letters and digits counts, so "the token limit is 4096" may be kept.
 */
const SPOKEN_SECRET = new RegExp([
  String.raw`(?:${PASSWORD})(?:${OF}\s*${IS}\s*\S|\s*\S{0,80}\d)`,
  String.raw`${PIN}\D{0,20}\d{4}`,
  String.raw`${KEY}(?:${OF}\s*${IS}\s*${MIXED}|\s+${mixed(String.raw`[\p{L}\d]`, 12)})`,
  String.raw`(?<!\p{L})(?:api|licen[cs]e|product|activation)[ -]?key${OF}\s+${MIXED}`,
  String.raw`(?<!\p{L})(?:access|door|entry|gate|alarm|security)[ -]?code${OF}\s*(?:${IS}\s*)?\d{4}`,
  String.raw`(?<!\p{L})log-?in\s*${IS}\s*(?!https?:)\S{1,80}\s*[/|]\s*\S{0,80}\d`
].join("|"), "iu");

/** A digit of any script as 0 to 9. The ten digits of a script stand next to each other, the zero first. */
function asciiDigit(digit: string): string {
  const code = digit.codePointAt(0)!;
  let value = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(code - value - 1))) value++;
  return String(value % 10);
}

/** What AMC found that points to a person or opens something, in plain words. Empty: the line may be kept. */
export function identifiersIn(typed: string): readonly string[] {
  // As the words read, not as they were typed: a sign nobody sees splits no address, and a number is one in every script.
  const text = foldText(typed).replace(/\p{Nd}/gu, asciiDigit);
  const spans = detectProtectedText(text)
    .filter(span => !NEEDS_DIGIT.has(span.detector) || /\d/.test(text.slice(span.start, span.end)))
    // Four numbers with dots are a computer's address, five are a French phone number.
    .filter(span => span.detector !== "ip_address" || !(/^\.\d/.test(text.slice(span.end)) || /\d\.$/.test(text.slice(0, span.start))));
  const found = spans.map(span => FOUND[span.detector] ?? SECRET);
  if (secretRegions(text).length > 0 || SPOKEN_SECRET.test(text)) found.push(SECRET);
  if (found.length === 0 && LONG_NUMBER.test(text.replace(DATE_OR_HOURS, "x"))) found.push("a long number");
  return [...new Set(found)];
}

/** Letters of the scripts that are written with joiners: Arabic, Persian, Hindi and their neighbours. */
const JOINED = String.raw`(?!${IGNORABLE_SIGN})[${["Arab", "Syrc", "Deva", "Beng", "Guru", "Gujr", "Orya", "Taml", "Telu", "Knda", "Mlym", "Sinh", "Khmr", "Mymr"]
  .map(script => String.raw`\p{scx=${script}}`).join("")}]`;
const EMOJI = String.raw`\p{Extended_Pictographic}`;
/** One joiner after such a letter or between two emoji, and one sign that gives an emoji or a key its colours. */
const NEEDED = String.raw`(?<=${JOINED})[\u200c\u200d]|(?<=${EMOJI}\ufe0f?[\u{1f3fb}-\u{1f3ff}]?)\u200d(?=${EMOJI})|(?<=${EMOJI})\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)`;
const HIDDEN = new RegExp(String.raw`(${NEEDED})|${IGNORABLE_SIGN}|(?!\s)[\p{Cc}\p{Cs}]`, "gu");

/**
 * The line as it is kept: one line, single spaces, and no characters a person cannot see. Hidden ones could carry words
 * for the AI that nobody reads on the page. Only the ones that a word or an emoji is written with stay.
 */
export function plainLine(text: string): string {
  return text.replace(HIDDEN, "$1").normalize("NFC").replace(/[\s\u2800]+/gu, " ").trim();
}
