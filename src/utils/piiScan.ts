import { z } from "zod";

export const piiFindingSchema = z.object({
  severity: z.enum(["HIGH", "MEDIUM", "LOW"]),
  type: z.enum(["EMAIL", "URL", "FILE_PATH", "TOKEN", "PRIVATE_KEY", "FREE_TEXT"]),
  path: z.string().min(1),
  snippetRedacted: z.string().min(1)
});

type Finding = z.infer<typeof piiFindingSchema>;
type Rule = Pick<Finding, "severity" | "type"> & { pattern: RegExp };

export function visitStrings(value: unknown, visit: (path: string, text: string) => void, path = ""): void {
  if (typeof value === "string") {
    visit(path, value);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => visitStrings(item, visit, `${path}[${index}]`));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      visitStrings(item, visit, path ? `${path}.${key}` : key);
    }
  }
}

/** Shows the two ends of a value only when they are at most a fifth of it, so a short address or key stays hidden as a whole. */
export function redactSnippet(input: string, shown = 3): string {
  return input.length < shown * 10 ? "<REDACTED>" : `${input.slice(0, shown)}***${input.slice(-shown)}`;
}

/** The two formats recognise different path roots and quoting characters. */
export function piiRules(pathsAndUrls: Rule[]): Rule[] {
  return [
    { severity: "HIGH", type: "PRIVATE_KEY", pattern: /BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY/g },
    { severity: "HIGH", type: "EMAIL", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
    ...pathsAndUrls,
    { severity: "HIGH", type: "TOKEN", pattern: /\b(?:sk-[A-Za-z0-9]{10,}|AIza[0-9A-Za-z\-_]{20,}|Bearer\s+[A-Za-z0-9._\-]{10,})\b/g },
    { severity: "HIGH", type: "TOKEN", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { severity: "MEDIUM", type: "TOKEN", pattern: /\b[A-Za-z0-9+/_-]{100,}={0,2}\b/g }
  ];
}

export function scanPii(value: object, rules: Rule[], exempt: (path: string, text: string) => boolean,
  allowsLongText: (path: string) => boolean): Finding[] {
  const findings: Finding[] = [];
  visitStrings(value, (path, text) => {
    if (exempt(path, text)) return;
    for (const rule of rules) {
      for (const match of text.matchAll(rule.pattern)) {
        findings.push({ severity: rule.severity, type: rule.type, path, snippetRedacted: redactSnippet(match[0] ?? text) });
      }
    }
    if (!allowsLongText(path) && /\s/.test(text) && text.length > 40) {
      findings.push({ severity: "HIGH", type: "FREE_TEXT", path, snippetRedacted: redactSnippet(text) });
    }
  });
  return findings;
}
