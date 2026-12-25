import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * P0-11: the channel map in docs/security/channel-map.json is normative, so
 * every enforcement point it cites must exist as a file and a symbol, every
 * owner must be a plan key, and every failure row must name a test or an owner.
 */
const SCRIPT = resolve("scripts/check-threat-model.mjs");
const FIXTURES = "tests/fixtures/threat-model";
const MAP = "docs/security/channel-map.json";

function check(path?: string, release = false) {
  const result = spawnSync(process.execPath, [SCRIPT, ...(path ? [path] : []), ...(release ? ["--release"] : [])], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("check-threat-model", () => {
  test("a valid map passes", () => {
    const { status, output } = check(`${FIXTURES}/valid.json`);
    expect(output).toContain("ok");
    expect(status).toBe(0);
  });

  test("a cited path that does not exist fails and names the entry", () => {
    const { status, output } = check(`${FIXTURES}/missing-path.json`);
    expect(status).toBe(1);
    expect(output).toContain("channel network-egress");
    expect(output).toContain("src/tools/noSuchFile.ts does not exist");
  });

  test("a symbol absent from its file fails", () => {
    const { status, output } = check(`${FIXTURES}/missing-symbol.json`);
    expect(status).toBe(1);
    expect(output).toContain("channel network-egress");
    expect(output).toContain("hostAllowedX does not occur in src/gateway/server.ts");
  });

  test("an owner that is not a plan key fails", () => {
    const { status, output } = check(`${FIXTURES}/bad-owner.json`);
    expect(status).toBe(1);
    expect(output).toContain("channel network-egress");
    expect(output).toContain("P9-99");
  });

  test("a failure row with no test and no owner fails", () => {
    const { status, output } = check(`${FIXTURES}/orphan-failure-row.json`);
    expect(status).toBe(1);
    expect(output).toContain("failure recorder-fails-after-effect");
    expect(output).toContain("names no test and no owner");
  });

  test("the real channel map covers the console bridge and three registries with 20 channels and 8 failure rows", () => {
    const { status, output } = check();
    expect(output).toContain("ok");
    expect(status).toBe(0);
    const map = JSON.parse(readFileSync(MAP, "utf8")) as { channels: unknown[]; failurePolicy: unknown[] };
    expect(map.channels).toHaveLength(20);
    for (const id of ["cli-bridge", "pack-registry", "plugin-registry", "bench-registry"]) {
      expect(map.channels).toContainEqual(expect.objectContaining({ id, owners: expect.arrayContaining([expect.stringMatching(/^T-/)]) }));
    }
    expect(map.failurePolicy).toHaveLength(8);
  });

  test("the threat model document names every channel, failure row and ASI id in the map", () => {
    const doc = readFileSync("docs/security/THREAT_MODEL.md", "utf8");
    const map = JSON.parse(readFileSync(MAP, "utf8")) as {
      channels: Array<{ id: string; name: string }>; failurePolicy: Array<{ id: string }>;
    };
    for (const channel of map.channels) {
      expect(doc, channel.id).toContain(`\`${channel.id}\``);
      expect(doc, channel.name).toContain(`### ${channel.name}`);
    }
    for (const row of map.failurePolicy) expect(doc, row.id).toContain(`\`${row.id}\``);
    for (let n = 1; n <= 10; n += 1) expect(doc).toContain(`ASI${String(n).padStart(2, "0")}`);
  });
});

describe("security release review", () => {
  const doc = readFileSync("docs/security/THREAT_MODEL.md", "utf8");
  const raw = readFileSync(MAP, "utf8");
  const map = JSON.parse(raw);
  const reviews = [
    ["retention", "withDeletionGate", /retention deletes without|without a legal-hold check/i],
    ["withdrawal", "killSwitchDenial", /no kill switch/i],
    ["generated passphrase", "generatedPassphraseForInit", /guessable passphrase|skip-vault-.{0,30}Date\.now\(\)/i],
    ["change passphrase", "changeVaultPassphraseInteractive", /no (?:`?amc vault`? )?command (?:to )?change|no passphrase change/i],
    ["image", "NODE_IMAGE", /unpinned base image|none on main.{0,15}gap: digest pins/i],
    ["recording failure", "recorderFailure", /swallow(?:ed|s)?|nothing waits or reconciles/i]
  ] as const;
  test.each(reviews)("%s control cites today's source and retires the prior statement", (_topic, symbol, stale) => {
    expect((doc + raw).match(stale)?.[0]).toBeUndefined();
    expect(doc.includes(symbol)).toBe(true);
    expect(raw.includes(symbol)).toBe(true);
  });
  test("the deployment instructions say where to rotate an existing vault passphrase", () => {
    const section = doc.split("### Helm and Compose")[1]!.split("\n##")[0]!;
    expect(section).toContain("`amc vault passphrase` invokes `changeVaultPassphraseInteractive`");
    expect(section).toContain("tests/vaultPassphraseChange.test.ts");
  });
  test.each([
    ["cli-bridge", "Studio command bridge"], ["pack-registry", "Pack registry"],
    ["plugin-registry", "Plugin registry"], ["bench-registry", "Benchmark registry"]
  ])("maps the threats, limits and ASI categories of %s", (id, title) => {
    const section = doc.split("### " + title + "\n")[1]!.split("\n##")[0]!;
    for (const threat of ["Spoofing", "Tampering", "Repudiation", "Information disclosure", "Denial of service", "Elevation of privilege"]) {
      expect(section, title).toContain("- " + threat);
    }
    const channel = map.channels.find((row: { id: string }) => row.id === id);
    for (const category of channel.asi) {
      expect(doc.split("\n").find(line => line.startsWith("| " + category + " |"))).toContain("`" + id + "`");
    }
  });
  test("the review index covers each control once and carries an accountable owner", () => {
    for (let n = 1; n <= 20; n++) {
      const entries = doc.split("\n").filter(line => line.startsWith("| S" + n + " |"));
      expect(entries, "S" + n).toHaveLength(1);
      expect(entries[0]).toMatch(/ (checked locally|partial|by design|operational) \| .+ \| .+ \|$/);
    }
  });
  test("a date outside the 30-day review window or a missing Git object cannot qualify", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "amc-security-release-"));
    const file = resolve(dir, "review.json");
    for (const [change, reason] of [
      [{ verifiedAt: "2021-06-01" }, /older than 30 days/i],
      [{ verifiedAt: "2098-06-01" }, /future/i],
      [{ verifiedAt: "2026-02-31" }, /invalid calendar date/i],
      [{ verifiedAt: new Date().toISOString().slice(0, 10), commit: "0".repeat(40) }, /verified commit/i]
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...map, ...change }));
      const result = check(file, true);
      expect(result.status).toBe(1);
      expect(result.output).toMatch(reason);
    }
  });
});
