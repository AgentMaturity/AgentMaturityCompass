import { expect, test } from "vitest";
import { adapterOutput } from "../src/adapters/adapterOutput.js";
import { SCRUB_PLACEHOLDER } from "../src/exec/outputCollector.js";

const lease = "fixture-long-credential";
function run(parts: Buffer[]) {
  const printable: string[] = [];
  const capture = adapterOutput(lease, line => printable.push(line));
  for (const part of parts) capture.push(part);
  capture.end();
  return printable;
}

test("a credential and a multibyte note stay safe at every byte split", () => {
  const bytes = Buffer.from("Δ🌿 " + lease + "\n" + lease + " completed");
  for (let cut = 0; cut <= bytes.length; cut++) {
    const output = run([bytes.subarray(0, cut), bytes.subarray(cut)]);
    expect(output.join("")).toBe("Δ🌿 " + SCRUB_PLACEHOLDER + "\n" + SCRUB_PLACEHOLDER + " completed");
    expect(output.slice(0, -1).every(part => part.endsWith("\n"))).toBe(true);
  }
});

test("overlong lines do not publish any prefix or tail and the next line survives", () => {
  const output = run([Buffer.from("first\nprivate-prefix"), Buffer.alloc(1024 * 1024, 65),
    Buffer.from("private-tail\nlast\n")]);
  expect(output.join("")).toBe("first\n[amc: output line longer than 1 MiB omitted]\nlast\n");
  expect(run([])).toEqual([]);
});
