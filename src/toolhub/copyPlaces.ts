/** Where the copies of a folder stand, and which file of the folder a file in a copy is (src/toolhub/folderCopy.ts makes them). */
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** From the top of the folder. */
export const COPIES = ".agents/copies";
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const isCopyName = (name: string): boolean => NAME.test(name);
/** From the top of the folder. */
export const copyPlace = (name: string): string => `${COPIES}/${name}`;
/** The folder of the copy itself. */
export const copyTop = (workspace: string, name: string): string => join(workspace, COPIES, name);

const IN_A_COPY = /^(?:\.\/)?\.agents\/copies\/[^/]+\/(.+)$/i;
/** The name that a file in a copy has in the folder, or null for every other file. Both names count from the top. */
export const nameInFolder = (path: string): string | null => IN_A_COPY.exec(path)?.[1] ?? null;

/** A place of the folder together with the same place in every copy that stands there now. All of them count from the top. */
export function inEachCopy(workspace: string, place: string): string[] {
  let names: string[] = [];
  try { names = readdirSync(join(workspace, COPIES)).filter(isCopyName); } catch { /* No copy was ever made here. */ }
  return [place, ...names.map((name) => join(COPIES, name, place))];
}
