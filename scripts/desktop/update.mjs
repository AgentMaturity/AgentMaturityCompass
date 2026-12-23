// Bundled with the new app, before it installs anything over the previous runtime.
import { probeUpdate, updateMessage } from "../../src/setup/updateProbe.js";

const { notice } = probeUpdate(process.argv[2], true, process.argv[3]);
if (notice) process.stdout.write([notice.digest, updateMessage, notice.command].join("|"));
