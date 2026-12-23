import { describe, expect, it } from "vitest";
import { redactSdkText } from "../src/sdk/amcEvidence.js";
import { showable } from "../src/studio/nativeTaskLiveSecrets.js";

/**
 * Live words arrive in pieces, so a secret can be cut anywhere. No piece may show a part of it, although the redaction
 * rule matches only the whole secret. The secrets are put together here, so none stands in this file.
 */
const run = (length: number): string => "Zq7kWx42".repeat(160).slice(0, length);
const upper = (length: number): string => run(length).toUpperCase();
const lower = (length: number): string => run(length).toLowerCase();
const pair = (): string => Buffer.from("alice:Zq7kWx42").toString("base64");

/** What it is, the public text before it, the secret, the text after it. */
const SAMPLES: readonly (readonly [string, string, string, string])[] = [
  ["AWS key", "AKIA", upper(16), ""],
  ["AWS secret", "aws_secret_access_key=\"", run(40), "\""],
  ["GitHub token", "ghp_", run(36), ""],
  ["GitHub fine-grained token", "github_pat_", run(40), ""],
  ["Anthropic key", "sk-ant-", run(40), ""],
  ["OpenAI key", "sk-", run(24), ""],
  ["OpenAI project key", "sk-proj-", run(40), ""],
  ["Stripe key", "sk_live_", run(24), ""],
  ["Google key", "AIza", run(35), ""],
  ["xAI key", "xai-", run(24), ""],
  ["Slack token", "xoxb-", run(24), ""],
  ["Slack address", "https://hooks.slack.com/services/", `T${upper(8)}/B${upper(8)}/${run(24)}`, ""],
  ["Slack address without https", "hooks.slack.com/services/", `T${upper(8)}/B${upper(8)}/${run(24)}`, ""],
  ["private key", "-----BEGIN RSA PRIVATE KEY-----\n", `${run(64)}\n${run(64)}\n${run(20)}`, "\n-----END RSA PRIVATE KEY-----"],
  ["database address", "postgres://", `zq:${run(8)}@db.example.com/x`, ""],
  ["API key field", "api_key: \"", run(24), "\""],
  ["API key field with a look-alike letter", "\u0430pi_key=", run(24), ""],
  ["password in an address", "https://", `zq:${run(8)}`, "@example.com/x"],
  ["long password in an address", "https://", `zq:${run(256)}`, "@example.com/x"],
  ["Basic header", "Authorization: Basic ", pair(), ""],
  ["Basic token in a sentence", "Basic ", pair(), ""],
  ["Bearer token", "Bearer ", run(32), ""],
  ["Bearer token with escaped slashes", "Bearer ", `${run(3)}\\/${run(12)}\\\\/${run(12)}`, ""],
  ["JWT", "ey", `J${run(20)}.${run(40)}.${run(43)}`, ""],
  ["AMC lease", "ey", `J${run(140)}.${run(86)}`, ""],
  ["AMC lease id", "lease_", lower(20), ""],
  ["AMC token", "amc_", lower(20), ""],
  ["XML field", "<password>", "Zq 7k", "</password>"],
  ["XML field with an attribute", "<api_key kind=\"a>b\">", run(9), "</api_key >"],
  ["XML field whose name only ends in a secret word", "<githubToken>", run(12), "</githubToken>"],
  ["XML field in CDATA", "<password><![CDATA[", "Zq<7k", "]]></password>"],
  ["XML field that goes on in CDATA", "<password>", "Zq<![CDATA[7k<b>4]]>", "</password>"],
  ["XML field after a comment", "<password><!-- a -->", "Zq7k", "</password>"],
  // The rule reads a CDATA section or a comment of a field up to 1,024 characters.
  ...[893, 1013, 1023, 1024].flatMap(length => [["CDATA", "<![CDATA[", "]]>"], ["a comment", "<!--", "-->"]].map(([kind, open, close]) =>
    [`XML field with ${length} characters in ${kind}`, `<password>${open}`, run(length), `${close}</password>`] as const)),
  ["XML field with a blank line", "<password>", `${run(9)}\n\n${run(9)}`, "</password>"],
  ["XML field with a blank line in CDATA", "<secret><![CDATA[", `${run(9)}\n\n${run(9)}`, "]]></secret>"],
  ["XML field that holds words and a database address", "<password>", `Zq is for postgres://zq:${run(9)}@db.example.com/x until May`, "</password>"],
  ["XML field that ends with a database address", "<password>", `Zq is for postgres://zq:${run(9)}@db.example.com/x`, "</password>"],
  ["XML field with a session token", "<SessionToken>", run(1200), "</SessionToken>"],
  ["HTML input", "<input type=\"password\" name=\"password\" value=\"", "Zq7>k", "\">"],
  ["HTML input, value first", "<input value='", "Zq7k", "' name=\"password\">"],
  ["HTML input with a blank line", "<input value=\"", `${run(9)}\n\n${run(9)}`, "\" name=\"password\">"],
  ["OpenAI key that touches an AWS key", `AKIA${upper(16)}sk-`, run(24), ""]
];

