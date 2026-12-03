import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import { registerRemoteCaseEndpoint, previewRemoteCase, runRemoteCase } from "./remoteReviewedCase.js";
export function registerRemoteReviewedCaseCli(dataset: Command) {
  const remote = dataset
    .command("remote")
    .description("Run one explicitly confirmed reviewed case on a registered endpoint");
  const read = (file: string) => JSON.parse(readFileBounded(file, 16384).toString("utf8"));
  const tracked = (cmd: Command) => cmd.requiredOption("--session-token-file <path>");
  tracked(remote.command("register <profile>")).action(async (file, o) => {
    console.log(JSON.stringify(await registerRemoteCaseEndpoint(process.cwd(), o.sessionTokenFile, read(file))));
  });
  tracked(remote.command("preview <request>")).action((file, o) => {
    console.log(JSON.stringify(previewRemoteCase(process.cwd(), o.sessionTokenFile, read(file)), null, 2));
  });
  tracked(remote.command("run <request>"))
    .requiredOption("--confirm <digest>")
    .action(async (file, o) => {
      console.log(
        JSON.stringify(await runRemoteCase(process.cwd(), o.sessionTokenFile, read(file), o.confirm), null, 2)
      );
    });
}
