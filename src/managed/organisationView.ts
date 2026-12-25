import { managedFloorReport } from "./managedReport.js";
import { loadManagedState } from "./managedPolicy.js";
import { HONEST_NOTE, managedSentence } from "./managedWords.js";

export interface OrganisationMessage { readonly text: string; readonly contact: string | null }

/** The line of the organisation and whom to ask. A file that AMC cannot use has none: nobody signed for its words. */
export function organisationMessage(): OrganisationMessage | null {
  const state = loadManagedState(), message = state.state === "active" ? state.policy.floor.message : undefined;
  return message ? { text: message.text, contact: message.contact ?? null } : null;
}

export interface OrganisationView {
  readonly state: "none" | "active" | "refused";
  /** What to do when AMC cannot use the rules. */
  readonly problem: string | null;
  readonly message: OrganisationMessage | null;
  /** Whether the organisation has a text for every AI. The words stand on the page "What this folder tells the AI". */
  readonly text: boolean;
  readonly rules: readonly { readonly setting: string; readonly words: string; readonly note: string | null }[];
  readonly policy: { readonly label: string; readonly issuedAt: string; readonly expiresAt: string | null; readonly signers: readonly string[] } | null;
}

/** The rules of the organisation on this computer, for everybody who has an account here. */
export function organisationView(): OrganisationView {
  const { state, policy, settings } = managedFloorReport();
  return { state, message: organisationMessage(), text: settings.some(({ setting, floor }) => setting === "person.textForEveryAi" && floor !== null),
    problem: state === "refused" ? "AMC cannot use the rules of your organisation on this computer, so no AI works here. Ask whoever looks after this computer. amc managed show says why." : null,
    rules: settings.filter(({ setting, floor }) => floor !== null && !setting.startsWith("message."))
      .map(({ setting, floor, limit }) => ({ setting, words: managedSentence(setting, floor), note: limit === undefined ? null : HONEST_NOTE })),
    policy: policy && { label: policy.label, issuedAt: policy.issuedAt, expiresAt: policy.expiresAt, signers: policy.signerKeyIds } };
}
