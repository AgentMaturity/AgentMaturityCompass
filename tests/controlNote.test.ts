import { describe, expect, it } from "vitest";
import { z } from "zod";
import { controlNoteFields, reviewOverdue } from "../src/governor/controlNote.js";
import { actionPolicyRuleSchema } from "../src/governor/actionPolicySchema.js";
import { toolDefinitionSchema } from "../src/toolhub/toolsSchema.js";
import { parseNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";

/**
 * HL-05: four optional notes on a control (`why`, `source`, `removeWhen`, `reviewBy`), defined once and spread into the
 * Action Policy rule, the tools.yaml tool entry and the hooks.json handler. They are notes: they change no decision.
 */
const notes = { why: "Deploys need a person.", source: "AGENTS.md:14", removeWhen: "CI deploys are signed.", reviewBy: "2027-01-31" };
const shapes: Record<string, (extra: Record<string, unknown>) => boolean> = {
  "Action Policy rule": (extra) => actionPolicyRuleSchema.safeParse({ actionClass: "DEPLOY", ...extra }).success,
  "tools.yaml tool entry": (extra) => toolDefinitionSchema.safeParse({ name: "bash", actionClass: "WRITE_LOW", ...extra }).success,
  "hooks.json handler": (extra) => {
    try {
      parseNativeCommandHooks(JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true", ...extra }] }] } }));
      return true;
    } catch { return false; }
  }
};

describe("the shared note fields", () => {
  const schema = z.object(controlNoteFields).strict();

  it("are all optional and trimmed", () => {
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ why: `  ${"w".repeat(500)}  ` }).why).toHaveLength(500);
    expect(schema.parse(notes)).toEqual(notes);
  });

  it("refuse an empty or oversized text and a date that is not a real calendar day", () => {
    for (const bad of [{ why: "w".repeat(501) }, { why: "" }, { why: "   " }, { source: "s".repeat(201) }, { removeWhen: "r".repeat(201) },
      { reviewBy: "2027-02-30" }, { reviewBy: "tomorrow" }, { reviewBy: 20270101 }, { reviewBy: "2027-01-31T00:00:00Z" }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
    expect(schema.safeParse({ reviewBy: "2028-02-29" }).success).toBe(true);
  });
});

describe.each(Object.keys(shapes))("%s", (name) => {
  const accepts = shapes[name]!;
  it("accepts the four fields and refuses bad values", () => {
    expect(accepts(notes)).toBe(true);
    expect(accepts({ why: "w".repeat(500) })).toBe(true);
    for (const bad of [{ why: "w".repeat(501) }, { why: "" }, { reviewBy: "2027-02-30" }, { reviewBy: "tomorrow" }, { reviewBy: 20270101 }]) {
      expect(accepts(bad), JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
  });
});

describe("reviewOverdue", () => {
  it("is past only when the UTC date of now is later than reviewBy", () => {
    const now = new Date("2026-12-03T23:30:00Z");
    expect(reviewOverdue("2026-12-02", now)).toBe(true);
    expect(reviewOverdue("2026-12-03", now)).toBe(false);
    expect(reviewOverdue("2026-12-04", now)).toBe(false);
    // The UTC date decides, not the local one: just after midnight UTC the previous day is past.
    expect(reviewOverdue("2026-12-03", new Date("2026-12-04T00:00:01Z"))).toBe(true);
  });
});
