import type { Command } from "commander";
import { toErrorMessage } from "./utils/errors.js";

/** The AMC on this computer: a newer version of it (docs/INSTALL.md). */
export function registerComputerCommands(program: Command): void {
  program.command("update").description("Ask whether there is a newer AMC, and say how to get it. Installs nothing.")
    .option("--json", "print the answer as JSON", false)
    .action(async ({ json }: { json: boolean }) => {
      try {
        const { newerVersion } = await import("./computer/newerVersion.js");
        const found = await newerVersion(process.cwd());
        if (json) return console.log(JSON.stringify(found, null, 2));
        if (!found.newer) return console.log(`You have AMC ${found.here}. There is no newer one.`);
        console.log(`AMC ${found.newest} is out. You have ${found.here}.\nMake a copy of your workspace first: amc backup create --help\n${found.get.says}${found.get.run ? `\n\n  ${found.get.run}\n` : ""}`);
      } catch (error) {
        console.error(toErrorMessage(error));
        process.exitCode = 1;
      }
    });
}
