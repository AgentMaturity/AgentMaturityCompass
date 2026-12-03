import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import {
  registerRemoteCaseEndpoint,
  previewRemoteCase,
  remoteCaseStatus,
  runRemoteCase,
} from "./remoteReviewedCase.js";
export function registerRemoteReviewedCaseCli(dataset: Command) {
  const remote = dataset
    .command("remote")
    .description(
      "Run one explicitly confirmed reviewed case on a registered endpoint"
    );
  const read = (file: string) =>
    JSON.parse(readFileBounded(file, 16384).toString("utf8"));
  const tracked = (cmd: Command) =>
    cmd.requiredOption("--session-token-file <path>");
  tracked(remote.command("register <profile>")).action(async (file, o) => {
    console.log(
      JSON.stringify(
        await registerRemoteCaseEndpoint(
          process.cwd(),
          o.sessionTokenFile,
          read(file)
        )
      )
    );
  });
  tracked(remote.command("preview <request>")).action((file, o) => {
    console.log(
      JSON.stringify(
        previewRemoteCase(process.cwd(), o.sessionTokenFile, read(file)),
        null,
        2
      )
    );
  });
  tracked(remote.command("status <request>"))
    .option(
      "--show-provider-id",
      "Display a retained opaque provider ID for local reconciliation"
    )
    .action((file, o) => {
      console.log(
        JSON.stringify(
          remoteCaseStatus(
            process.cwd(),
            o.sessionTokenFile,
            read(file),
            o.showProviderId
          ),
          null,
          2
        )
      );
    });
  tracked(remote.command("run <request>"))
    .requiredOption("--confirm <digest>")
    .action(async (file, o) => {
      console.log(
        JSON.stringify(
          await runRemoteCase(
            process.cwd(),
            o.sessionTokenFile,
            read(file),
            o.confirm
          ),
          null,
          2
        )
      );
    });
}
