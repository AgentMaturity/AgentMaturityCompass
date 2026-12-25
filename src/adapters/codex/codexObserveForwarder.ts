/**
 * The file that the hook in Codex starts: `node <AMC>/dist/adapters/codex/codexObserveForwarder.js <workspace>`. Codex waits
 * for it after each tool call, so it only starts codexForward.ts, from the packed program where there is one. Its path
 * stands in signed hook settings and stays as it is.
 */
import { packedProgram } from "../../packedProgram.js";

const { runCodexObserveForwarder } = packedProgram()?.codexForward() ?? await import("./codexForward.js");
process.exitCode = await runCodexObserveForwarder(process.argv[2] ?? "");
