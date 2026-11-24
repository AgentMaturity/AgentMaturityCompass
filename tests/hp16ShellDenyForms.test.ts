import { describe, expect, it, vi } from "vitest";
import { checkExec } from "../src/enforce/execGuard.js";
import { denyPatternHits, readShellCommand } from "../src/enforce/shellCommandJudge.js";

// These examples are policy inputs only. Never run a command or write a guard event.
vi.mock("../src/enforce/evidenceEmitter.js", () => ({ emitGuardEvent: vi.fn() }));

const nativeRm = /(^|\s)rm\s+-rf(\s|$)/i;
const hits = (pattern: RegExp, command: string) => denyPatternHits(pattern, command, readShellCommand(command));

describe("HP-16 destructive command options", () => {
  it.each([
    ["/fixture/bin/rm -fr /fixture/tree", "rm -rf /"],
    ["rm -rfv /fixture/tree", "rm -rf /"],
    ["rm -r -f /fixture/tree", "rm -rf /"],
    ["rm --recursive --force /fixture/tree", "rm -rf /"],
    ["rm -Rvf relative /fixture/tree", "rm -rf /"],
    ["rm -f relative -r -- /fixture/tree", "rm -rf /"],
    // A non-data variable now puts the call under review first; a data variable keeps the deny-form reason.
    ["LANG=C rm -Rf '~'", "rm -rf ~"],
    ["rm -vrf '*'", "rm -rf *"],
    ["chmod -vR 777 fixture", "chmod -R 777"],
    ["/fixture/bin/chmod --recursive --verbose 777 fixture", "chmod -R 777"],
    ["chmod -v 777 relative /fixture/tree", "chmod 777 /"],
    ["dd bs=1 if=fixture", "dd if="],
    ["mv -v '/*' /dev/null", "mv /* /dev/null"],
    ["/fixture/bin/mv --verbose -- '/*' fixture /dev/null", "mv /* /dev/null"],
    ["echo 'rm -rf /fixture/tree'", "rm -rf /"],
  ])("retains the blocked policy reason for %j", (command, pattern) => {
    expect(checkExec(command)).toMatchObject({ allowed: false, blockedPattern: pattern });
  });

  it("still refuses a deny form behind a variable that needs review", () => {
    expect(checkExec("A=fixture rm -Rf '~'").allowed).toBe(false);
  });

  it.each([
    "rm -R fixture", "rm -f /fixture/tree", "rm -fr fixture", "rm -- -fr /fixture/tree",
    "rm --recursively --force /fixture/tree", "chmod -v 755 /fixture/tree", "chmod -R 700 fixture",
    "chmod -v 777 fixture", "chmod -w 777 /fixture/tree", "chmod --reference=fixture 777 /fixture/tree",
    "dd bs=1 of=fixture", "FIXTURE=1", "mv -v fixture /dev/null", "mv -v '/*' fixture",
    "mv -t fixture '/*' /dev/null",
    "echo 'rm -fr /fixture/tree'",
  ])("preserves the scope of the legacy deny list for %j", command => {
    expect(checkExec(command).allowed).toBe(true);
  });

  it.each([
    "rm -fr fixture", "A=fixture /fixture/bin/rm -Rf -- fixture", "env rm --recursive -f fixture",
    "rm -v --force -r", "rm fixture -rfv", "sh -c 'rm --recursive --force fixture'",
  ])("matches the existing native rm rule for %j", command => {
    expect(hits(nativeRm, command)).toBe(true);
  });

  it.each(["echo 'rm -fr fixture'", "rm -- -fr fixture", "rm -r '--force fixture'", "rm --forceful -R fixture"])(
    "rejects an unrelated native deny match for %j", command => {
      expect(hits(nativeRm, command)).toBe(false);
    },
  );

  it("preserves the order of multiple operands for a rule naming the whole command", () => {
    expect(hits(/^rm -rf first second$/, "rm -fR first second")).toBe(true);
  });
});
