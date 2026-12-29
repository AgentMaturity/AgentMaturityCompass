/** Commands for work without a person in front of it: one question from a script, a review of a change, AMC inside an editor, and passes for programs. */
import { resolve } from "node:path";
import { Option, type Command } from "commander";
import type { EditorOptions } from "./acp/editorSetup.js";
import type { AskHost, AskOptions } from "./cli/ask/askRun.js";
import { asAmcCalls, showsListAlone } from "./cli/otherNames.js";
import type { MakeOptions } from "./cli/passCommand.js";
import type { ReviewOptions } from "./review/reviewCommand.js";
import { opensChat } from "./setup/frontDoor.js";

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];
const more = (flags: string, words: string): Option => new Option(flags, words).helpGroup("More:");

/** Names that people know from other assistants: `amc -p "…"` is `amc ask "…"`, and `amc -c` goes on with the newest chat. */
export function withShortForm(argv: readonly string[]): string[] {
  return [...argv.slice(0, 2), ...asAmcCalls(argv.slice(2))];
}

function registerAsk(program: Command, setUp: AskHost["setUp"], typedIn: string): void {
  program.command("ask")
    .description("Ask one question and get only the answer.")
    .argument("[question...]", "your question; text from a pipe goes along with it")
    .option("--ai <company/model>", "the AI to ask, for example ollama/llama3.2")
    .option("--file <name>", "take a file of this folder along, or only some lines: app.ts:10-24; repeat it for more", collect)
    .option("--json", "print one JSON object for a program")
    .option("--shape <file>", "get an object that a program can read; the file holds its JSON schema")
    .option("--continue", "go on with the newest question of this folder, in a copy")
    .option("--append-system-prompt, --instructions <text>", "what holds for the answer, for example: Answer in German.")
    .addOption(more("--set-up", "set AMC up in this folder first when it is new here; for a server or a CI job"))
    .addOption(more("--also <company/model>", "ask this AI the same question, and show both answers"))
    .addOption(more("--from <record>", "go on with this record, in a copy"))
    .addOption(more("--provider <id>", "the AI company alone; with --model it is the same as --ai"))
    .addOption(more("--model <name>", "the model alone"))
    .addOption(more("--base-url <address>", "the address of your own AI server"))
    .addOption(more("--credential <name>", "the name of the key to use, never the key"))
    .addOption(more("--tools <what>", "none, read (the files of this folder) or ask (a change waits for a yes)").choices(["none", "read", "ask"]))
    .addOption(more("--image <file>", "take a picture or a PDF along; repeat it for more").argParser(collect))
    .addOption(more("--stop <limit>", "stop at a limit, for example max-cost-usd:0.50 or timeout-ms:60000; repeat it for more").argParser(collect))
    .addOption(more("--set <name=value>", "a chat setting for this question only, for example chat.effort=high; repeat it for more").argParser(collect))
    .addOption(more("--tell [channel]", "send a message when the question has ended, to one channel or to those that are switched on for it"))
    .addOption(more("--events", "print every event as one line of JSON"))
    .addOption(more("--quiet", "leave out the line with the record"))
    .addHelpText("after", "\nExamples:\n  amc ask --ai ollama/llama3.2 \"What is in this folder?\"\n  cat error.log | amc ask \"Why did this fail?\"\n  amc ask --continue \"And how do I repair it?\"\n\nThe answer goes to the output, everything else to the error output. amc -p is short for amc ask.\nEnd codes: 0 the answer is complete, 1 there is no whole answer, 3 it was stopped, 4 it reached a limit, 5 a rule stopped it, 6 a step was refused.\nGuide: docs/ASK.md")
    .action(async (words: string[], opts: AskOptions & { readonly also?: string }) => {
      if ((await import("./cli/throughProxy.js")).ranThroughProxy(process.cwd())) return;
      const { askHost, runAsk } = await import("./cli/ask/askRun.js");
      const host = askHost(setUp, typedIn);
      if (opts.also !== undefined) return (await import("./cli/ask/askBoth.js")).askBoth(words, { ...opts, also: opts.also }, host);
      await runAsk(words, opts, host);
    });
}

