/**
 * The file that an installed hook starts: `node <AMC>/dist/adapters/hookForwarder.js --provider … --mode …`. Claude Code
 * and Codex wait for it before and after each step, so it only starts hookForward.ts, from the packed program where there
 * is one. Its path stands in signed hook settings and stays as it is.
 */
import { packedProgram } from "../packedProgram.js";

const { runHookForwarder } = packedProgram()?.hookForward() ?? await import("./hookForward.js");
await runHookForwarder();
