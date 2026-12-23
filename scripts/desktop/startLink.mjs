// Loaded from the app's resources. Resolve only the runtime selected by the launcher.
// Only stdout reaches its private pipe. Never print a thrown value or a credential there.
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function run() {
  const [, , action, runtime, port] = process.argv;
  const workspace = process.cwd();
  const load = name => import(pathToFileURL(join(runtime, "node_modules/agent-maturity-compass/dist", name + ".js")).href);
  if (action === "verify" || action === "chat") {
    const { verifiedStudio } = await load("setup/openPrivately");
    const base = "http://127.0.0.1:" + port;
    if (await verifiedStudio(workspace) !== base) throw new Error();
    if (action === "verify") return;
    const { issueStartCode } = await load("auth/startCodes");
    const { mayStartHere } = await load("studio/startLink");
    const { resolveListenPolicy } = await load("studio/listenPolicy");
    const policy = resolveListenPolicy({env:process.env, hostMode:false});
    const allowed = () => policy.apiHost === "127.0.0.1" && mayStartHere({ workspace, host:policy.apiHost,
      trustedProxyHops:Number(process.env.AMC_TRUSTED_PROXY_HOPS || 0), trustedProxyCidrs:policy.trustedProxyCidrs });
    if (!allowed()) throw new Error();
    const code = await issueStartCode(workspace,"chat");
    if (!allowed() || await verifiedStudio(workspace) !== base) throw new Error();
    process.stdout.write(code);
    return;
  }
  const { ensureFirstPerson, peopleState } = await load("auth/firstPerson");
  if (action === "state") process.stdout.write(peopleState(workspace));
  else if (action === "first" && peopleState(workspace) === "nobody") {
    const { unlockVault } = await load("vault/vault");
    unlockVault(workspace);
    await ensureFirstPerson(workspace);
    if (peopleState(workspace) !== "first") throw new Error();
  } else throw new Error();
}
run().catch(() => { process.exitCode = 1; });
