/**
 * The addresses of AIs on this computer that a person used at a terminal, the newest first: `<AMC home>/state/ai-addresses`
 * (src/you/personalFile.ts). A new folder offers the newest one, so nobody types it again. It gives nobody a right: only
 * addresses on this computer fit in, and a person presses one before AMC takes it into another folder.
 */
import { basename } from "node:path";
import { z } from "zod";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { PersonalFile } from "../you/personalFile.js";

const MOST = 5;
const address = z.strictObject({ provider: z.enum(STUDIO_LOCAL_PROVIDERS), baseUrl: z.string().max(200).refine(url => URL.canParse(url) && isLoopbackHttp(new URL(url))),
  model: z.string().min(1).max(200), /** The name of the folder, without the way to it. */ folder: z.string().min(1).max(255) });
type UsedAddress = Readonly<z.infer<typeof address>>;
const schema = z.strictObject({ type: z.literal("amc.ai-addresses"), version: z.literal(1), addresses: z.array(address).max(MOST) });
type Kept = Readonly<z.infer<typeof schema>>;
const file = new PersonalFile<Kept>({ folder: "ai-addresses", maxBytes: 8_192, schema, nothing: Object.freeze({ type: "amc.ai-addresses", version: 1, addresses: [] }), refused: why => new Error(why) });

export function addressesOf(person: string | null): readonly UsedAddress[] {
  const kept = person === null ? null : file.read(person);
  return kept === null || kept === "damaged" ? [] : kept.addresses;
}

/** Whether AMC kept it. Without this note AMC asks again, so what stands in its way never stops a chat. An address elsewhere does not fit and is not kept. */
export function noteAddress(workspace: string, person: string | null, used: { readonly provider: string; readonly baseUrl: string; readonly model: string }): boolean {
  if (person === null) return false;
  try {
    const one = address.parse({ ...used, folder: basename(workspace) });
    file.change(person, kept => ({ ...kept, addresses: [one, ...kept.addresses.filter(({ baseUrl }) => baseUrl !== one.baseUrl)].slice(0, MOST) }), { workspace });
    return true;
  } catch { return false; } // it is asked again in the next folder
}
