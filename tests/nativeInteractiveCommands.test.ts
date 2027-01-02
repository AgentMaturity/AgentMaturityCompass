import { describe, expect, it } from "vitest";
import { CHAT_COMMANDS } from "../src/setup/chat-commands/index.js";
import { NATIVE_INTERACTIVE_NAMES, nativeInteractiveCompleter } from "../src/setup/nativeInteractiveCommands.js";

describe("native interactive command discovery", () => {
  it("shares canonical built-ins and descriptions for help and reservation", () => {
    const names = CHAT_COMMANDS.map(command => command.name);
    expect(names).toEqual(["help", "keys", "vim", "status", "model", "effort", "style", "mode", "plan", "research", "goal", "every", "steer", "queue", "edit", "btw", "clear", "show", "copy", "browser", "export", "receipt", "recap", "inspect", "verify", "context", "told", "compact", "fork", "resume", "rename", "mcp", "remember", "instructions", "trust", "extensions", "load", "unload", "skills", "hooks", "cost", "diff", "rewind", "checks", "commit", "pr", "worktree", "rules", "add-dir", "allowed", "again", "withdraw", "bookmark", "bookmarks", "doctor", "bug", "changelog", "amc", "score", "shield", "enforce", "vault", "watch", "comply", "fleet", "passport", "a4", "exit"]);
    expect(NATIVE_INTERACTIVE_NAMES).toEqual(expect.arrayContaining([...names, "loop", "new", "quit", "usage", "branch", "sessions", "undo", "permissions"]));
    expect(new Set(NATIVE_INTERACTIVE_NAMES).size).toBe(NATIVE_INTERACTIVE_NAMES.length);
    expect(CHAT_COMMANDS.every(command => command.description.length > 0)).toBe(true);
  });

  it("completes /fo to /fork and preserves the readline replacement text", () => {
    expect(nativeInteractiveCompleter("/fo", [])).toEqual([["/fork"], "/fo"]);
  });

  it("completes another name only when no command begins that way", () => {
    expect(nativeInteractiveCompleter("/ne")).toEqual([["/new"], "/ne"]);
    expect(nativeInteractiveCompleter("/us")).toEqual([["/usage"], "/us"]);
    expect(nativeInteractiveCompleter("/")[0]).not.toContain("/new");
  });

  it("offers available extension and skill names alongside built-ins without duplicates", () => {
    const [commands, text] = nativeInteractiveCompleter("/", ["review", "/review", "home_skill", "help"]);
    expect(commands).toEqual([...CHAT_COMMANDS.map(command => `/${command.name}`), "/review", "/home_skill"]);
    expect(text).toBe("/");
    expect(nativeInteractiveCompleter("/rev", ["review"])).toEqual([["/review"], "/rev"]);
  });

  it("uses the existing REPL subsequence matcher after prefix matches are exhausted", () => {
    expect(nativeInteractiveCompleter("/vfy", [])).toEqual([["/verify"], "/vfy"]);
    expect(nativeInteractiveCompleter("/v", ["validation"])).toEqual([["/vim", "/verify", "/vault", "/validation"], "/v"]);
    expect(nativeInteractiveCompleter("/zzzz", [])).toEqual([[], "/zzzz"]);
  });

  it.each(["", "ordinary task", " /fo", "/fork ", "/review argument"])("does not replace task text or command arguments: %j", line => {
    expect(nativeInteractiveCompleter(line, ["review"])).toEqual([[], line]);
  });

  it("never offers control characters or argument text as a command name", () => {
    const [commands] = nativeInteractiveCompleter("/", ["valid-command", "bad\u001b[2J", "two words", "nested/name", "UpperCase"]);
    expect(commands).toContain("/valid-command");
    expect(commands).not.toContain("/bad\u001b[2J");
    expect(commands).not.toContain("/two words");
    expect(commands).not.toContain("/nested/name");
    expect(commands).not.toContain("/UpperCase");
  });
});
