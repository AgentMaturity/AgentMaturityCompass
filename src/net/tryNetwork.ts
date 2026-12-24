/**
 * The one request behind "Try it" (tryWayOut.ts starts this program): Node takes a proxy only when it starts, so a way out
 * that was only typed needs a program of its own. It asks one AI company for nothing, without a key and without words, and
 * prints one line. Studio has asked the rules of the workspace before.
 */
import { certificatesIn, openedBy, trustThisComputer } from "./certificates.js";
import { noWayOut, wayOutFailure } from "./networkFailure.js";

const host = process.argv[2] ?? "", address = `https://${host}/`;
let typed = "";
for await (const part of process.stdin) typed += String(part);
trustThisComputer(certificatesIn(typed).certificates);

async function tried(): Promise<{ reached: boolean; opened?: string | null; words?: string | null }> {
  try {
    // Any answer of the company counts: without a key it will say no.
    await fetch(address, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15_000) }).catch(wayOutFailure(address));
  } catch (error) { return { reached: false, words: noWayOut(error) }; }
  return { reached: true, opened: await openedBy(host).catch(() => null) };
}
console.log(JSON.stringify(await tried()));
