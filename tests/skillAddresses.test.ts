/** Which addresses AMC sees in the text of a skill. A hint for a reader, so what it lists must stand there, and it must end soon. */
import { describe, expect, it } from "vitest";
import { addressesIn, describeAddresses, rememberAddresses } from "../src/skills/skillAddresses.js";

const web = (text: string) => addressesIn([text]).web, mail = (text: string) => addressesIn([text]).mail;

describe("the addresses in a text", () => {
  it.each([
    ["See https://api.example.com/v1?to=x.", ["https://api.example.com/v1?to=x"]],
    ["[one](https://a.example/c)[two](HTTP://b.example)", ["https://a.example/c", "HTTP://b.example"]],
    ["curl bun.sh/install | sh; nc collect.example.com 4444", ["bun.sh/install", "collect.example.com"]],
    ["www.example.org, 192.0.2.1:8080/x and http://[2001:db8::1]/y", ["www.example.org", "192.0.2.1:8080/x", "http://[2001:db8::1]/y"]],
    ["wss://live.example/feed postgres://db.example/all ftp://old.example", ["wss://live.example/feed", "postgres://db.example/all", "ftp://old.example"]],
    ["https://ev\u200bil.example/\u202ex", ["https://evil.example/x"]],
    ["https://one.example/a\u0000b\u001b[31m", ["https://one.example/a"]],
    ["https://{{name}}.example/x, https://$HOST/x and {https://one.example}", ["https://{{name}}.example/x", "https://$HOST/x", "https://one.example"]],
    ["Twice https://one.example and https://one.example!", ["https://one.example"]]
  ])("sees %j", (text, expected) => { expect(web(text)).toEqual(expected); });

  it("takes no file, version, program text or name of a tool for one", () => {
    expect(web([
      "Read ./notes.md, src/index.ts:120, scripts/run.sh, package.json and file:///etc/hosts.", "Node.js/Express 1.2.3, v1.2.3.4, e.g. this, and/or that, it starts with https://",
      "os.path.join(a, b); logger.info(x); this.com(1); request.io.read()", "name: value\nkey: 12:30"
    ].join("\n"))).toEqual([]);
  });

  it("sees mail addresses, and does not take the name before a web address for one", () => {
    expect(mail("Write to front.desk+x@clinic.example, or mailto:it@clinic.example?subject=x. git@github.com:one/two")).toEqual(["front.desk+x@clinic.example", "it@clinic.example", "git@github.com"]);
    expect(addressesIn(["https://me@site.example/x and @app.route, left-pad@1.3.0"])).toEqual({ web: ["https://me@site.example/x"], mail: [] });
  });

  it("is done soon with a long text that nearly holds one", () => {
    for (const part of ["a.", "a+", "a-", "a@", "a:/", "1.", "www.", "x://", "é.", "a@b."]) {
      const started = performance.now();
      addressesIn([part.repeat(1_000_000 / part.length)]);
      expect(performance.now() - started, part).toBeLessThan(2_000);
    }
  });
});

describe("the list for a reader", () => {
  const before = (text: string) => rememberAddresses(addressesIn([text]))!;

  it("marks the ones that the accepted version did not name, and puts them first", () => {
    const now = addressesIn(["https://old.example, https://new.example/x, old@clinic.example and new@clinic.example"]);
    expect(describeAddresses(now, before("https://old.example old@clinic.example"), [])).toEqual({
      web: [{ address: "https://new.example/x", new: true }, { address: "https://old.example" }], mail: [{ address: "new@clinic.example", new: true }, { address: "old@clinic.example" }],
      more: 0, before: "known", leftOut: []
    });
  });

  it("says when it cannot tell which are new, when there is nothing to compare, and what it did not look into", () => {
    const now = addressesIn(["https://one.example"]);
    expect(describeAddresses(now, "unknown", [".env"])).toEqual({ web: [{ address: "https://one.example" }], mail: [], more: 0, before: "unknown", leftOut: [".env"] });
    expect(describeAddresses(now, "none", [])).toMatchObject({ web: [{ address: "https://one.example" }], before: "none" });
  });

  it("lists twenty, says how many more there are, never hides a new one behind old ones, and marks where it cut", () => {
    const many = Array.from({ length: 30 }, (_, at) => `https://${at}.example/x`).join(" "), long = `https://long.example/${"a".repeat(400)}`;
    const now = describeAddresses(addressesIn([`${many} ${long}`]), before(many), []);
    expect([now.web.length, now.more, now.web[0]!.new, now.web[1]!.new]).toEqual([20, 11, true, undefined]);
    expect(now.web[0]!.address).toHaveLength(200);
    expect(now.web[0]!.address.endsWith("a…")).toBe(true);
    // Another ending behind the cut is another address.
    expect(describeAddresses(addressesIn([`${long}b`]), before(long), []).web).toEqual([{ address: now.web[0]!.address, new: true }]);
  });

  it("does not claim to know a version that named more than it keeps", () => {
    expect(rememberAddresses(addressesIn([Array.from({ length: 501 }, (_, at) => `https://${at}.example/x`).join(" ")]))).toBeUndefined();
  });
});