function registerEditor(program: Command): void {
  program.command("editor")
    .description("Put AMC into Zed or JetBrains, and say whether the editor may show AMC's questions.")
    .argument("[name]", "zed or jetbrains; without a name AMC shows which editor may show its questions")
    .option("--take-back", "this editor may not show AMC's questions in this folder any more")
    .option("--ai <company/model>", "only this AI, for example ollama/llama3.2")
    .option("--passphrase-file <path>", "the full path of a private file with the passphrase of this folder")
    .addOption(more("--base-url <address>", "the address of your own AI server"))
    .addOption(more("--credential <name>", "the name of the key to use, never the key"))
    .addHelpText("after", "\nThe text goes to the output, the steps go to the error output. AMC writes nothing into the files of the editor.\nGuide: docs/ACP.md")
    .action(async (name: string | undefined, opts: EditorOptions & { readonly takeBack?: boolean }) => {
      const [{ editorSetup, UNKNOWN_EDITOR }, { AskRefusal }, { editorsNow, takeEditorBack }, { editorNamed }] = await Promise.all([import("./acp/editorSetup.js"), import("./cli/ask/askWords.js"),
        import("./acp/editorQuestions.js"), import("./approvals/editorYes.js")]);
      try {
        const known = name === undefined ? null : editorNamed(name);
        if (opts.takeBack === true) {
          if (known === null) throw new AskRefusal(name === undefined ? "Name the editor, for example: amc editor zed --take-back" : UNKNOWN_EDITOR);
          return console.log(await takeEditorBack(process.cwd(), known, opts.passphraseFile));
        }
        if (name === undefined) return console.log(editorsNow(process.cwd()).join("\n"));
        const text = await editorSetup(name, opts, line => { console.error(line); });
        console.error(`${text.where}\n`);
        console.log(JSON.stringify(text.block, null, 2));
        console.error(`\n${text.notes.join("\n")}`);
      } catch (error) {
        if (!(error instanceof AskRefusal)) throw error;
        console.error(error.message);
        process.exitCode = 1;
      }
    });
}

function registerReview(program: Command, setUp: AskHost["setUp"], typedIn: string): void {
  program.command("review")
    .description("Let an AI look for mistakes in the changes of this folder.")
    .argument("[names...]", "only these folders or files; - takes a change from a pipe")
    .option("--ai <company/model>", "the AI to ask, for example ollama/llama3.2")
    .option("--against <branch>", "everything since this branch left the other one, for example main")
    .option("--diff <file>", "a file that git diff wrote, instead of the changes of this folder", name => resolve(typedIn, name))
    .option("--json", "print one JSON object for a program")
    .addOption(more("--base-url <address>", "the address of your own AI server"))
    .addOption(more("--credential <name>", "the name of the key to use, never the key"))
    .addHelpText("after", "\nExamples:\n  amc review\n  amc review --against main\n  amc review -- src/api\n\nThe review is advice; it approves nothing. AMC changes no file.\nGuide: docs/REVIEW.md")
    .action(async (names: string[], opts: ReviewOptions) => {
      if ((await import("./cli/throughProxy.js")).ranThroughProxy(process.cwd())) return;
      const { reviewHost, runReview } = await import("./review/reviewCommand.js");
      const folder = process.cwd();
      if (folder === typedIn || (names.length === 1 && names[0] === "-")) return runReview(names, opts, reviewHost(setUp));
      const { fileAsTyped } = await import("./cli/automationFiles.js");
      const paths = names.length === 0 && opts.diff === undefined ? ["."] : names;
      await runReview(paths.map(name => fileAsTyped(typedIn, folder, name)), opts, reviewHost(setUp));
    });
}

