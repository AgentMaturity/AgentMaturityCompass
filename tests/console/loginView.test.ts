/**
 * LIVE-UX-01: the console sign-in card. A new user who had just run `amc up` met a card with no word on how an account is
 * created, placeholder-only inputs outside any form (Enter did nothing), and "Login failed: users config signature
 * invalid; login blocked" when users.yaml did not exist yet.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { loginCardHtml, loginFailureText } from "../../src/console/assets/loginView.js";
import { codesAdvice } from "../../src/console/assets/ownerCheck.js";

const local = loginCardHtml({ demoMode: false, hostMode: false });
const formOf = (html: string) => html.slice(html.indexOf("<form"), html.indexOf("</form>") + "</form>".length);
const outsideForm = (html: string) => html.replace(formOf(html), "");

describe("loginCardHtml", () => {
  test("expired desktop setup offers restart and no command, token or account form", () => {
    const expired = loginCardHtml({ setup: "desktop-restart" });
    expect(expired).toMatch(/close.*reopen.*AMC/i);
    expect(expired).not.toMatch(/<form|adminToken|amc user|amc up/i);
    const creating = loginCardHtml({ setup: "creating" });
    expect(creating).toContain("Creating your account");
    expect(creating).not.toMatch(/<form|expired|adminToken|amc user|amc up/i);
    expect(loginCardHtml({ setup: "terminal-code" })).not.toMatch(/see the terminal command/i);
  });

  test("local mode names amc user add first and amc user init with its replace warning", () => {
    expect(local).toContain("amc user add --username");
    expect(local).toContain("amc user init --username");
    expect(local).toContain("replaces any existing logins");
    expect(local.indexOf("amc user add --username")).toBeLessThan(local.indexOf("amc user init --username"));
    expect(local).not.toContain("amc host user add");
  });

  test("the form holds the three labelled fields and the submit button, with the ids the e2e pages use", () => {
    const form = formOf(local);
    expect(form).toContain('<form id="loginForm" method="post"');
    expect(form.match(/<label for="/g) ?? []).toHaveLength(3);
    for (const id of ["loginUser", "loginPass", "pairCode"]) {
      expect(form).toContain(`<label for="${id}">`);
      expect(form).toContain(`id="${id}"`);
    }
    expect(form).toContain('autocomplete="username"');
    expect(form).toContain('autocomplete="current-password"');
    expect(form).toMatch(/<button id="loginBtn" type="submit"/);
    expect(form.match(/<button/g) ?? []).toHaveLength(1);
    expect(form).not.toContain("adminTokenBtn");
    expect(form).not.toContain("pairCodeCreateBtn");
  });

  test("every button outside the form is type=button, so it never submits the login", () => {
    const buttons = outsideForm(local).match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const button of buttons) expect(button).toContain('type="button"');
    expect(outsideForm(local)).toMatch(/<button id="adminTokenBtn" type="button"/);
    expect(outsideForm(local)).toMatch(/<button id="pairCodeCreateBtn" type="button"/);
  });

  test("pairing sits in a collapsed details after the form, with the QR and the OWNER note", () => {
    const details = local.indexOf("<details>\n        <summary>Pair another device (LAN mode)</summary>");
    expect(details).toBeGreaterThan(local.indexOf("</form>"));
    const block = local.slice(details, local.indexOf("</details>", details));
    expect(block).not.toMatch(/<details[^>]*\sopen/);
    expect(block).toContain('id="pairQr"');
    expect(block).toContain("OWNER role required");
    expect(block).toContain("amc studio lan enable");
    expect(block).toContain('<pre id="authOut" class="muted" aria-live="polite">');
  });

  test("host mode names the host administrator's command and never amc user init", () => {
    const host = loginCardHtml({ demoMode: false, hostMode: true });
    expect(host).toContain("amc host user add");
    expect(host).not.toContain("amc user init");
    expect(host).not.toContain("amc user add");
  });

  // Skeptic round: a host login alone still answers 403 "membership required" on /w/<id>/ (workspaceRouter.ts).
  test("host mode names both steps: the host login, then this workspace's membership, with flags the CLI has", () => {
    const host = loginCardHtml({ demoMode: false, hostMode: true });
    const add = "amc host user add --dir &lt;hostDir&gt; --username &lt;you&gt; --password-file &lt;file&gt;";
    const grant = "amc host membership grant --dir &lt;hostDir&gt; --username &lt;you&gt; --workspace &lt;id&gt; --role &lt;role&gt;";
    expect(host).toContain(add);
    expect(host).toContain(grant);
    expect(host.indexOf(add)).toBeLessThan(host.indexOf(grant));
    const inventory = readFileSync("docs/CLI_COMMAND_INVENTORY.md", "utf8").split("\n");
    for (const command of [add, grant]) {
      const name = command.slice(0, command.indexOf(" --"));
      const row = inventory.find((line) => line.startsWith(`| \`${name}\` |`))!;
      for (const flag of command.match(/--[a-z-]+/g)!) expect(row).toContain(`\`${flag} `);
    }
  });

  // Onboarding: a first-time visitor reads what AMC is and sees a plain form; the account steps and LAN-only fields fold away.
  test("leads with what AMC is, then the form; account steps and the pairing code sit in collapsed details", () => {
    // The card carries the decided one-line description (studio-ui "run" slice), within the 16-word budget.
    const lead = local.indexOf("Build, run and check AI agents for regulated work.");
    expect(lead).toBeGreaterThan(-1);
    expect(lead).toBeLessThan(local.indexOf("<form"));
    const help = local.indexOf("<summary>No account yet? How to get one</summary>");
    expect(help).toBeGreaterThan(local.indexOf("</form>"));
    expect(local.indexOf("amc user add --username")).toBeGreaterThan(help);
    expect(local.slice(help)).toContain("<ol>");
    const form = formOf(local);
    expect(form.indexOf("<summary>Advanced: pairing code</summary>")).toBeLessThan(form.indexOf('<label for="pairCode">'));
    expect(local).not.toMatch(/<details[^>]*\sopen/);
    expect(local).not.toContain("Admin token fallback");
  });

  describe("Forgot your password?", () => {
    const title = "<summary>Forgot your password?</summary>";
    const block = (html: string) => { const from = html.indexOf(title); return html.slice(from, html.indexOf("</details>", from)); };

    test("under the form, closed, three plain ways: an owner, a spare code on this computer, neither", () => {
      expect(local.indexOf(title)).toBeGreaterThan(local.indexOf("</form>"));
      const ways = block(local), at = ["Ask an owner of this workspace.", "You are an owner and have a spare code.", "Neither."].map((way) => ways.indexOf(way));
      expect(at.every((place, index) => place > (at[index - 1] ?? 0))).toBe(true);
      expect(ways).toContain("one of the eight recovery codes you saved when you linked your phone");
      expect(ways).toContain("vault passphrase");
      // A new owner without a phone cannot sign in, so both commands stand there.
      expect(ways.indexOf("amc user protect &lt;new name&gt;")).toBeGreaterThan(ways.indexOf("amc user add --username &lt;new name&gt; --role OWNER"));
      expect(ways).toContain("no way back into this workspace");
      expect(ways).toContain("Keychain Access");
      expect(ways).not.toMatch(/guarantee|please|!/i);
    });

    test("every command on it is one that the CLI has", () => {
      const inventory = readFileSync("docs/CLI_COMMAND_INVENTORY.md", "utf8").split("\n");
      const commands = [...block(local).matchAll(/<code>(amc [^<]+)<\/code>/g)].map((match) => match[1]!);
      expect(commands.length).toBeGreaterThanOrEqual(3);
      for (const command of commands) {
        const name = command.split(/ (?:--|&lt;)/)[0]!, row = inventory.find((line) => line.startsWith(`| \`${name}`));
        expect(row, name).toBeDefined();
      }
    });

    test("a shared host sends the person to its administrator and names no command of this way; demo and first setup have none", () => {
      const host = block(loginCardHtml({ hostMode: true }));
      expect(host).toContain("Ask the host administrator for a new login");
      expect(host).not.toContain("amc user");
      for (const options of [{ demoMode: true }, { setup: "terminal-code" }, { setup: "command" }, { setup: "creating" }, { setup: "desktop-restart" }])
        expect(loginCardHtml(options)).not.toContain(title);
    });

    test("the codes screen says what a code opens, and only where that way exists", () => {
      expect(codesAdvice(false)).toContain("It links a new phone, or it sets a new password in a terminal on the computer that keeps this workspace. "
        + "Somebody with this list and that computer can take over your account.");
      expect(codesAdvice(true)).toBe("Each code works once. Keep the list separate from your password.");
    });
  });

  test("demo mode keeps the demo banner and names neither command", () => {
    const demo = loginCardHtml({ demoMode: true, hostMode: false });
    expect(demo).toContain("Local demo mode creates a no-login session");
    expect(demo).not.toContain("amc user init");
    expect(demo).not.toContain("amc user add");
    expect(demo).not.toContain("amc host user add");
  });

  test.each([[false, false], [false, true], [true, false]])("no inline handler or javascript: URL (demo %s, host %s)", (demoMode, hostMode) => {
    const html = loginCardHtml({ demoMode, hostMode });
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toContain("javascript:");
  });
});

describe("loginFailureText", () => {
  test("Studio's missing users.yaml reply becomes the first-account step", () => {
    const text = loginFailureText("users config missing; login blocked");
    expect(text).toContain("No console account exists yet in this workspace");
    expect(text).toContain("amc user init --username <you>");
    expect(text).not.toContain("Sign-in failed");
  });

  test("a wrong user name or password says so in plain words, with how to get a new password", () => {
    const text = loginFailureText("invalid credentials");
    expect(text).toContain("the user name or password is wrong");
    expect(text).toContain("or this account cannot sign in (ask the workspace owner)");
    expect(text).toContain('If you forgot the password, open "Forgot your password?" on this page.');
    expect(text).not.toContain("invalid credentials");
    // The demo and the first setup have no such place on the page.
    expect(loginFailureText("invalid credentials", false)).not.toContain("Forgot");
  });

  test.each(["users config signature invalid; login blocked", "pairing required before login"])("other errors stay verbatim: %s", (message) => {
    expect(loginFailureText(message)).toBe(`Sign-in failed: ${message}`);
  });
});

describe("app.js wires the form", () => {
  const app = readFileSync("src/console/assets/app.js", "utf8");
  const auth = app.slice(app.indexOf("function renderAuthScreen()"), app.indexOf("\n}\n", app.indexOf("function renderAuthScreen()")));

  test("the card comes from loginView.js and the submit handler prevents the native post first", () => {
    expect(app).toContain('from "./loginView.js"');
    expect(auth).toContain("loginCardHtml(");
    expect(auth).toMatch(/getElementById\("loginForm"\)\?\.addEventListener\("submit", async \(event\) => \{\s*event\.preventDefault\(\);/);
    expect(auth).toContain('loginFailureText(errText(error), !!document.getElementById("loginForgot"))');
    expect(auth).not.toMatch(/getElementById\("loginBtn"\)\?\.addEventListener/);
  });

  test("login.html announces the status line without JavaScript", () => {
    expect(readFileSync("src/console/pages/login.html", "utf8")).toContain('<p id="status" class="muted" role="status">');
  });
});
