import { credentialRef, credentialRefName, type CredentialRef } from "../credentials/credentialRef.js";
import { askAgain, keyFrom, KeyProgramError, type KeyProgram } from "../credentials/keyProgram.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { sha256Hex } from "../utils/hash.js";
import { AI_COMPANY_IDS, companyKeyName, type AiCompanyId } from "./aiCompanies.js";
import { ownAddresses } from "./workspaceAis.js";
import { keepCompanyKey, type KeyTest } from "./companyKeys.js";

/** The signed row of the decision. The words can name an entry in somebody's password program, so only their fingerprint stands in it. */
export const programRow = (ref: CredentialRef, program: KeyProgram) => ({ auditType: "KEY_PROGRAM_CHOSEN",
  payload: { decision: "ask-program", key: credentialRefName(ref), from: program.from, program: program.argv[0]!, wordsSha256: sha256Hex(JSON.stringify(program.argv.slice(1))) } });

/** Asks the program once. The company of the key tests what it gave, and only then the program takes the place of the key. Null: the name belongs to no AI company, so nobody tested it. */
export async function keepProgram(store: LocalCredentialsService, workspace: string, ref: CredentialRef, program: KeyProgram, at?: { readonly id: AiCompanyId; readonly address?: string }): Promise<KeyTest | null> {
  const own = ownAddresses(workspace).find(({ keyName }) => keyName === credentialRefName(ref)), id = at?.id ?? AI_COMPANY_IDS.find(company => own === undefined ? companyKeyName(company) === ref : company === own.provider);
  if (store.describe(ref).source === "env") throw new KeyProgramError(`The key ${credentialRefName(ref)} comes from the environment here, and that one is used first. Take it out where AMC starts.`);
  askAgain(program);
  const key = keyFrom(program);
  if (id === undefined) { await store.setProgram(ref, program); return null; }
  return keepCompanyKey(store, workspace, id, key, () => store.setProgram(ref, program), at === undefined ? own?.address : at.address);
}
