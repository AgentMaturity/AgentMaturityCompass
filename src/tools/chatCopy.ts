/**
 * A chat that works in a copy of the folder (src/toolhub/folderCopy.ts makes it). The chat keeps the vault, the rules and
 * the record of the folder. Its files are those of the copy, and it names them from the top of the copy. AMC writes the
 * place of the copy before each path, before anything judges the call: so the question, the guards, the tool and the record
 * see one and the same path. This file holds that step and the guard. The guard can only refuse.
 */
import { isAbsolute, join, posix } from "node:path";

/** Where the copies stand, from the top of the folder. */
export const COPIES = ".agents/copies";
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const isCopyName = (name: string): boolean => NAME.test(name);
/** From the top of the folder. */
export const copyPlace = (name: string): string => `${COPIES}/${name}`;
/** The real folder of the copy, for the checks of a path. */
export const copyTop = (workspace: string, name: string): string => join(workspace, COPIES, name);
