/**
 * The file that an installed hook starts: `node <AMC>/dist/adapters/hookForwarder.js --provider … --mode …`. Claude Code
 * waits for it before and after each step, so it only starts hookForward.ts, from the packed program where there is one. Its
 * path stands in signed hook settings and stays as it is.
 */
import { packedProgram } from "../packedProgram.js";

try {
  const { runHookForwarder } = packedProgram()?.hookForward() ?? await import("./hookForward.js");
  await runHookForwarder();
} catch {
  // AMC's own files are missing or damaged, for example in the middle of an update. Only end code 2 stops the step.
  const decides = process.argv[process.argv.indexOf("--mode") + 1] === "control";
  process.stderr.write(`AMC's hook could not start${decides ? ", so AMC refuses this step" : " and did not record this step"}. Install AMC again.\n`);
  process.exitCode = decides ? 2 : 1;
}