function registerPass(program: Command): void {
  const pass = program.command("pass").description("Give a program of your own a pass that can only read.")
    .addHelpText("after", "\nGuide: docs/PROGRAM_PASS.md");
  pass.command("make")
    .description("Make a pass. It is shown once.")
    .requiredOption("--name <name>", "a short name, for example report")
    .option("--days <number>", "how long it holds, up to 90 days", "30")
    .option("--from <address>", "a web page that may use it, for example http://localhost:5173; repeat it for more", collect)
    .option("--json", "print one JSON object for a program")
    .addHelpText("after", "\nExample, with a file that only you can read:\n  (umask 077; amc pass make --name report --days 30 > ~/report.pass)\n\nThe pass goes to the output, everything else to the error output.")
    .action(async (opts: MakeOptions) => { await (await import("./cli/passCommand.js")).runPassMake(opts); });
  pass.command("list")
    .description("Show the passes, how long they hold and when they were used.")
    .option("--json", "print one JSON object for a program")
    .action(async (opts: { json?: boolean }) => { await (await import("./cli/passCommand.js")).runPassList(opts); });
  pass.command("end")
    .description("End a pass at once.")
    .argument("<name>", "the name of the pass")
    .action(async (name: string) => { await (await import("./cli/passCommand.js")).runPassEnd(name); });
}

/** Bare AMC asks before using a copied folder's signed rules. The chat still checks the saved decision. */
async function firstVisit(workspace: string): Promise<void> {
  const { suppliedTrustConsent, workspaceTrustVerdict, requireWorkspaceTrust } = await import("./security/workspaceTrust.js");
  if (suppliedTrustConsent(undefined) !== null) return;
  const verdict = workspaceTrustVerdict(workspace);
  if (verdict.state !== "first-use" || verdict.surface.signer === null) return;
  const { interactiveOperator } = await import("./vault/operatorContext.js");
  if (!interactiveOperator({ workspace }).ok) return;
  const { folderCard } = await import("./studio/folderTrust.js"), { trustPaper } = await import("./security/folderTrustPrompt.js");
  const { escapeTerminalControls } = await import("./utils/terminalEscape.js");
  const card = folderCard(workspace);
  if (card.state === "unreadable") throw new Error(card.words!);
  const later = "To trust it later, type amc trust workspace.";
  if (!card.complete) throw new Error(`AMC could not list everything in this folder. Check its files first. ${later}`);
  process.stderr.write(escapeTerminalControls(["This computer does not know this folder yet.",
    "Check .amc/tools.yaml and .amc/agents.yaml first. Their rules would apply with your rights.", ...trustPaper(workspace)].join("\n")) + "\n");
  const { default: inquirer } = await import("inquirer");
  const { trust } = await inquirer.prompt<{ trust: boolean }>([{ type: "confirm", name: "trust", default: false, message: "Trust this folder on this computer?" }]);
  if (!trust) throw new Error(`AMC did not open a chat. ${later}`);
  if (card.digest !== folderCard(workspace).digest || !interactiveOperator({ workspace }).ok)
    throw new Error("The folder changed. Check it again, then type amc.");
  const result = requireWorkspaceTrust(workspace, "command");
  if (!result.ok) throw new Error(result.reason);
}

export function registerAutomationCommands(program: Command, setUp: AskHost["setUp"]): void {
  // Bind every name to this folder before the person chooses where AMC works.
  const typedIn = process.cwd(), typed = process.argv.slice(2);
  process.argv = withShortForm(process.argv);
  if (showsListAlone(typed)) program.hook("postAction", () => { if (!process.exitCode) console.log(`\nMore: amc ${typed[0]} --help`); });
  if (opensChat(process.argv.slice(2))) {
    process.argv = [...process.argv, "chat"];
    program.hook("preAction", async (_, command) => { if (command.name() === "chat") await firstVisit(process.cwd()); });
  }
  registerAsk(program, setUp, typedIn);
  registerReview(program, setUp, typedIn);
  registerEditor(program);
  registerPass(program);
}
