/**
 * The file that AMC starts beside Studio or a command for the work on a copy. Loading AMC takes longer than many of these
 * jobs, so it comes from the packed program where there is one. copyWorker.ts begins with its job when it loads here.
 */
import { packedProgram } from "../../packedProgram.js";

const packed = packedProgram();
if (packed) packed.copyWorker(); else await import("./copyWorker.js");
