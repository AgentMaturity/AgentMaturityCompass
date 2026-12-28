/**
 * The yes of a person for the keys on this computer holds for one year (src/trust/monitorPin.ts). After that day AMC
 * starts nothing until the person renews it. The ways in say so before they ask for anything or write anything.
 */
import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { workspaceIsNew } from "../transparency/configWitness.js";
import { loadTrustContext } from "./trustContext.js";
import { parseTrustValue, readSignedTrustListFile, signedTrustListSchema, TrustListError } from "./trustList.js";

export const homeListPath = (): string => join(resolveAmcHome(), "trust", "amc-trust-list.json");
export const listEnd = (path: string): string => parseTrustValue(signedTrustListSchema, readSignedTrustListFile(path), path).list.expiresAt;
export const day = (at: number | string): string => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** The day on which the yes ended, when this error of the list in the AMC home says that. Null for every other error. */
export const endOfYes = (error: unknown): string | null =>
  error instanceof TrustListError && error.code === "TRUST_LIST_EXPIRED" ? listEnd(homeListPath()) : null;
export const yesEnded = (end: string): string => `Your yes for the keys on this computer ended on ${day(end)}. To renew it, type: amc trust pin-monitor`;

/** Refuses after that day. A list that cannot be used for another reason is named where its keys are needed. */
export function assertYesHolds(workspace: string, Refusal: new (message: string) => Error = Error): void {
  if (process.env.AMC_NO_SIGN === "1") return;
  try { loadTrustContext(); }
  catch (error) {
    const end = endOfYes(error);
    if (end === null) return;
    throw new Refusal(workspaceIsNew(workspace)
      ? `Your yes for the keys on this computer ended on ${day(end)}, so AMC did not set up this folder. Go to a folder where you use AMC and type: amc trust pin-monitor. `
        + "Is there no such folder any more? docs/TRUST_LIST.md shows another way."
      : yesEnded(end));
  }
}
