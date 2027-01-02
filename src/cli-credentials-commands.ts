/**
 * Operator surface for the credentials seam (P3.0): list, describe, set, unset.
 *
 * Two rules shape every line of this file.
 *
 * **No value is ever printed.** Not in the table, not under `--json`, not in an
 * error. The only read the seam offers that returns a secret is `resolve`, and
 * this module never calls it — everything rendered here comes from `describe`,
 * whose return type has no field a value could occupy. A CLI is the single most
 * likely place for a key to escape: its output lands in terminal scrollback, in
 * CI logs, and in the bug report an operator pastes it into.
 *
 * **No value is ever accepted on the command line.** `set` takes a reference,
 * never `set REF <value>`. An argv secret is visible in shell history, in `ps`
 * output to every user on the box, and in the process table a container
 * platform ships to its logging backend. The value arrives on stdin or through
 * a no-echo prompt, and nowhere else.
 *
 * This module also serves the native first-use guide. It lives separately
 * because src/cli.ts is at its line-ratchet floor.
 */
import type { Command } from "commander";
import chalk from "chalk";
import { credentialRef, type CredentialRef } from "./credentials/credentialRef.js";
import type { CredentialDescription } from "./credentials/credentialSources.js";
import { CredentialsError } from "./credentials/credentialsErrors.js";
import type { CredentialsPathsInput } from "./credentials/credentialsPaths.js";
import { keyProgram, PASSWORD_PROGRAMS, programName } from "./credentials/keyProgram.js";
import { CredentialVaultLockedError } from "./credentials/credentialsVault.js";
import { interactiveOperator, unlockSavedForReading } from "./vault/operatorContext.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { wrapLine } from "./utils/terminalMarkdown.js";
import { vaultExists, vaultStatus } from "./vault/vault.js";
import { isVaultLockedError } from "./vault/vaultLockedError.js";
import { LocalCredentialsService } from "./credentials/localCredentialsService.js";
import { projectEnvAdmitted, skippedProjectEnvWords } from "./security/workspaceTrust.js";

/**
 * The side-effecting edges, injectable so the command wiring itself is testable.
 *
 * Without this a test of "the CLI never prints a secret" would have to spawn the
 * built binary, which is slow enough that it does not get written — and an
 * unwritten secrecy test is how a value reaches a terminal.
 */
export interface CredentialsCliIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** Marks the run as failed. */
  readonly fail: () => void;
  /** Obtains a secret without echoing it or placing it in argv. */
  readonly readSecret: (ref: CredentialRef) => Promise<string>;
}

interface StoreOptions {
  home?: string;
  file?: string;
  projectDir?: string;
  /** For a list of AIs: those on this computer answer without the saved keys, so a locked store does not stop it. */
  allowLocked?: boolean;
  /** The keys that this command can ask for, as LocalCredentialsService takes them: null for an AI that needs none. */
  needs?: readonly (CredentialRef | null)[];
}

interface DescribeRow {
  readonly ref: string;
  readonly configured: boolean;
  readonly source: string | null;
  readonly writable: boolean;
  /** The password program that AMC asks for it. */
  readonly asks?: string;
  /** AMC keeps a value under this name and does not read it. */
  readonly keptUnused?: boolean;
}

/**
 * Reads a secret from stdin when it is piped, and prompts otherwise.
 *
 * The piped branch is what makes `... | amc credentials set REF` work in a
 * deploy script; the prompt branch is what stops an operator at a terminal from
 * reaching for `set REF $KEY` and putting the key in their shell history.
 */
