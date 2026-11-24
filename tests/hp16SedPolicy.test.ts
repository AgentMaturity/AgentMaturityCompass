import { describe, expect, it } from "vitest";
import { ordinarySedArgs } from "../src/enforce/shellSedPolicy.js";

// Only classify literal argument vectors. None of these expressions runs through sed or a shell.
const ordinary = [
  ["-n", "1,40p", "notes"], ["-En", "/TODO/p", "notes"], ["  3 q  "], ["$="], ["3d; 4,8p"],
  ["s/old/new/g"], ["s|src/|lib/|2pI"], ["s;;header;"], ["s#;#,#gi"], ["s/foo//"],
  ["s/[[:space:]][ab]/_/g"], [String.raw`s/one\/two/a\&b/`], [String.raw`s#(a)#\1#`],
  ["-s", "-u", "-r", "-z", "--posix", "-e", "2d", "-e", "/end/q", "one", "two"],
  ["-e", "p", "-n", "-e", "3p", "-"], ["\t$\tp\t"], ["1p;"], ["s/é/e/g"], ["s/a/[/"], ["s/a/b/2"], ["sXoldXnewXg"],
];
const review = [
  [], ["-n"], ["-e"], [""], [" "], ["-e", ""], ["e"], ["w"], ["W"], ["r"], ["R"],
  ["a"], ["i"], ["c"], ["{}"], ["p; w"], ["s/a//e"], ["s/a/b/w"], ["s/a/b/x"],
  ["1,"], ["1,/x/p"], ["1pp"], ["s"], ["s/a"], ["s/a/b"], ["s/a/b/ p"], ["s/a/b/g; z"],
  ["p\nd"], ["p\rd"], ["s/a/\u0000/"], ["p\\\nd"], ["1p;;d"], [";1p"],
  ["-f", "missing"], ["--file=missing"], ["-i", "p", "missing"], ["--in-place", "p"],
  ["--expression=p"], ["-e", "p", "-e", "?"], ["p", "-e", "d"], ["p", "-i"],
  ["-e", "p", "file", "-f", "missing"], ["-nep"], ["--", "p"], ["-"],
  ["/open"], ["/[open/p"], ["/[^]/p"], ["/[a/b]/p"], [String.raw`/[a\]]/p`],
  [String.raw`s/\x41/b/`], [String.raw`s/a/b\n/`], ["s a b g"], ["s[a[b[g"], ["p", "-n"], ["s/a/b\\"], ["x/a/b/"],
];

describe("the sed argument policy", () => {
  it.each(ordinary.map(argv => ({ argv })))("accepts $argv", ({ argv }) => {
    expect(ordinarySedArgs(argv)).toBe(true);
  });

  it.each(review.map(argv => ({ argv })))("requires review for $argv", ({ argv }) => {
    expect(ordinarySedArgs(argv)).toBe(false);
  });
});
