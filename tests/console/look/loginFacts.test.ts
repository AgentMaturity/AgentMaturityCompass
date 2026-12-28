import { expect, test } from "vitest";
import { lockedProblem } from "../../../src/console/assets/login/locked.js";
import { loginState, problem, remaining, accountName, setupCommand } from "../../../src/console/assets/login/facts.js";

const limited = { username: "<b>", thisComputer: true, account: false };
test("a fresh owner link wins over a limited sign-in, never over closed or busy setup", () => {
  for (const setup of ["command", "terminal-code"]) {
    expect(loginState({ setup, owner: true, me: limited })).toBe("first");
  }
  expect(loginState({ setup: "command", me: limited })).toBe("computer");
  expect(loginState({ setup: "command" })).toBe("command");
  expect(loginState({ setup: "closed", owner: true })).toBe("linkDone");
  expect(loginState({ setup: "creating", owner: true })).toBe("creating");
  expect(loginState({ setup: "terminal-code" })).toBe("first");
  expect(loginState({ setup: "desktop-restart" })).toBe("desktop-restart");
  expect(loginState({ setup: "closed", me: { ...limited, account: true } })).toBe("password");
  expect(loginState({ me: { username: "Alex" } })).toBe("signed");
  expect(loginState({})).toBe("password");
  for (const step of ["code", "enroll", "link"]) expect(loginState({ prompt: { step }, me: limited })).toBe(step);
  expect(loginState({ prompt: { step: "unrecognized" } })).toBe("unavailable");
});
test("unknown names and phone commands never put untrusted text in a command", () => {
  expect(accountName(limited)).toBe("You, on this computer (no account yet)");
  expect(accountName({ ...limited, account: true })).toBe("<b>");
  expect(accountName(null)).toBe("You");
  expect(setupCommand("<b>", false)).toBe("amc user protect <username>");
  expect(setupCommand("Alex", true)).toBe("amc host user protect --dir <host-folder> --username Alex");
});
test("password length and failures give the next step without echoing credentials", () => {
  expect([0, 1, 11, 12].map(remaining)).toEqual(["At least 12 characters.", "11 more characters.", "1 more character.", "Long enough."]);
  expect(problem("password", { message: "invalid credentials" })).toContain("Forgot your password?");
  expect(problem("password", { message: "users config missing" })).toContain("amc account");
  expect(problem("password", { status: 403, message: "pairing required before login" })).toContain("pairing code");
  expect(problem("password", { status: 500, message: "<b>" })).not.toContain("<b>");
  expect(problem("first", { status: 400 })).toContain("12");
  for (const step of ["password", "link", "code", "recovery", "enroll"]) {
    expect(problem(step, { status: 429 })).toContain("Too many");
  }
  expect(problem("link", { status: 401 })).toContain("code did not work");
  expect(problem("recovery", { status: 401 })).toContain("code did not work");
  expect(problem("code", { status: 401 })).toContain("next code");
});

test("sign-in and unlock explain how to restart AMC when it holds no passphrase", () => {
  const error = { status: 423, code: "VAULT_LOCKED" };
  expect(problem("password", error)).toMatch(/AMC holds no passphrase.*amc up/);
  expect(lockedProblem(error)).toBe(problem("password", error));
});
