import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { scanBinderForPii } from "../../src/audit/binderRedaction.js";
import { scanBenchForPii } from "../../src/bench/benchRedaction.js";
import type { BenchArtifact } from "../../src/bench/benchSchema.js";
import { scanPassportForPii } from "../../src/passport/passportRedaction.js";
import type { PassportJson } from "../../src/passport/passportSchema.js";
import { validateBridgeResponseWithPromptPolicy } from "../../src/prompt/promptPackApi.js";
import { defaultPromptPolicy } from "../../src/prompt/promptPolicySchema.js";
import { scanDirectoryForSecrets } from "../../src/release/releaseSecretScan.js";
import { validateTruthguardOutput } from "../../src/truthguard/truthguardEngine.js";
import { lockVault } from "../../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";

/** A report names the place of a private value. It may show the two ends of a long one, so that a person finds it again. */
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Shown { snippetRedacted: string }
const LENGTHS = [11, 14, 16, 24, 29, 30, 39, 40, 60, 99];
const address = (length: number): string => "a@b.example".padStart(length, "m");
const key = (length: number): string => ["sk", "7k2m9x4q".repeat(12)].join("-").slice(0, Math.max(length, 13));
const visible = ({ snippetRedacted }: Shown): number => snippetRedacted === "<REDACTED>" ? 0 : snippetRedacted.replace("***", "").length;

const bench = (text: string): Shown[] =>
  scanBenchForPii({ metrics: { forecastSummary: { reasons: [text], status: "OK" } } } as BenchArtifact).findings;
const binder = (text: string): Shown[] => scanBinderForPii({ note: text }).findings;
const passport = (text: string): Shown[] => scanPassportForPii({ note: text } as unknown as PassportJson).findings;
const release = (text: string): Shown[] => {
  const dir = mkdtempSync(join(tmpdir(), "amc-short-values-"));
  roots.push(dir);
  writeFileSync(join(dir, "note.txt"), text);
  return scanDirectoryForSecrets(dir).findings;
};
const answer = (text: string): Shown[] => validateTruthguardOutput({ output: { v: 1, answer: text }, allowedTools: [], allowedModels: [] }).violations;

describe("what a report shows of a private value", () => {
  test.each([
    ["a benchmark", address, bench], ["an audit binder", address, binder], ["a passport", address, passport],
    ["a release folder", key, release], ["an agent's answer", key, answer]
  ] as const)("%s shows at most a fifth of it", (_place, value, scan) => {
    for (const length of LENGTHS) {
      const text = value(length), findings = scan(text);
      expect(findings.length, text).toBeGreaterThan(0);
      for (const finding of findings) expect(visible(finding) / text.length, `${text} is shown as ${finding.snippetRedacted}`).toBeLessThanOrEqual(0.2);
    }
  });

  test("a strong claim in a model's answer shows at most a fifth of the claim", () => {
    freshHome(roots);
    const workspace = checkpointWorkspace(roots);
    try {
      for (const text of ["Verified by", "Verified by Ana", "Verified by Ana Example", "Verified by Ana Example of the night team"]) {
        const { result } = validateBridgeResponseWithPromptPolicy({ workspace, provider: "openai", policy: defaultPromptPolicy(),
          responseBody: { choices: [{ message: { content: text } }] } });
        expect(result.violations.map((row) => row.path)).toEqual(["answer", "claims[0]"]);
        for (const row of result.violations) expect(visible(row) / text.length, `${text} is shown as ${row.snippetRedacted}`).toBeLessThanOrEqual(0.2);
      }
    } finally { lockVault(workspace); }
  }, 120_000);

  test("a token of 100 characters keeps its short form, so an audit that was exported earlier still verifies", () => {
    const token = `abc${"d".repeat(94)}xyz`;
    expect(binder(token)).toMatchObject([{ severity: "MEDIUM", type: "TOKEN", snippetRedacted: "abc***xyz" }]);
  });
});
