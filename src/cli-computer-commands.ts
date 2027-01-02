import type { Command } from "commander";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { ownSentence } from "./utils/terminalMarkdown.js";
import { amcVersion } from "./version.js";

interface News { readonly version: string; readonly changes: readonly { readonly title: string; readonly text: string }[]; readonly before: readonly string[] }

/** The AMC on this computer: what is new, a newer version of it, and the way to leave it (docs/INSTALL.md). */
export function registerComputerCommands(program: Command): void {
  program.command("update").description("Ask whether there is a newer AMC, and say how to get it. Installs nothing.")
    .option("--json", "print the answer as JSON", false)
    .action(async ({ json }: { json: boolean }) => {
      try {
        const { newerVersion, newestBeside } = await import("./computer/newerVersion.js");
        const found = await newerVersion(process.cwd(), newestBeside);
        if (json) return console.log(JSON.stringify(found, null, 2));
        if (!found.newer) return console.log(`You have AMC ${found.here}. There is no newer one.`);
        console.log(`AMC ${found.newest} is out. You have ${found.here}.\nMake a copy of your workspace first: amc backup create --help\n${ownSentence(found.get.says)}${found.get.run ? `\n\n  ${found.get.run}\n` : ""}`);
      } catch (error) {
        console.error(toErrorMessage(error));
        process.exitCode = 1;
      }
    });

  program.command("changelog").description("What is new in this AMC, in plain words. Works without a connection.")
    .action(async () => {
      // The words of the page. They ship with AMC as a file of the console, so there is one text and no request.
      const { NEWS } = await import(new URL("./console/assets/look/news.js", import.meta.url).href) as { NEWS: readonly News[] };
      for (const { version, changes, before } of NEWS) {
        console.log(`AMC ${version}${version === amcVersion ? " (you have this one)" : ""}\n`);
        for (const { title, text } of changes) console.log(ownSentence(`- ${title}. ${text}`));
        if (before.length > 0) console.log(`\nWhen you come from an earlier version:\n${before.map((text) => ownSentence(`- ${text}`)).join("\n")}`);
      }
    });

  program.command("uninstall").description("Say how to take AMC off this computer, and what stays behind. Removes nothing.")
    .action(async () => {
      const { inMegabytes, leaving } = await import("./computer/leaving.js"), { steps, folders } = leaving(process.cwd());
      console.log("AMC removes nothing by itself. These are the steps:\n");
      steps.forEach(({ title, text, run }, at) => console.log(`${ownSentence(`${at + 1}. ${title}. ${text}`)}${run ? `\n     ${run}` : ""}`));
      console.log(folders.length === 0 ? "\nThere is no workspace in this folder." : `\nYour folders:\n${folders.map((one) => `- ${one.what}, ${inMegabytes(one)}\n     ${escapeTerminalControls(one.path)}`).join("\n")}`);
    });
}
