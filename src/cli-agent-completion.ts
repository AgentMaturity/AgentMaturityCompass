/** `amc completion <shell>`: the names of AMC's commands for the Tab key of a shell. It prints and changes no file. */
import type { Command } from "commander";
import type { AgentLoopCliIo } from "./cli-agent-options.js";
import { completionShells, flattenCommandPaths, generateCompletionScript, type CompletionShell } from "./cliUx.js";

const HOW: Readonly<Record<CompletionShell, { readonly write: string; readonly file: string; readonly line: string }>> = {
  zsh: { write: "amc completion zsh > ~/.amc-completion.zsh", file: "~/.zshrc", line: "autoload -Uz compinit && compinit && source ~/.amc-completion.zsh" },
  bash: { write: "amc completion bash > ~/.amc-completion.bash", file: "~/.bashrc (on a Mac ~/.bash_profile)", line: "source ~/.amc-completion.bash" },
  fish: { write: "amc completion fish > ~/.config/fish/completions/amc.fish", file: "", line: "" },
  powershell: { write: "amc completion powershell > ~/.amc-completion.ps1", file: "the file that $PROFILE names", line: ". ~/.amc-completion.ps1" }
};
const NAMES: Readonly<Record<CompletionShell, string>> = { zsh: "zsh", bash: "bash", fish: "fish", powershell: "PowerShell" };

function howTo(shell: CompletionShell): string[] {
  const { write, file, line } = HOW[shell];
  return [`${NAMES[shell]}: run this once, and again after an update of AMC:`, `  ${write}`,
    ...(line === "" ? ["  fish finds it there by itself."] : [`  Then put this line at the end of ${file}:`, `  ${line}`])];
}

export function registerCompletionCommand(program: Command, io: AgentLoopCliIo): void {
  program
    .command("completion [shell]")
    .description("Let the Tab key of your shell complete the commands of AMC.")
    .addHelpText("after", `\nAMC only prints the text. You put it into place yourself, and it works in the next window.\n\n${completionShells.map(shell => howTo(shell).join("\n")).join("\n\n")}`)
    .action((wanted: string | undefined) => {
      const shell = completionShells.find(name => name === wanted?.toLowerCase());
      if (shell === undefined) {
        io.error("AMC writes this for zsh, bash, fish and PowerShell. For example: amc completion zsh");
        io.fail();
        return;
      }
      io.log(generateCompletionScript(shell, [...flattenCommandPaths(program), ...completionShells.map(name => `completion ${name}`)]));
      // Only somebody who looks at it on the screen needs this. In a file it would be in the way.
      if (process.stdout.isTTY) io.error(`\n${howTo(shell).join("\n")}`);
    });
}
