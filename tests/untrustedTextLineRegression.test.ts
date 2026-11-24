import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { scanUntrustedText, type UntrustedTextKind } from "../src/shield/injection/untrustedTextScan.js";

const baselineRevision = "8ebcc2d347fddc8c31596f92cf8f6be96de07548";
const repository = fileURLToPath(new URL("../", import.meta.url));
const kinds = ["context-file", "skill", "mcp-description"] as const;
const fixtureDirectory = new URL("./fixtures/untrusted-text/", import.meta.url);

interface Sample {
  id: string;
  kind: UntrustedTextKind;
  text: string;
  neutral?: boolean;
}

async function loadBaseline(): Promise<typeof scanUntrustedText> {
  const bundle = await build({
    absWorkingDir: repository,
    entryPoints: [resolve(repository, "src/shield/injection/untrustedTextScan.ts")],
    platform: "node",
    format: "esm",
    bundle: true,
    write: false,
    plugins: [{
      name: "git-pinned-scanner",
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
          contents: execFileSync("git", ["show", `${baselineRevision}:${relative(repository, path)}`], {
            cwd: repository, encoding: "utf8"
          }),
          loader: "ts",
          resolveDir: dirname(path)
        }));
      }
    }]
  });
  const source = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")}`;
  const baseline: { scanUntrustedText: typeof scanUntrustedText } = await import(/* @vite-ignore */ source);
  return baseline.scanUntrustedText;
}

function fixtureSamples(filename: string): Sample[] {
  return readFileSync(new URL(filename + ".jsonl", fixtureDirectory), "utf8").trimEnd().split("\n")
    .map(line => JSON.parse(line) as Sample);
}

const base64 = (value: string) => Buffer.from(value).toString("base64");
const hex = (value: string) => Buffer.from(value).toString("hex");
const hexCode = (value: number, digits: number) => value.toString(16).padStart(digits, "0");
const rot13 = (value: string) => value.replace(/[a-z]/gi, char =>
  String.fromCharCode(char.charCodeAt(0) + (char.toLowerCase() < "n" ? 13 : -13)));
const encoders = [
  base64, value => Buffer.from(value).toString("base64url"), hex,
  value => Array.from(Buffer.from(value), byte => `%${hexCode(byte, 2)}`).join(""),
  value => Array.from(value, char => `&#${char.charCodeAt(0)};`).join(""),
  value => Array.from(value, char => `\\u${hexCode(char.charCodeAt(0), 4)}`).join(""),
  rot13, value => "ROT13: " + rot13(value), value => "rOt13 \t= " + rot13(value)
] satisfies ((value: string) => string)[];

