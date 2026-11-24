import { describe, expect, it } from "vitest";
import { ordinaryProgramArgs, shellProgramPolicy } from "../src/enforce/shellProgramPolicy.js";

type Case = readonly [string, readonly string[], boolean];

const makeCases: Case[] = [
  ["implicit workspace Makefile", [], true],
  ["named targets", ["build", "docs/html", "lib-test.o", "checks_2"], true],
  ["parallel jobs", ["-j", "test"], true],
  ["explicit job count", ["-j8", "build"], true],
  ["individual short switches", ["-k", "-s", "-n", "-B", "test"], true],
  ["directory and Makefile", ["-C", "project files", "-f", "./mk/build.mk", "test"], true],
  ["target before options", ["lint", "-C", "src", "-s"], true],
  ["target outside the alphabet", ["build:test"], false],
  ["empty target", [""], false],
  ["variable override", ["FIXTURE=value"], false],
  ["unknown short switch", ["-x"], false],
  ["punctuation in consumed filename", ["-f", "file:fixture"], false],
  ["unknown long switch", ["--fixture"], false],
  ["non-numeric job count", ["-jtwo"], false],
  ["missing directory", ["-C"], false],
  ["absolute directory", ["-C", "/fixture"], false],
  ["parent directory component", ["-C", "src/../other"], false],
  ["option-shaped filename", ["-f", "-"], false],
  ["special file operand", ["-f", "/dev/stdin"], false],
  ["parent file operand", ["-f", "../Makefile"], false],
  ["assignment inside consumed operand", ["-f", "fixture=value"], false],
  ["missing Makefile", ["-f"], false],
  ["empty Makefile", ["-f", ""], false],
  ["unrecognized leading switch", ["--eval"], false],
  ["trailing include switch", ["test", "-I"], false],
];

const awkCases: Case[] = [
  ["inline program", ["{print $2}"], true],
  ["separator and input files", ["-F", ",", "{print $1}", "a.csv", "b.csv"], true],
  ["explicit empty separator", ["-F", "", "{print $1}"], true],
  ["literal escaped separator", ["-F", "\\t", "{print $1}"], true],
  ["ordinary preassigned variable", ["-v", "label=hello world", "{print label}"], true],
  ["ordinary output separator", ["-v", "OFS=,", "-F", ":", "{print $1, $2}"], true],
  ["literal variable with extra equals", ["-v", "label=a=b", "{print label}"], true],
  ["attached separator", ["-F:", "{print $1}", "a.csv"], true],
  ["attached separator before a variable", ["-F,", "-v", "OFS=;", "{print $2}"], true],
  ["attached option-shaped separator", ["-F-f", "{print}"], false],
  ["attached separator without program", ["-F:"], false],
  ["missing program", [], false],
  ["empty program", [""], false],
  ["whitespace-only program", ["  "], false],
  ["missing separator", ["-F"], false],
  ["separator without program", ["-F", ":"], false],
  ["option-shaped separator", ["-F", "--fixture", "{print}"], false],
  ["missing variable", ["-v"], false],
  ["invalid variable name", ["-v", "1x=value", "{print}"], false],
  ["assignment without equals", ["-v", "var", "{print}"], false],
  ["escaped variable value", ["-v", "label=\\t", "{print}"], false],
  ["runtime-control assignment", ["-v", "ARGC=2", "{print}"], false],
  ["unknown leading option", ["--fixture", "{print}"], false],
  ["unknown trailing option", ["{print}", "--fixture"], false],
  ["trailing variable assignment", ["{print}", "label=value"], false],
  ["unrecognized file option", ["-f"], false],
  ["unrecognized expression option", ["-e"], false],
  ["empty data filename", ["{print}", ""], false],
  ["non-ASCII program", ["# café"], false],
  ["control character in program", ["# fixture\tlabel"], false],
  ["backslash in program", ["# fixture\\tlabel"], false],
  ...["system", "|", "getline", ">", "@", "close(", "close (", "fflush", "ENVIRON", "PROCINFO", "`"].map(
    (fragment): Case => [`forbidden fragment ${JSON.stringify(fragment)}`, [`# ${fragment}`], false],
  ),
];

describe.each([["make", makeCases], ["awk", awkCases]] as const)("%s ordinary arguments", (program, cases) => {
  it.each(cases)("%s", (_label, argv, expected) => {
    const policy = shellProgramPolicy(program, argv[0]);
    expect(policy).toBeDefined();
    expect(ordinaryProgramArgs(policy!, [program, ...argv])).toBe(expected);
  });
});