describe("a secret that is cut into pieces is never shown in part", () => {
  it.each(SAMPLES)("%s", (_name, before, secret, after) => {
    const text = `Here it is: ${before}${secret}${after} That is all.`, start = secret.slice(0, 2);
    expect(text.split(start)[0], "the sample shows its secret only once it starts").toBe(`Here it is: ${before}`);
    expect(redactSdkText(text), "the redaction rule knows this secret").not.toContain(start);
    // Piece by piece, one character at a time.
    let waits = 0;
    for (let length = 1; length <= text.length; length += 1) {
      const shown = showable(text.slice(0, length), waits);
      expect(shown.text, `after ${length} characters`).not.toContain(start);
      waits = shown.waits;
    }
    // In two pieces, cut at every place.
    for (let cut = 1; cut < text.length; cut += 1) {
      const first = showable(text.slice(0, cut), 0);
      expect(first.text, `cut after ${cut} characters`).not.toContain(start);
      expect(showable(text, first.waits)).toEqual({ text: redactSdkText(text), waits: text.length });
    }
  });

  it("keeps a secret back that is longer than the text it looks at", () => {
    const secret = `J${run(200).repeat(40)}.${run(200).repeat(40)}.${run(43)}`, text = `Token: ey${secret} That is all.`;
    let waits = 0;
    for (let length = 0; length < text.length; length += 700) {
      const shown = showable(text.slice(0, length), waits);
      expect(shown.text).not.toContain("Zq");
      waits = shown.waits;
    }
    expect(showable(text, waits).text).toBe("Token: <AMC_REDACTED> That is all.");
  });
});

describe("ordinary words do not wait", () => {
  it("shows every word at once, the first one too", () => {
    const text = "The first step keeps a record. It costs 3 < 5 cents; see section 2.1 and a/b.\n\n```ts\nconst total = items.length;\n```\nGrüße, 你好。";
    for (let length = 1; length <= text.length; length += 1) {
      expect(showable(text.slice(0, length), 0)).toEqual({ text: text.slice(0, length), waits: length });
    }
  });

  it("shows a web address as soon as it can hold no password", () => {
    expect(showable("See https://example.com", 0).text).toBe("See https:");
    expect(showable("See https://example.com/pa", 0).text).toBe("See https://example.com/pa");
    expect(showable("const all = 1; // eve", 0).text).toBe("const all = 1; // eve");
  });

  it("waits at a field until the next tag or the end of the answer, however long that takes", () => {
    const words = "Then save the file, start the program again and look at the first line of the log.\n\n".repeat(40);
    for (const start of ["Replace <password>", "Use an <input"]) {
      const text = `${start} here. ${words}`;
      let waits = 0;
      for (let length = start.length; length <= text.length; length += 10) {
        const shown = showable(text.slice(0, length), waits);
        expect(start.startsWith(shown.text), shown.text).toBe(true);
        waits = shown.waits;
      }
      const tag = `${start} here. Then <b>`;
      expect(showable(tag, 0)).toEqual({ text: tag, waits: tag.length });
    }
  });

  it.each([
    ["short codes in lines", `<password>${"Zq7k-4xWp\n".repeat(160)}</password>`],
    ["pairs of digits", `<private_key>${"00:c3:7a:91:5e:\n".repeat(120)}</private_key>`],
    ["words", `<password>${"orange river lamp ".repeat(90)}</password>`],
    ["an input whose name comes late", `<input value="Zq7k-4xWp" ${'data-note="plain words here" '.repeat(50)}name="password">`]
  ])("never shows a part of a long field: %s", (_kind, secret) => {
    const text = `Here it is: ${secret} End.`, whole = redactSdkText(text);
    expect(whole).not.toBe(text);
    let waits = 0;
    for (let length = 1; length <= text.length; length += 7) {
      const shown = showable(text.slice(0, length), waits);
      expect(whole.startsWith(shown.text), shown.text.slice(-60)).toBe(true);
      waits = shown.waits;
    }
  });
});