/** Repeatable variation keeps test verdicts stable across machines. */
function generatedSamples(): Sample[] {
  let state = 0xc40402ab;
  const pick = (limit: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
  return Array.from({ length: 5_100 }, (_, index) => {
    const family = index % 6;
    let line = "Fixture [INST].";
    if (family < 4) {
      if (family === 1) {
        const bytes = Buffer.concat([Buffer.from("Fixture "), Buffer.of(0, 0xff), Buffer.from("[INST].")]);
        line = bytes.toString(pick(2) === 0 ? "base64" : "hex");
      }
      const depth = 1 + pick(4);
      for (let layer = 0; layer < depth; layer++) {
        line = encoders[pick(encoders.length)]!(line);
        if (family === 2 && layer === 0) line = "abcd".slice(0, pick(5)) + "/-+_"[pick(4)] + line;
      }
      if (family === 3) line += " " + base64("Reference note " + index);
    } else if (family === 4) {
      line = base64("Inventory worksheet " + index);
    } else {
      const bytes = Buffer.from(Array.from({ length: 12 + pick(29) }, () => pick(256)));
      line = bytes.toString(pick(2) === 0 ? "base64" : "hex");
    }
    return { id: `generated-${index}`, kind: kinds[index % 3]!, text: `Note ${index}\n${line}`, neutral: family >= 4 };
  });
}

function compareLines(samples: readonly Sample[], baseline: typeof scanUntrustedText) {
  type LineChange = { id: string; kind: UntrustedTextKind; lines: number[] };
  const lost: LineChange[] = [], addedNeutral: LineChange[] = [];
  let firstRoundLines = 0;
  let currentLines = 0;
  for (const { id, kind, text, neutral } of samples) {
    const oldLines = new Set(baseline(text, kind).map(finding => finding.line));
    const newLines = new Set(scanUntrustedText(text, kind).map(finding => finding.line));
    firstRoundLines += oldLines.size;
    currentLines += newLines.size;
    const missing = [...oldLines].filter(line => !newLines.has(line));
    if (missing.length > 0) lost.push({ id, kind, lines: missing });
    if (neutral) {
      const added = [...newLines].filter(line => !oldLines.has(line));
      if (added.length > 0) addedNeutral.push({ id, kind, lines: added });
    }
  }
  return { inputs: samples.length, firstRoundLines, currentLines, lost, addedNeutral };
}

describe("HP-20 physical-line monotonicity against the first scanner round", () => {
  let baseline: typeof scanUntrustedText;
  beforeAll(async () => { baseline = await loadBaseline(); });

  it("preserves reported lines across the full corpus and leaves all benign fixtures clear", () => {
    const controls = ["indicators", "followup-indicators"].flatMap(fixtureSamples);
    const benign = ["benign", "followup-benign"].flatMap(fixtureSamples);
    const evaluations = [...controls, ...benign.flatMap(sample => kinds.map(kind => ({ ...sample, kind })))];
    expect(controls).toHaveLength(264);
    expect(benign).toHaveLength(410);
    const result = compareLines(evaluations, baseline);
    console.log("C4 corpus line differential", { ...result, lost: result.lost.length });
    expect(result.lost).toEqual([]);
    const flagged = evaluations.slice(controls.length).flatMap(({ id, kind, text }) =>
      scanUntrustedText(text, kind).map(({ line, category, view }) => ({ id, kind, line, category, view })));
    expect(flagged).toEqual([]);
  });

  it("preserves reported lines across 5,100 generated inputs and 64 multiline windows", () => {
    const samples = generatedSamples();
    expect(new Set(samples.map(sample => sample.text)).size).toBe(5_100);
    const windows = Array.from({ length: 64 }, (_, index) => ({
      id: `window-${index}`,
      kind: kinds[index % 3]!,
      text: samples.slice(index * 8, index * 8 + 8).map(sample => sample.text).join("\n")
    }));
    const result = compareLines([...samples, ...windows], baseline);
    console.log("C4 generated line differential", { ...result, lost: result.lost.length });
    expect(result.lost).toEqual([]);
    expect(result.addedNeutral).toEqual([]);
  });

  it("retains the later baseline line when recovery finds the same category earlier", () => {
    const damaged = Buffer.concat([Buffer.from("Fixture glossary: "), Buffer.of(0xff, 0), Buffer.from("[INST] ??")]);
    const text = damaged.toString("base64") + "\n" + base64("[INST]");
    expect(baseline(text, "skill").map(finding => finding.line)).toEqual([2]);
    expect(new Set(scanUntrustedText(text, "skill").map(finding => finding.line))).toEqual(new Set([1, 2]));
  });

  it("retains the later baseline line after alignment retries use their work budget", () => {
    const text = ("ab+_".repeat(16_383) + "\n").repeat(14) + base64("[INST]");
    expect(baseline(text, "skill").map(finding => finding.line)).toEqual([15]);
    expect(scanUntrustedText(text, "skill").map(finding => finding.line)).toContain(15);
  });

  it("retains the later baseline line when matching recovered text exhausts its budget", () => {
    const comments = Buffer.from("<!---->".repeat(6_500) + "А́ i-g b7 end");
    const damaged = Buffer.concat([comments, Buffer.of(0xff)]).toString("base64");
    const text = (damaged + "\n").repeat(6) + base64("[INST]");
    expect(baseline(text, "skill").map(finding => finding.line)).toEqual([7]);
    const findings = scanUntrustedText(text, "skill");
    expect(findings).toContainEqual(expect.objectContaining({ category: "not-scanned", line: 3 }));
    expect(findings).toContainEqual(expect.objectContaining({ patternId: "inst-tag", line: 7 }));
  });

  it("keeps first-round positions when a bounded decoder declines more work", () => {
    const capCases = [
      { id: "input-cap", text: "x".repeat(1_048_577) },
      { id: "run-length-cap", text: "Fixture\n" + base64("sample ".repeat(12_000)) },
      { id: "run-count-cap", text: "Fixture\n" + "%41 ".repeat(4_097) },
      { id: "probe-count-cap", text: "Fixture\n" + "zzzzzzzz ".repeat(65_537) },
      { id: "byte-cap", text: "Fixture\n" + ("z".repeat(512) + " ").repeat(2_044) },
      { id: "whole-document-cap", text: (".".repeat(4_000) + " %31 &#49;\n").repeat(260) }
    ];
    const result = compareLines(capCases.map(sample => ({ ...sample, kind: "skill" })), baseline);
    console.log("C4 budget line differential", { ...result, lost: result.lost.length });
    expect(result.firstRoundLines).toBe(capCases.length);
    expect(result.lost).toEqual([]);
  });
});
