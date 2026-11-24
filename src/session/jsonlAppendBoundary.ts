import { readSync } from "node:fs";
import { readContainedStream } from "../utils/containedFs.js";

/** A parseable final line without a newline is also unsafe to append to. */
export function hasCompleteJsonlRecords(workspace: string): boolean {
  return ["events.jsonl", "sessions.jsonl"].every(name => readContainedStream(workspace, `.amc/jsonl/${name}`, (fd, file) => {
    if (!file.size) return true;
    const tail = Buffer.alloc(1);
    return readSync(fd, tail, 0, 1, file.size - 1) === 1 && tail[0] === 10;
  }) === true);
}