export async function readSecretFromStdinOrPrompt(ref: CredentialRef, message = `Value for ${ref}:`): Promise<string> {
  if (process.stdin.isTTY) {
    const inquirer = (await import("inquirer")).default;
    const answers = await inquirer.prompt<{ value: string }>([
      { type: "password", name: "value", mask: "*", message }
    ]);
    return answers.value;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const defaultIo: CredentialsCliIo = {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  // `process.exitCode` rather than `process.exit`: the store holds a write queue
  // and a lock, and exiting mid-drain would leave a lock file behind for the
  // next process to time out on.
  fail: () => {
    process.exitCode = 1;
  },
  readSecret: readSecretFromStdinOrPrompt
};

/** Opens the layered store for one command. Never watches: this process is about to end. */
export function openStore(options: StoreOptions): LocalCredentialsService {
  const input: CredentialsPathsInput & Pick<StoreOptions, "needs"> & { watch: boolean; projectEnvAdmitted: typeof projectEnvAdmitted; allowLocked: boolean } = {
    watch: false,
    allowLocked: options.allowLocked === true,
    projectEnvAdmitted, // HL-24: the folder's .env is read only in a folder this machine trusts
    projectDir: options.projectDir ?? process.cwd(),
    ...(options.home ? { homeDir: options.home } : {}),
    ...(options.file ? { path: options.file } : {}),
    ...(options.needs ? { needs: options.needs } : {})
  };
  return new LocalCredentialsService(input);
}

function row(store: LocalCredentialsService, ref: CredentialRef): DescribeRow {
  const description: CredentialDescription = store.describe(ref), program = store.program(ref);
  return {
    ref: String(ref),
    configured: description.configured,
    source: description.source,
    writable: description.writable,
    ...(program === null ? {} : { asks: programName(program) }),
    ...(store.keepsUnused(ref) ? { keptUnused: true } : {})
  };
}

/**
 * One row, rendered.
 *
 * Every field here is derived from a source name, a program's name and three
 * booleans. There is no branch that could reach a value, because no value was ever
 * fetched.
 */
function renderRow(entry: DescribeRow): string {
  const name = entry.ref.padEnd(28);
  if (!entry.configured) {
    return `  ${name} ${entry.keptUnused ? chalk.yellow(`kept, not used: AMC does not read this name. Remove it with amc credentials unset ${entry.ref}`) : chalk.gray("not configured")}`;
  }
  const source = (entry.source ?? "?").padEnd(13);
  const writable = entry.writable
    ? chalk.green("writable")
    : chalk.yellow("read-only (env shadows every writable layer)");
  return `  ${name} ${chalk.cyan(source)} ${writable}${entry.asks === undefined ? "" : `, AMC asks ${escapeTerminalControls(entry.asks)}`}`;
}

/**
 * Reports a failure without ever quoting what caused it.
 *
 * The seam's own errors are written to be safe to print — they name references,
 * positions and fix commands, never file content — so they pass through
 * verbatim. Anything else is reduced to its message, which is the same
 * treatment the rest of the CLI gives an unexpected throw.
 */
function reportError(io: CredentialsCliIo, error: unknown): void {
  if (error instanceof CredentialsError) {
    io.error(chalk.red(`${error.code}: ${error.message}`));
  } else {
    for (const line of wrapLine(toErrorMessage(error), process.stderr.columns ?? null)) io.error(chalk.red(line));
  }
  io.fail();
}

/** Parses a reference argument, turning a bad one into an operator-readable failure. */
function parseRef(io: CredentialsCliIo, raw: string): CredentialRef | null {
  try {
    return credentialRef(raw);
  } catch (error) {
    reportError(io, error);
    return null;
  }
}

/**
 * The key that a person names: by its own name, or by its AI company, because no chat would find a key that is called
 * "claude". Every other name stays as it is typed; a tool program may want it.
 * @param saved for a command that looks at an entry or takes it out: one with exactly this name is meant first
 */
async function keyNamed(io: CredentialsCliIo, raw: string, opts: StoreOptions & { readonly json?: boolean }, saved?: LocalCredentialsService): Promise<CredentialRef | null> {
  const company = saved?.names().some(name => name === raw) ? null : (await import("./cli/credentialsAgent.js")).keyOfCompany(opts.projectDir ?? process.cwd(), raw);
  if (company === null) return parseRef(io, raw);
  if (opts.json !== true) io.log(company.says);
  return credentialRef(company.name);
}

const ASK_EXAMPLES = ["amc credentials ask anthropic --from 1password op://Private/Anthropic/credential", "amc credentials ask OPENAI_API_KEY --from bitwarden OpenAI"] as const;
const KEY_WORDS = "the name of the key, for example OPENAI_API_KEY, or of its AI company, for example openai";

function withStoreOptions(command: Command): Command {
  return command
    .option("--home <path>", "AMC home directory holding .credentials.yaml (default: $AMC_HOME or ~/.config/amc)")
    .option("--file <path>", "credentials file path; overrides --home")
    .option("--project-dir <path>", "workspace supplying the project .env layer (default: cwd)");
}

/**
 * The store for a person at a terminal. A passphrase that AMC made for this folder is used as `amc chat` uses it, because
 * nobody was ever shown it; one that a person chose is asked for. Construction asserts the store's permissions, so a
 * world-readable file fails here with the chmod that fixes it rather than being listed as fine.
 */
export async function openStoreForPerson(options: StoreOptions, writes = false): Promise<LocalCredentialsService> {
  const cwd = process.cwd();
  const canAsk = () => !process.env.AMC_CREDENTIALS_PASSPHRASE_FILE?.trim() &&
    !process.env.AMC_VAULT_PASSPHRASE && !process.env.AMC_VAULT_PASSPHRASE_FILE?.trim() &&
    interactiveOperator({ workspace: cwd }).ok && vaultExists(cwd) && !vaultStatus(cwd).unlocked;
  const unlock = async () => (await import("./vault/vaultCli.js")).unlockVaultInteractive(cwd);
  if (canAsk()) await unlockSavedForReading(cwd);
  if (writes && canAsk()) await unlock();
  try {
    return openStore(options);
  } catch (error) {
    if (!(error instanceof CredentialVaultLockedError) || !canAsk()) throw error;
    await unlock();
    return openStore(options);
  }
}

async function runWithStore(
  io: CredentialsCliIo,
  options: StoreOptions,
  body: (store: LocalCredentialsService) => Promise<void> | void,
  writes = false
): Promise<void> {
  let store: LocalCredentialsService;
  try {
    store = await openStoreForPerson(options, writes);
  } catch (error) {
    reportError(io, error);
    return;
  }
  try {
    await body(store);
  } catch (error) {
    if (isVaultLockedError(error)) throw error; // a person at a terminal is asked for the key store (src/vault/operatorContext.ts)
    reportError(io, error);
  } finally {
    await store.close();
  }
}

/** For a command that looks at one saved key or takes it out: `body` gets the key that the person names. */
async function runWithSavedKey(io: CredentialsCliIo, raw: string, opts: StoreOptions & { readonly json?: boolean },
  body: (store: LocalCredentialsService, ref: CredentialRef) => Promise<void> | void, writes = false): Promise<void> {
  await runWithStore(io, opts, async (store) => {
    const ref = await keyNamed(io, raw, opts, store);
    if (ref !== null) await body(store, ref);
  }, writes);
}

export function registerCredentialsCommands(program: Command, io: CredentialsCliIo = defaultIo): void {
  const credentials = program
    .command("credentials")
    .description(
      "Provider credential references — list, describe, set, unset. Never prints a value"
    );

  credentials.command("bind-search <reference>")
    .description("Bind a private search bearer to one agent and search origin in this workspace vault")
    .requiredOption("--agent <id>", "Agent allowed to use this token")
    .requiredOption("--origin <origin>", "Exact HTTPS origin of the operator's SearXNG service")
    .option("--revoke", "Withdraw the grant without reading a token")
    .option("--json", "Output as JSON")
    .action(async (raw: string, opts: { agent: string; origin: string; revoke?: boolean; json?: boolean }) => {
      const ref = parseRef(io, raw);
      if (!ref) return;
      try {
        const workspace = process.cwd();
        const { unlockVaultInteractive } = await import("./vault/vaultCli.js");
        const { bindSearchCredential } = await import("./vault/secretsBroker.js");
        await unlockVaultInteractive(workspace);
        const result = await bindSearchCredential(workspace, { ref, agentId: opts.agent, origin: opts.origin },
          opts.revoke ? null : (await io.readSecret(ref)).replace(/\r?\n$/, ""));
        io.log(opts.json ? JSON.stringify({ ...result, agentId: opts.agent, tool: "web_search" })
          : opts.revoke ? "The private search grant is absent." : "Saved. Set searchCredential in the signed web_search policy.");
      } catch (error) { reportError(io, error); }
    });

  credentials.command("agent [agent] [company] [reference]")
    .description("Show or choose a key that only one agent uses, so that its bill can be told apart")
    .option("--remove", "let this agent use the usual key of the company again")
    .option("--yes", "change it without asking again")
    .action(async (agent: string | undefined, company: string | undefined, reference: string | undefined, opts: { remove?: boolean; yes?: boolean }) => {
      if (reference !== undefined && opts.yes && (await import("./cli/throughProxy.js")).ranThroughProxy(process.cwd())) return; // the key is tested at its company
      await runWithStore(io, {}, async store => {
        const { agentKeyAction } = await import("./cli/credentialsAgent.js");
        for (const line of await agentKeyAction(process.cwd(), store, agent, company, reference, opts)) io.log(escapeTerminalControls(line));
      });
    });

  withStoreOptions(
    credentials
      .command("list")
      .description("List every reference the file-backed layers configure, plus any named explicitly")
      .argument("[refs...]", "extra references to include (env-supplied ones are not enumerated)")
      .option("--json", "Output as JSON")
  ).action(async (refs: string[], opts: StoreOptions & { json?: boolean }) => {
    await runWithStore(io, opts, (store) => {
      const extra: CredentialRef[] = [];
      for (const raw of refs) {
        const ref = parseRef(io, raw);
        if (ref === null) return;
        extra.push(ref);
      }
      const seen = new Map<string, CredentialRef>();
      for (const ref of [...store.names(), ...extra]) seen.set(String(ref), ref);
      const rows = [...seen.values()]
        .sort((left, right) => String(left).localeCompare(String(right)))
        .map((ref) => row(store, ref));

      if (opts.json) {
        // Paths and verdicts only. A `describe` cannot carry a value, so this
        // envelope cannot either.
        io.log(
          JSON.stringify(
            {
              file: store.paths.file,
              projectEnvFile: store.paths.projectEnvFile,
              userEnvFile: store.paths.userEnvFile,
              precedence: ["env", "file", "project-env", "user-env"],
              credentials: rows
            },
            null,
            2
          )
        );
        return;
      }

      io.log(chalk.bold("Credential references"));
      io.log(chalk.gray(`  store: ${store.paths.file}`));
      io.log(chalk.gray("  precedence: env > file > project-env > user-env"));
      io.log("");
      if (rows.length === 0) {
        io.log(chalk.gray("  No references configured by the file-backed layers."));
        io.log(chalk.gray("  Environment-supplied references are not enumerated; name one to see it:"));
        io.log(chalk.gray("    amc credentials describe OPENAI_API_KEY"));
        return;
      }
      for (const entry of rows) io.log(renderRow(entry));
    });
  });

  withStoreOptions(
    credentials
      .command("describe")
      .description("Report whether a reference is configured, by which layer, and whether AMC may write it")
      .argument("<ref>", KEY_WORDS)
      .option("--json", "Output as JSON")
  ).action(async (raw: string, opts: StoreOptions & { json?: boolean }) => {
    await runWithSavedKey(io, raw, opts, (store, ref) => {
      const entry = row(store, ref);
      // HL-24: a .env this folder holds but AMC skipped explains a missing or user-env answer.
      const note = entry.source === null || entry.source === "user-env" ? skippedProjectEnvWords(store) : null;
      if (opts.json) {
        io.log(JSON.stringify(note === null ? entry : { ...entry, note }, null, 2));
      } else {
        io.log(renderRow(entry));
        if (note !== null) io.log(chalk.yellow(`  ${note}`));
      }
      // Non-zero when nothing configures it, so a deploy script can gate on
      // `amc credentials describe X` without parsing the output.
      if (!entry.configured) io.fail();
    });
  });

  withStoreOptions(
    credentials
      .command("set")
      .description("Store a key under its name. An AI company's key is tested with that company first, and not kept when it is refused. The key is read from stdin or a prompt, never from the command line")
      .argument("<ref>", KEY_WORDS)
      .option("--json", "Output as JSON")
  ).action(async (raw: string, opts: StoreOptions & { json?: boolean }) => {
    if ((await import("./cli/throughProxy.js")).ranThroughProxy(process.cwd())) return; // the key is tested at its company
    await runWithStore(io, opts, async (store) => {
      const ref = await keyNamed(io, raw, opts);
      if (ref === null) return;
      if (process.stdin.isTTY) store.assertPassphrase(); // a person reads it before the key is asked for
      // Read before the write so a shadowed reference still consumes stdin
      // rather than leaving a pipe half-drained for the next command.
      const value = await io.readSecret(ref);
      const { CompanyKeyRefused, keepNamedKey } = await import("./llm/companyKeys.js");
      const tested = await keepNamedKey(store, opts.projectDir ?? process.cwd(), ref, value).catch((error: unknown) => {
        throw error instanceof CompanyKeyRefused
          ? new Error(`${error.message} If the key is for another service, store it under a name of its own, for example: amc credentials set MY_SERVICE_KEY`) : error;
      });
      const entry = row(store, ref);
      if (opts.json) {
        io.log(JSON.stringify({ ...entry, stored: true, ...tested }, null, 2));
        return;
      }
      if (tested !== null) io.log(tested.reason);
      io.log(chalk.green(`Stored ${ref} in ${store.paths.file}`));
      io.log(renderRow(entry));
    }, true);
  });

  credentials.command("ask")
    .description("Ask your password program for a key each time, and keep none. The words are the name of the entry there, or with --from own the program and its words")
    .argument("[ref]", KEY_WORDS)
    .argument("[words...]", "the name of the entry in your password program")
    .option("--from <program>", `one of: ${PASSWORD_PROGRAMS.join(", ")}`)
    .addHelpText("after", `\nExamples:\n${ASK_EXAMPLES.map(example => `  ${example}`).join("\n")}\n\nGuide: docs/KEY_PROGRAM.md`)
    .action(async (raw: string | undefined, words: string[], opts: { from?: string }) => {
      const from = PASSWORD_PROGRAMS.find(one => one === opts.from);
      if (raw === undefined || opts.from === undefined) { reportError(io, new Error(`Name the key, your password program and the entry there. For example: ${ASK_EXAMPLES[0]}`)); return; }
      if (from === undefined) { io.error(chalk.red(`Choose one of: ${PASSWORD_PROGRAMS.join(", ")}.`)); io.fail(); return; }
      if ((await import("./cli/throughProxy.js")).ranThroughProxy(process.cwd())) return; // the key is tested at its company
      await runWithStore(io, {}, async store => {
        const ref = await keyNamed(io, raw, {});
        if (ref === null) return;
        const workspace = process.cwd(), program = keyProgram(from, words, workspace), name = programName(program);
        io.log(escapeTerminalControls(`AMC will start ${program.argv.join(" ")} each time it needs ${ref}, with your rights and outside the fence. It keeps the answer until that AMC ends.`));
        const { carryOut, personConfirms } = await import("./cli-skills-commands.js"), refused = await personConfirms(workspace, "ask", `let AMC ask ${name} for ${ref}`, "amc credentials ask");
        if (refused !== null) throw new Error(refused);
        const { keepProgram, programRow } = await import("./llm/keyFromProgram.js");
        const tested = await carryOut(programRow(ref, program), "KEY_PROGRAM_FAILED", () => keepProgram(store, workspace, ref, program));
        if (tested !== null) io.log(tested.reason);
        io.log(chalk.green(`From now on AMC asks ${escapeTerminalControls(name)} for ${ref}, and keeps no key.`));
      }, true);
    });

  withStoreOptions(
    credentials
      .command("unset")
      .description("Remove a reference from the writable layer (refused when the environment supplies it)")
      .argument("<ref>", KEY_WORDS)
      .option("--json", "Output as JSON")
  ).action(async (raw: string, opts: StoreOptions & { json?: boolean }) => {
    await runWithSavedKey(io, raw, opts, async (store, ref) => {
      const removed = await store.unset(ref);
      const entry = row(store, ref);
      if (opts.json) {
        io.log(JSON.stringify({ ...entry, removed }, null, 2));
        return;
      }
      // "Removed" and "was not there" are reported apart: an operator rotating a
      // key needs to know which one happened.
      const users = removed ? (await import("./cli/credentialsAgent.js")).agentsWith(process.cwd(), ref) : null;
      if (users !== null) io.log(chalk.yellow(`Only this key counts for ${users}. These agents cannot ask until it is saved again, or an owner names another one: amc credentials agent`));
      io.log(removed ? chalk.green(`Removed ${ref}`) : chalk.yellow(`${ref} was not in the writable layer`));
      io.log(renderRow(entry));
    }, true);
  });
}
