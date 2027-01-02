import { credentialRef, credentialRefName, type CredentialRef } from "../credentials/credentialRef.js";
import { KeyProgramError, programName, warmKey, type KeyProgram } from "../credentials/keyProgram.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { sha256Hex } from "../utils/hash.js";
import { AI_COMPANY_IDS, companyKeyName, type AiCompanyId } from "./aiCompanies.js";
import { ownAddresses } from "./workspaceAis.js";
import { keepCompanyKey, type KeyTest } from "./companyKeys.js";

/** The signed row of the decision. The words can name an entry in somebody's password program, so only their fingerprint stands in it. */
export const programRow = (ref: CredentialRef, program: KeyProgram) => ({ auditType: "KEY_PROGRAM_CHOSEN",
  payload: { decision: "ask-program", key: credentialRefName(ref), from: program.from, program: program.argv[0]!, wordsSha256: sha256Hex(JSON.stringify(program.argv.slice(1))) } });

/**
 * Asks the program once. The company of the key tests what it gave, and only then the program takes the place of the key.
 * The program and the company can take a while, so AMC looks twice more in the turn of the write, under the lock of the
 * store: `check` throws when the caller may not do this any more, and nothing is written when the store holds something
 * else under the name than before the program was asked. Null: the name belongs to no AI company, so nobody tested it.
 */
export async function keepProgram(store: LocalCredentialsService, workspace: string, ref: CredentialRef, program: KeyProgram,
  at?: { readonly id: AiCompanyId; readonly address?: string }, check?: () => void): Promise<KeyTest | null> {
  const name = credentialRefName(ref), own = ownAddresses(workspace).find(({ keyName }) => keyName === name), id = at?.id ?? AI_COMPANY_IDS.find(company => own === undefined ? companyKeyName(company) === ref : company === own.provider);
  if (store.describe(ref).source === "env") throw new KeyProgramError(`The key ${name} comes from the environment here, and that one is used first. Take it out where AMC starts.`);
  const before = store.stored(ref), key = await warmKey(program, workspace);
  const save = (): Promise<void> => store.setProgram(ref, program, current => {
    check?.();
    if (current !== before) throw new KeyProgramError(`Somebody changed what is saved as ${name} while AMC asked ${programName(program)}, so AMC did not replace it. Look at what is saved now, then choose again.`);
  });
  if (id === undefined) { await save(); return null; }
  return keepCompanyKey(store, workspace, id, key, save, at === undefined ? own?.address : at.address);
}
